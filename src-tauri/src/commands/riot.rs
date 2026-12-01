use std::sync::Arc;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::lcu::{self, RunePageSpec};
use crate::riot_api::{self, SummonerProfileSummary};
use crate::storage::{
    self, tier_rank_to_absolute_lp, ClimbGoalRecord, FocusCheckinRecord, LpHistoryRecord,
    MatchupNoteRecord,
};
use crate::{high_elo_sampler, patch_pack, AppRuntimeState, SharedState};

#[derive(Serialize)]
pub struct ApplyActionResult {
    pub success: bool,
    pub message: String,
}

pub(crate) fn resolve_riot_auth(state: &SharedState) -> AppResult<riot_api::RiotAuth> {
    let proxy_url = state.get_cached_settings().riot_api_proxy_url;
    let trimmed_proxy = proxy_url.trim();
    if !trimmed_proxy.is_empty() {
        let clean = riot_api::validate_proxy_url(trimmed_proxy)?;
        let bearer_token = storage::load_riot_proxy_token();
        return Ok(riot_api::RiotAuth::Proxy {
            base_url: clean,
            bearer_token,
        });
    }
    let api_key = storage::load_riot_api_key()?;
    Ok(riot_api::RiotAuth::ApiKey(api_key))
}

pub(crate) fn resolve_candidate_riot_id(state: &SharedState) -> Option<String> {
    {
        let rt = state.runtime.lock();
        if let Some(ref prof) = rt.summoner_profile {
            let trimmed = prof.riot_id.trim();
            if riot_api::is_valid_riot_id_format(trimmed) {
                return Some(trimmed.to_string());
            }
        }
    }
    let settings = state.get_cached_settings();
    let trimmed = settings.riot_id.trim();
    if riot_api::is_valid_riot_id_format(trimmed) {
        return Some(trimmed.to_string());
    }
    None
}

fn update_runtime_profile_puuid(state: &SharedState, encrypted_puuid: &str) {
    let mut rt = state.runtime.lock();
    if let Some(ref mut prof) = rt.summoner_profile {
        prof.puuid = encrypted_puuid.to_string();
    }
}

pub(crate) fn record_lp_if_changed(
    conn: &Connection,
    profile: &SummonerProfileSummary,
    recent_win: Option<bool>,
    match_id: Option<String>,
) {
    if profile.tier == "UNRANKED" {
        return;
    }
    if let Some(ref mid) = match_id {
        if storage::has_lp_snapshot_for_match(conn, mid) {
            return;
        }
    }
    let abs_lp = tier_rank_to_absolute_lp(&profile.tier, &profile.rank, profile.league_points);
    let total_games = profile.wins.saturating_add(profile.losses);
    let latest = storage::get_latest_lp_snapshot(conn).ok().flatten();
    let should_insert = match &latest {
        Some(prev) => {
            let games_advanced = prev
                .total_games
                .is_some_and(|prev_tg| total_games > prev_tg);
            prev.absolute_lp != abs_lp
                || (recent_win.is_some() && prev.league_points == 0)
                || games_advanced
        }
        None => true,
    };
    if should_insert {
        let won = match &latest {
            Some(prev) if abs_lp > prev.absolute_lp => Some(true),
            Some(prev) if abs_lp < prev.absolute_lp => Some(false),
            _ => recent_win.or(if latest.is_some() { Some(false) } else { None }),
        };
        let _ = storage::append_lp_snapshot(
            conn,
            &LpHistoryRecord {
                timestamp: chrono::Utc::now().to_rfc3339(),
                tier: profile.tier.clone(),
                rank: profile.rank.clone(),
                league_points: profile.league_points,
                absolute_lp: abs_lp,
                win: won,
                match_id,
                total_games: Some(total_games),
            },
        );
    }
}

fn emit_goals_updated(app: &AppHandle) {
    let _ = app.emit_to("main", "climb-goals-updated", ());
    let _ = app.emit_to("hud", "climb-goals-updated", ());
}

#[tauri::command]
pub fn get_app_state(state: State<'_, Arc<SharedState>>) -> AppResult<AppRuntimeState> {
    Ok(state.runtime.lock().clone())
}

#[tauri::command]
pub async fn sync_ddragon(state: State<'_, Arc<SharedState>>) -> AppResult<String> {
    let patch = riot_api::fetch_latest_ddragon_patch(&state.riot_web_client).await?;
    state.runtime.lock().patch_version = patch.clone();
    Ok(patch)
}

