use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::riot_api::{self, ApiKeyHealthStatus};
use crate::storage::{
    self, IfThenPlanRecord, LessonCardRecord, PuzzleAttemptRecord, ReadinessCheckinRecord,
    UserSettings,
};
use crate::updater::{self, AppMetaInfo, UpdateCheckResult};
use crate::{commands, SharedState};

#[tauri::command]
pub async fn get_settings(state: State<'_, Arc<SharedState>>) -> AppResult<UserSettings> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s.db_read.lock();
        storage::load_settings_with_options(&conn, false, Some(&s.keyring_flags))
    })
    .await
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    mut settings: UserSettings,
) -> AppResult<()> {
    settings.update_mode = updater::normalize_update_mode(&settings.update_mode);
    settings.theme = storage::normalize_theme(&settings.theme);
    settings.colorblind_mode = storage::normalize_colorblind_mode(&settings.colorblind_mode);
    settings.text_scale_pct = settings.text_scale_pct.clamp(90, 130);
    settings.hud_focus_fade_streak = settings.hud_focus_fade_streak.min(10);
    settings.hud_layout_preset = storage::normalize_hud_layout_preset(&settings.hud_layout_preset);
    settings.primary_role = storage::normalize_coached_role(&settings.primary_role, "jungle");
    settings.secondary_role = storage::normalize_coached_role(&settings.secondary_role, "bottom");
    settings.audio_callouts_mode =
        storage::normalize_audio_callouts_mode(&settings.audio_callouts_mode);
    settings.stop_loss_streak = settings.stop_loss_streak.clamp(1, 5);
    settings.max_session_minutes = settings.max_session_minutes.clamp(30, 480);
    settings.recording.preset = storage::normalize_recording_preset(&settings.recording.preset);
    settings.recording.max_storage_gb = settings.recording.max_storage_gb.clamp(1, 50);
    settings.recording.keep_last_n_games = settings.recording.keep_last_n_games.clamp(1, 100);

    let prev_install_path = state.get_cached_settings().lol_install_path;
    let trimmed_install = settings.lol_install_path.trim().to_string();
    settings.lol_install_path = if trimmed_install.is_empty() {
        String::new()
    } else if trimmed_install == prev_install_path.trim()
        && !std::path::Path::new(&trimmed_install).exists()
    {
        // Unchanged missing default path must never block unrelated settings saves.
        String::new()
    } else {
        crate::replay_api::validate_lol_install_path(&trimmed_install)?
            .to_string_lossy()
            .to_string()
    };

    let trimmed_ollama = settings.ai_coach.endpoint.trim().to_string();
    if !trimmed_ollama.is_empty() {
        crate::ai_coach::validate_ollama_endpoint(&trimmed_ollama)?;
        settings.ai_coach.endpoint = trimmed_ollama;
    }
    let trimmed_proxy = settings.riot_api_proxy_url.trim().to_string();
    settings.riot_api_proxy_url = if trimmed_proxy.is_empty() {
        String::new()
    } else {
        riot_api::validate_proxy_url(&trimmed_proxy)?
    };
    let shared = state.inner().clone();
    let saved = run_blocking(&shared, move |s| {
        s.update_settings(|existing| {
            // Window bounds & overlay layout fields are owned by dedicated handlers; preserve stored values.
            settings.window_width = existing.window_width;
            settings.window_height = existing.window_height;
            settings.window_x = existing.window_x;
            settings.window_y = existing.window_y;
            settings.hud_corner = existing.hud_corner.clone();
            settings.overlay_hotkey = existing.overlay_hotkey.clone();
            settings.bookmark_hotkey = existing.bookmark_hotkey.clone();
            settings.hud_opacity = existing.hud_opacity;
            settings.hud_scale = existing.hud_scale;
            settings.hud_monitor = existing.hud_monitor.clone();
            settings.minimap_side = existing.minimap_side.clone();
            settings.hud_x = existing.hud_x;
            settings.hud_y = existing.hud_y;
            settings.hud_locked = existing.hud_locked;
            settings.hud_widgets = existing.hud_widgets.clone();
            *existing = settings;
            Ok(())
        })
    })
    .await?;
    state
        .overlay
        .sync_appearance_preferences(Some(&app), &saved);
    Ok(())
}

#[tauri::command]
pub async fn save_riot_api_key(
    state: State<'_, Arc<SharedState>>,
    api_key: String,
) -> AppResult<bool> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        storage::save_riot_api_key(&api_key)?;
        s.keyring_flags.refresh_from_keyring();
        {
            let conn = s.db_read.lock();
            if let Ok(loaded) =
                storage::load_settings_with_options(&conn, false, Some(&s.keyring_flags))
            {
                s.update_settings_cache(&loaded);
            }
        }
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn save_riot_proxy_token(
    state: State<'_, Arc<SharedState>>,
    token: String,
) -> AppResult<bool> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let configured = storage::save_riot_proxy_token(&token)?;
        s.keyring_flags.refresh_from_keyring();
        {
            let conn = s.db_read.lock();
            if let Ok(loaded) =
                storage::load_settings_with_options(&conn, false, Some(&s.keyring_flags))
            {
                s.update_settings_cache(&loaded);
            }
        }
        Ok(configured)
    })
    .await
}