#[tauri::command]
pub async fn fetch_summoner_profile(
    state: State<'_, Arc<SharedState>>,
    riot_id: String,
    region: String,
    recent_win: Option<bool>,
    match_id: Option<String>,
) -> AppResult<SummonerProfileSummary> {
    let auth = resolve_riot_auth(&state)?;
    let profile = riot_api::fetch_summoner_profile(
        &state.riot_web_client,
        &state.riot_limiter,
        &auth,
        &riot_id,
        &region,
    )
    .await?;

    let shared = state.inner().clone();
    let prof_for_db = profile.clone();
    let _ = run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        record_lp_if_changed(&conn, &prof_for_db, recent_win, match_id);
        Ok(())
    })
    .await;

    state.runtime.lock().summoner_profile = Some(profile.clone());
    Ok(profile)
}

#[tauri::command]
pub async fn get_lcu_profile(
    state: State<'_, Arc<SharedState>>,
    region: String,
) -> AppResult<SummonerProfileSummary> {
    let shared = state.inner().clone();
    let creds = run_blocking(&shared, |s| {
        let install_path = s.get_cached_settings().lol_install_path;
        lcu::discover_lockfile(&install_path).ok_or_else(|| {
            AppError::Lcu("League Client not detected. Open League of Legends first.".to_string())
        })
    })
    .await?;
    let profile = lcu::fetch_lcu_profile(&state.loopback_client, &creds, &region).await?;
    let prof_for_db = profile.clone();
    let _ = run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        record_lp_if_changed(&conn, &prof_for_db, None, None);
        Ok(())
    })
    .await;
    state.runtime.lock().summoner_profile = Some(profile.clone());
    Ok(profile)
}

#[tauri::command]
pub async fn apply_runes_and_spells(
    state: State<'_, Arc<SharedState>>,
    runes: RunePageSpec,
    spell1_id: u32,
    spell2_id: u32,
) -> AppResult<ApplyActionResult> {
    let shared = state.inner().clone();
    let creds = run_blocking(&shared, |s| {
        let install_path = s.get_cached_settings().lol_install_path;
        lcu::discover_lockfile(&install_path).ok_or_else(|| {
            AppError::Lcu("League Client not detected. Open League of Legends first.".to_string())
        })
    })
    .await?;

    let message =
        lcu::apply_runes_and_spells(&state.loopback_client, &creds, &runes, spell1_id, spell2_id)
            .await?;
    Ok(ApplyActionResult {
        success: true,
        message,
    })
}

struct SyncInFlightGuard {
    shared: Arc<SharedState>,
    puuid: String,
}

impl Drop for SyncInFlightGuard {
    fn drop(&mut self) {
        self.shared.sync_in_flight.lock().remove(&self.puuid);
    }
}