#[tauri::command]
pub async fn check_riot_api_key_health(
    state: State<'_, Arc<SharedState>>,
    region: String,
) -> AppResult<ApiKeyHealthStatus> {
    let auth = match commands::riot::resolve_riot_auth(&state) {
        Ok(a) => a,
        Err(AppError::Credential(msg)) => {
            let missing = msg.contains("No Riot API key configured");
            let status = if missing { "missing" } else { "expired" };
            let out_msg = if missing {
                concat!(
                    "No Riot API key or HTTPS proxy URL saved. ",
                    "Configure one in Settings to sync live Riot data."
                )
                .to_string()
            } else {
                msg
            };
            return Ok(ApiKeyHealthStatus {
                status: status.to_string(),
                message: out_msg,
                checked_at: chrono::Utc::now().to_rfc3339(),
            });
        }
        Err(err) => {
            return Ok(ApiKeyHealthStatus {
                status: "offline".to_string(),
                message: err.to_string(),
                checked_at: chrono::Utc::now().to_rfc3339(),
            });
        }
    };
    let fallback_riot_id = commands::riot::resolve_candidate_riot_id(&state);
    let status = riot_api::probe_riot_api_key(
        &state.riot_web_client,
        &state.riot_limiter,
        &auth,
        &region,
        fallback_riot_id.as_deref(),
    )
    .await;
    Ok(status)
}

#[tauri::command]
pub fn get_app_meta(state: State<'_, Arc<SharedState>>) -> AppMetaInfo {
    updater::build_app_meta(&state.log_dir.to_string_lossy())
}

#[tauri::command]
pub async fn open_logs_folder(state: State<'_, Arc<SharedState>>) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        std::fs::create_dir_all(&s.log_dir).map_err(|e| AppError::Storage(e.to_string()))?;
        #[cfg(target_os = "windows")]
        {
            let explorer_path = std::env::var_os("SystemRoot")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"))
                .join("explorer.exe");
            std::process::Command::new(explorer_path)
                .arg(&s.log_dir)
                .spawn()
                .map_err(|e| AppError::Overlay(e.to_string()))?;
        }
        #[cfg(not(target_os = "windows"))]
        {
            tracing::info!(
                log_dir = %s.log_dir.display(),
                "Open logs folder requested on non-Windows host"
            );
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> AppResult<UpdateCheckResult> {
    updater::check_for_update(&app).await
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
) -> AppResult<String> {
    let shared = state.inner().clone();
    updater::download_and_install_update(&app, move || {
        let rt = shared.runtime.lock();
        let misses = shared.live_miss_streak.load(Ordering::SeqCst);
        if !updater::is_safe_to_install_update(
            &rt.phase,
            &rt.gameflow_phase,
            rt.live_client_connected,
            misses,
        ) {
            return Err(AppError::Updater(
                "Cannot install update while League Champ Select or an active match is running."
                    .to_string(),
            ));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn stage_update(app: AppHandle, state: State<'_, Arc<SharedState>>) -> AppResult<String> {
    updater::stage_update_for_quit(&app, &state.pending_update).await
}

#[tauri::command]
pub async fn get_ddragon_catalog(state: State<'_, Arc<SharedState>>) -> AppResult<Option<Value>> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s.db_read.lock();
        storage::load_ddragon_catalog(&conn)
    })
    .await
}

#[tauri::command]
pub async fn save_ddragon_catalog(
    state: State<'_, Arc<SharedState>>,
    patch_version: String,
    payload: Value,
) -> AppResult<()> {
    const MAX_DDRAGON_CATALOG_BYTES: usize = 2 * 1024 * 1024;
    let serialized = serde_json::to_vec(&payload).map_err(|e| AppError::Storage(e.to_string()))?;
    if serialized.len() > MAX_DDRAGON_CATALOG_BYTES {
        return Err(AppError::SecurityPolicy(
            "DDragon catalog payload exceeds 2 MB limit".to_string(),
        ));
    }
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::save_ddragon_catalog(&conn, &patch_version, &payload)
    })
    .await
}

#[tauri::command]
pub async fn delete_all_local_data(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
) -> AppResult<()> {
    let shared = state.inner().clone();
    let defaults = run_blocking(&shared, |s| {
        crate::commands::recording::stop_and_finalize_active_recording(s);
        let defaults = {
            let mut conn = s.db.lock();
            storage::delete_all_local_data(&mut conn)?;
            storage::load_settings_with_options(&conn, false, Some(&s.keyring_flags))?
        };
        // Only purge Credential Manager secrets once the SQLite wipe succeeded.
        storage::delete_all_keyring_secrets();
        s.keyring_flags.refresh_from_keyring();
        let mut defaults = defaults;
        let flags = s.keyring_flags.snapshot(&defaults.ai_coach.provider);
        defaults.has_api_key = flags.has_api_key;
        defaults.has_proxy_token = flags.has_proxy_token;
        defaults.ai_coach.has_api_key = flags.has_ai_key;
        defaults.ai_coach.has_gemini_key = flags.has_gemini_key;
        defaults.ai_coach.has_openai_key = flags.has_openai_key;
        defaults.ai_coach.has_anthropic_key = flags.has_anthropic_key;
        s.update_settings_cache(&defaults);

        for rec_dir in [&s.recordings_dir, &s.legacy_recordings_dir] {
            if let Ok(entries) = std::fs::read_dir(rec_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if crate::recorder::is_safe_recording_path(rec_dir, &path) {
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
        }
        if let Ok(entries) = std::fs::read_dir(&s.pack_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("json") {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
        *s.active_pack_cache.write() = None;
        if let Ok(entries) = std::fs::read_dir(&s.log_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) == Some("log") {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }

        Ok(defaults)
    })
    .await?;
    {
        let mut rt = state.runtime.lock();
        rt.summoner_profile = None;
        rt.live_game = None;
        rt.champ_select = None;
    }
    state
        .overlay
        .sync_appearance_preferences(Some(&app), &defaults);
    Ok(())
}

#[tauri::command]
pub fn log_frontend_error(source: String, message: String, stack: Option<String>) {
    let strip_newlines = |raw: &str, max_len: usize| -> String {
        raw.trim()
            .chars()
            .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
            .take(max_len)
            .collect()
    };
    let clean_source = strip_newlines(&source, 64);
    let clean_msg = strip_newlines(&message, 500);
    let clean_stack = strip_newlines(stack.as_deref().unwrap_or_default(), 1200);
    tracing::error!(
        frontend_source = %clean_source,
        error = %clean_msg,
        stack = %clean_stack,
        "Frontend runtime error reported"
    );
}

#[tauri::command]
pub async fn list_lesson_cards(
    state: State<'_, Arc<SharedState>>,
    role: Option<String>,
    limit: Option<usize>,
) -> AppResult<Vec<LessonCardRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::list_lesson_cards(&conn, role.as_deref(), limit.unwrap_or(100))
    })
    .await
}

#[tauri::command]
pub async fn upsert_lesson_card(
    state: State<'_, Arc<SharedState>>,
    id: Option<String>,
    role: String,
    champion: String,
    title: String,
    content: String,
    source: String,
) -> AppResult<LessonCardRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::upsert_lesson_card(
            &conn,
            id.as_deref(),
            &role,
            &champion,
            &title,
            &content,
            &source,
        )
    })
    .await
}

#[tauri::command]
pub async fn review_lesson_card(
    state: State<'_, Arc<SharedState>>,
    id: String,
    remembered: bool,
) -> AppResult<LessonCardRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::review_lesson_card(&conn, &id, remembered)
    })
    .await
}

#[tauri::command]
pub async fn delete_lesson_card(state: State<'_, Arc<SharedState>>, id: String) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::delete_lesson_card(&conn, &id)
    })
    .await
}

#[tauri::command]
pub async fn save_readiness_checkin(
    state: State<'_, Arc<SharedState>>,
    mood: String,
    note: String,
) -> AppResult<ReadinessCheckinRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::save_readiness_checkin(&conn, &mood, &note)
    })
    .await
}

#[tauri::command]
pub async fn list_readiness_checkins(
    state: State<'_, Arc<SharedState>>,
    limit: Option<usize>,
) -> AppResult<Vec<ReadinessCheckinRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::list_readiness_checkins(&conn, limit.unwrap_or(20))
    })
    .await
}

#[tauri::command]
pub async fn save_puzzle_attempt(
    state: State<'_, Arc<SharedState>>,
    match_id: String,
    moment_key: String,
    chosen_index: i64,
    correct: bool,
) -> AppResult<PuzzleAttemptRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::save_puzzle_attempt(&conn, &match_id, &moment_key, chosen_index, correct)
    })
    .await
}

#[tauri::command]
pub async fn list_puzzle_attempts(
    state: State<'_, Arc<SharedState>>,
    match_id: Option<String>,
    limit: Option<usize>,
) -> AppResult<Vec<PuzzleAttemptRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::list_puzzle_attempts(&conn, match_id.as_deref(), limit.unwrap_or(100))
    })
    .await
}

#[tauri::command]
pub async fn list_if_then_plans(
    state: State<'_, Arc<SharedState>>,
    role: Option<String>,
) -> AppResult<Vec<IfThenPlanRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db_read.lock();
        storage::list_if_then_plans(&conn, role.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn upsert_if_then_plan(
    state: State<'_, Arc<SharedState>>,
    id: Option<String>,
    role: String,
    trigger_text: String,
    action_text: String,
    active: bool,
) -> AppResult<IfThenPlanRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::upsert_if_then_plan(
            &conn,
            id.as_deref(),
            &role,
            &trigger_text,
            &action_text,
            active,
        )
    })
    .await
}

#[tauri::command]
pub async fn delete_if_then_plan(state: State<'_, Arc<SharedState>>, id: String) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::delete_if_then_plan(&conn, &id)
    })
    .await
}