#[tauri::command]
pub async fn sync_recent_matches(
    state: State<'_, Arc<SharedState>>,
    puuid: String,
    region: String,
    count: usize,
) -> AppResult<Vec<Value>> {
    let auth = resolve_riot_auth(&state)?;
    let candidate_riot_id = resolve_candidate_riot_id(&state);
    let mut effective_puuid = puuid.trim().to_string();
    let mut already_resolved = false;

    if riot_api::is_unencrypted_lcu_uuid(&effective_puuid) {
        if let Some(ref rid) = candidate_riot_id {
            effective_puuid = riot_api::resolve_encrypted_puuid_by_riot_id(
                &state.riot_web_client,
                &state.riot_limiter,
                &auth,
                rid,
                &region,
            )
            .await?;
            update_runtime_profile_puuid(&state, &effective_puuid);
            already_resolved = true;
        } else {
            return Err(AppError::RiotApi(
                "Save your Riot ID (Name#Tag) in Settings to resolve your Match-V5 PUUID."
                    .to_string(),
            ));
        }
    }

    let _sync_guard = {
        let mut inflight = state.sync_in_flight.lock();
        if !inflight.insert(effective_puuid.clone()) {
            None
        } else {
            Some(SyncInFlightGuard {
                shared: state.inner().clone(),
                puuid: effective_puuid.clone(),
            })
        }
    };
    if _sync_guard.is_none() {
        let shared = state.inner().clone();
        let p_read = effective_puuid.clone();
        return run_blocking(&shared, move |s| {
            let conn = s.db_read.lock();
            let (_summaries, details) = storage::list_cached_matches(&conn, Some(&p_read), 30)?;
            Ok(details)
        })
        .await;
    }

    let ids = match riot_api::fetch_recent_ranked_match_ids(
        &state.riot_web_client,
        &state.riot_limiter,
        &auth,
        &effective_puuid,
        &region,
        count,
    )
    .await
    {
        Ok(ids) => ids,
        Err(AppError::RiotHttp {
            status: 400,
            detail,
        }) if !already_resolved => {
            if let Some(ref rid) = candidate_riot_id {
                effective_puuid = riot_api::resolve_encrypted_puuid_by_riot_id(
                    &state.riot_web_client,
                    &state.riot_limiter,
                    &auth,
                    rid,
                    &region,
                )
                .await?;
                update_runtime_profile_puuid(&state, &effective_puuid);
                riot_api::fetch_recent_ranked_match_ids(
                    &state.riot_web_client,
                    &state.riot_limiter,
                    &auth,
                    &effective_puuid,
                    &region,
                    count,
                )
                .await?
            } else {
                return Err(AppError::RiotHttp {
                    status: 400,
                    detail,
                });
            }
        }
        Err(err) => return Err(err),
    };

    let shared = state.inner().clone();
    let mut details = Vec::new();
    let mut cached_new_count = 0_usize;
    for match_id in ids {
        let mid_check = match_id.clone();
        let p_check = effective_puuid.clone();
        let cached = run_blocking(&shared, move |s| {
            let conn = s.db.lock();
            let found = storage::get_cached_match_detail(&conn, &mid_check, &p_check)?;
            if let Some(ref detail) = found {
                if detail
                    .get("role")
                    .and_then(|v| v.as_str())
                    .is_some_and(|r| !r.trim().is_empty())
                {
                    if let Some(played_at) = detail["playedAt"].as_str() {
                        let _ =
                            storage::bind_unlinked_recording_to_match(&conn, &mid_check, played_at);
                    }
                    return Ok(Some(detail.clone()));
                }
            }
            Ok(None)
        })
        .await?;

        if let Some(detail) = cached {
            details.push(detail);
            continue;
        }

        let detail = match riot_api::fetch_match_detail_and_timeline(
            &state.riot_web_client,
            &state.riot_limiter,
            &auth,
            &match_id,
            &effective_puuid,
            &region,
        )
        .await
        {
            Ok(d) => d,
            Err(AppError::RateLimited { retry_after_secs }) => {
                if details.is_empty() {
                    return Err(AppError::RateLimited { retry_after_secs });
                }
                tracing::warn!(
                    match_id = %match_id,
                    retry_after_secs,
                    "Rate limited during match sync; returning partial batch"
                );
                break;
            }
            Err(err) => {
                tracing::warn!(match_id = %match_id, error = %err, "Skipping failed match fetch");
                continue;
            }
        };

        let played_at = detail["playedAt"]
            .as_str()
            .map(ToString::to_string)
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
        let summary_stub = serde_json::json!({
            "matchId": match_id,
            "playedAt": played_at,
            "championId": detail["championId"],
            "championName": detail["championName"],
            "win": detail["win"]
        });

        let mid_save = match_id.clone();
        let p_save = effective_puuid.clone();
        let detail_save = detail.clone();
        let active_timings = state
            .active_pack_cache
            .read()
            .as_ref()
            .map(|p| p.payload.objective_timings.clone());
        run_blocking(&shared, move |s| {
            let conn = s.db.lock();
            storage::cache_match_record_with_options(
                &conn,
                &mid_save,
                &p_save,
                &played_at,
                &summary_stub,
                &detail_save,
                active_timings.as_ref(),
                false,
            )?;
            let _ = storage::bind_unlinked_recording_to_match(&conn, &mid_save, &played_at);
            Ok(())
        })
        .await?;

        cached_new_count += 1;
        details.push(detail);
    }

    if cached_new_count > 0 {
        let p_recompute = effective_puuid.clone();
        run_blocking(&shared, move |s| {
            let conn = s.db.lock();
            storage::recompute_jungle_baselines_for_puuid(&conn, Some(&p_recompute))?;
            Ok(())
        })
        .await?;
    }

    Ok(details)
}

#[tauri::command]
pub async fn get_cached_matches(
    state: State<'_, Arc<SharedState>>,
    puuid: Option<String>,
) -> AppResult<Vec<Value>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        let (_summaries, details) = storage::list_cached_matches(&conn, puuid.as_deref(), 30)?;
        if details.is_empty() {
            if let Some(ref p) = puuid {
                if riot_api::is_unencrypted_lcu_uuid(p) {
                    let (_all_sum, all_details) = storage::list_cached_matches(&conn, None, 30)?;
                    return Ok(all_details);
                }
            }
        }
        Ok(details)
    })
    .await
}

#[tauri::command]
pub async fn get_climb_goals(
    state: State<'_, Arc<SharedState>>,
) -> AppResult<Vec<ClimbGoalRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s.db_read.lock();
        storage::list_climb_goals(&conn)
    })
    .await
}

#[tauri::command]
pub async fn upsert_climb_goal(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    goal: ClimbGoalRecord,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::upsert_climb_goal(&conn, &goal)
    })
    .await?;
    emit_goals_updated(&app);
    Ok(())
}

#[tauri::command]
pub async fn delete_climb_goal(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    goal_id: String,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::delete_climb_goal(&conn, &goal_id)
    })
    .await?;
    emit_goals_updated(&app);
    Ok(())
}

#[tauri::command]
pub async fn set_focus_goal(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    goal_id: String,
) -> AppResult<Vec<ClimbGoalRecord>> {
    let shared = state.inner().clone();
    let goals = run_blocking(&shared, move |s| {
        let mut conn = s.db.lock();
        storage::set_focus_goal(&mut conn, &goal_id)
    })
    .await?;
    emit_goals_updated(&app);
    Ok(goals)
}

#[tauri::command]
pub async fn refresh_high_elo_meta(
    state: State<'_, Arc<SharedState>>,
    region: String,
    max_matches: usize,
    patch: Option<String>,
) -> AppResult<Value> {
    let auth = resolve_riot_auth(&state)?;
    let cached_pack = state.active_pack_cache.read().clone();
    let pack_patch = cached_pack.map(|p| p.patch).or_else(|| {
        patch_pack::load_active_patch_pack(&state.pack_dir)
            .ok()
            .map(|p| p.patch)
    });
    let runtime_patch = {
        let patch_str = state.runtime.lock().patch_version.clone();
        if patch_str.trim().is_empty() {
            None
        } else {
            Some(patch_str)
        }
    };
    let active_patch = patch
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .or(runtime_patch)
        .or(pack_patch)
        .ok_or_else(|| {
            AppError::SecurityPolicy("Unable to determine active League patch version".to_string())
        })?;

    let shared = state.inner().clone();
    let patch_for_samples = active_patch.clone();
    let region_for_samples = region.clone();
    let existing_samples = run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::load_high_elo_match_samples(&conn, &patch_for_samples, &region_for_samples)
    })
    .await?;

    let (snap, new_samples) = high_elo_sampler::sample_high_elo_meta_incremental(
        &state.riot_web_client,
        &state.riot_limiter,
        &auth,
        &region,
        &active_patch,
        max_matches,
        existing_samples,
    )
    .await?;
    let val = serde_json::to_value(&snap).map_err(|e| AppError::Storage(e.to_string()))?;
    let val_save = val.clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        if !new_samples.is_empty() {
            storage::save_high_elo_match_samples(&conn, &region, &new_samples)?;
        }
        storage::save_meta_snapshot(&conn, &active_patch, &region, &val_save)?;
        Ok(())
    })
    .await?;
    Ok(val)
}

#[tauri::command]
pub async fn get_cached_meta_snapshot(
    state: State<'_, Arc<SharedState>>,
    region: Option<String>,
    patch: Option<String>,
) -> AppResult<Option<Value>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::load_meta_snapshot_for(&conn, patch.as_deref(), region.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn get_lp_history(state: State<'_, Arc<SharedState>>) -> AppResult<Vec<LpHistoryRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s.db_read.lock();
        storage::list_lp_history(&conn, 20)
    })
    .await
}

#[tauri::command]
pub async fn get_personal_learning_snapshot(
    state: State<'_, Arc<SharedState>>,
    puuid: Option<String>,
    role: Option<String>,
) -> AppResult<storage::PersonalLearningSummary> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        let effective_puuid = puuid
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty() && !riot_api::is_unencrypted_lcu_uuid(p));
        let effective_role = role.as_deref().unwrap_or("JUNGLE");
        storage::load_personal_learning_summary_for_role(&conn, effective_puuid, effective_role)
    })
    .await
}

#[tauri::command]
pub async fn save_focus_checkin(
    state: State<'_, Arc<SharedState>>,
    checkin: FocusCheckinRecord,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::save_focus_checkin(&conn, &checkin)
    })
    .await
}

#[tauri::command]
pub async fn list_focus_checkins(
    state: State<'_, Arc<SharedState>>,
    role: Option<String>,
    limit: Option<usize>,
) -> AppResult<Vec<FocusCheckinRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::list_focus_checkins(&conn, role.as_deref(), limit.unwrap_or(20))
    })
    .await
}

#[tauri::command]
pub async fn list_matchup_notes(
    state: State<'_, Arc<SharedState>>,
    role: Option<String>,
    my_champion: Option<String>,
) -> AppResult<Vec<MatchupNoteRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::list_matchup_notes(&conn, role.as_deref(), my_champion.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn upsert_matchup_note(
    state: State<'_, Arc<SharedState>>,
    role: String,
    my_champion: String,
    enemy_champion: String,
    note: String,
) -> AppResult<MatchupNoteRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::upsert_matchup_note(&conn, &role, &my_champion, &enemy_champion, &note)
    })
    .await
}

#[tauri::command]
pub async fn delete_matchup_note(state: State<'_, Arc<SharedState>>, id: String) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::delete_matchup_note(&conn, &id)
    })
    .await
}
