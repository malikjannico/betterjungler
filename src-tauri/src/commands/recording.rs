use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::lcu;
use crate::recorder::{self, HardwareEncoderStatus, RecordingRuntimeStatus};
use crate::replay_api::{self, GameCfgReplayStatus, ReplaySeekResult, RoflReplayInfo};
use crate::storage::{self, RecordingClipRecord, RecordingRecord, RecordingSettings};
use crate::SharedState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchRecordingBundle {
    pub recording: Option<RecordingRecord>,
    pub clips: Vec<RecordingClipRecord>,
    pub rofl: Option<RoflReplayInfo>,
    pub replay_api_connected: bool,
    pub replay_api_enabled: bool,
}

pub(crate) fn enforce_recording_quota(
    conn: &Connection,
    allowed_dirs: &[&std::path::Path],
    settings: &RecordingSettings,
    active_recording_id: Option<&str>,
) {
    let Ok(records) = storage::list_all_recordings(conn) else {
        return;
    };
    let protected_ids = storage::list_recording_ids_with_pinned_clips(conn).unwrap_or_default();
    let max_bytes = u64::from(settings.max_storage_gb.clamp(1, 50)) * 1024 * 1024 * 1024;
    let mut keep_last_n = usize::from(settings.keep_last_n_games.clamp(1, 100));
    if settings.preset == "clips_only" {
        keep_last_n = keep_last_n.min(3);
    }
    let evict_ids = storage::plan_quota_evictions(&records, &protected_ids, max_bytes, keep_last_n);
    for id in evict_ids {
        if active_recording_id == Some(id.as_str()) {
            continue;
        }
        if let Ok(Some(rec)) = storage::get_recording_by_id(conn, &id) {
            let candidate = PathBuf::from(&rec.file_path);
            if candidate.exists() {
                if !recorder::is_safe_recording_path_in_any(allowed_dirs, &candidate) {
                    continue;
                }
                if let Err(err) = std::fs::remove_file(&candidate) {
                    tracing::warn!(error = %err, recording_id = %id, "Skipping quota eviction because recording file could not be removed");
                    continue;
                }
            }
            let _ = storage::delete_recording_rows(conn, &id);
        }
    }
}

pub(crate) fn stop_and_finalize_active_recording(shared: &SharedState) {
    let Some(stopped) = shared.recorder.stop_recording() else {
        return;
    };
    let rec_settings = shared
        .recording_settings
        .read()
        .map(|s| s.clone())
        .unwrap_or_default();
    if let Ok(conn) = shared.db.lock() {
        let _ = storage::finalize_recording(
            &conn,
            &stopped.recording_id,
            &stopped.ended_at,
            stopped.duration_sec,
            stopped.size_bytes,
            &stopped.status,
        );
        enforce_recording_quota(
            &conn,
            &[
                shared.recordings_dir.as_path(),
                shared.legacy_recordings_dir.as_path(),
            ],
            &rec_settings,
            None,
        );
    }
}

pub(crate) async fn stop_and_finalize_active_recording_async(shared: &Arc<SharedState>) {
    let shared_clone = Arc::clone(shared);
    if let Err(err) =
        tokio::task::spawn_blocking(move || stop_and_finalize_active_recording(&shared_clone)).await
    {
        tracing::warn!(error = %err, "Blocking recording finalization task failed");
    }
}

#[tauri::command]
pub async fn probe_hardware_encoder(
    state: State<'_, Arc<SharedState>>,
) -> AppResult<HardwareEncoderStatus> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let install_path = s.install_path.read().map(|p| p.clone()).unwrap_or_default();
        let status = recorder::probe_hardware_encoder(&install_path);
        if let Ok(mut cache) = s.hardware_probe_cache.lock() {
            *cache = Some(status.clone());
        }
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn get_recording_status(
    state: State<'_, Arc<SharedState>>,
) -> AppResult<RecordingRuntimeStatus> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let preset = s
            .recording_settings
            .read()
            .map(|r| r.preset.clone())
            .unwrap_or_else(|_| "720p30".to_string());
        let cached_hw = s
            .hardware_probe_cache
            .lock()
            .ok()
            .and_then(|c| c.as_ref().map(|st| st.hardware_available));
        let hw_ok = match cached_hw {
            Some(avail) => avail,
            None => {
                let install_path = s.install_path.read().map(|p| p.clone()).unwrap_or_default();
                let probed = recorder::probe_hardware_encoder(&install_path);
                let avail = probed.hardware_available;
                if let Ok(mut cache) = s.hardware_probe_cache.lock() {
                    *cache = Some(probed);
                }
                avail
            }
        };
        Ok(s.recorder.status(&preset, hw_ok))
    })
    .await
}

#[tauri::command]
pub async fn list_recordings(
    state: State<'_, Arc<SharedState>>,
) -> AppResult<Vec<RecordingRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s
            .db_read
            .lock()
            .map_err(|e| AppError::Storage(e.to_string()))?;
        storage::list_recordings(&conn, 50)
    })
    .await
}

#[tauri::command]
pub async fn get_match_recording(
    state: State<'_, Arc<SharedState>>,
    match_id: String,
) -> AppResult<MatchRecordingBundle> {
    let shared = state.inner().clone();
    let mid_clone = match_id.clone();
    let (recording, clips) = run_blocking(&shared, move |s| {
        let conn = s
            .db_read
            .lock()
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let mut rec = storage::get_recording_for_match(&conn, &mid_clone)?;
        if rec.is_none() {
            if let Ok(played_at) = conn.query_row(
                "SELECT played_at FROM matches_fact WHERE match_id = ?1 LIMIT 1",
                rusqlite::params![&mid_clone],
                |row| row.get::<_, String>(0),
            ) {
                drop(conn);
                let write_conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
                rec =
                    storage::bind_unlinked_recording_to_match(&write_conn, &mid_clone, &played_at)?;
                let clips = match &rec {
                    Some(r) => storage::list_recording_clips(&write_conn, &r.id)?,
                    None => Vec::new(),
                };
                return Ok((rec, clips));
            }
        }
        let clips = match &rec {
            Some(r) => storage::list_recording_clips(&conn, &r.id)?,
            None => Vec::new(),
        };
        Ok((rec, clips))
    })
    .await?;

    let install_path = state
        .install_path
        .read()
        .map(|p| p.clone())
        .unwrap_or_default();
    let mid_rofl = match_id.clone();
    let (cfg, rofl) = run_blocking(&shared, move |_s| {
        Ok((
            replay_api::inspect_game_cfg(&install_path),
            replay_api::discover_rofl_for_match(&mid_rofl, None),
        ))
    })
    .await?;
    let playback = replay_api::get_replay_api_status(&state.loopback_client).await;

    Ok(MatchRecordingBundle {
        recording,
        clips,
        rofl,
        replay_api_connected: playback.connected,
        replay_api_enabled: cfg.replay_api_enabled,
    })
}

#[tauri::command]
pub async fn toggle_recording_pin(
    state: State<'_, Arc<SharedState>>,
    recording_id: String,
    pinned: bool,
) -> AppResult<Option<RecordingRecord>> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        storage::set_recording_pinned(&conn, &recording_id, pinned)
    })
    .await
}

#[tauri::command]
pub async fn delete_recording(
    state: State<'_, Arc<SharedState>>,
    recording_id: String,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        if s.recorder.active_recording_id().as_deref() == Some(recording_id.as_str()) {
            return Err(AppError::Storage(
                "Cannot delete a recording while it is actively capturing.".to_string(),
            ));
        }
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        if let Some(existing) = storage::get_recording_by_id(&conn, &recording_id)? {
            let candidate = PathBuf::from(&existing.file_path);
            if candidate.exists()
                && recorder::is_safe_recording_path_in_any(
                    &[
                        s.recordings_dir.as_path(),
                        s.legacy_recordings_dir.as_path(),
                    ],
                    &candidate,
                )
            {
                std::fs::remove_file(&candidate).map_err(|e| {
                    AppError::Storage(format!(
                        "Unable to remove recording video file (close player or retry): {e}"
                    ))
                })?;
            }
            let _ = storage::delete_recording_rows(&conn, &recording_id)?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn save_recording_clip(
    state: State<'_, Arc<SharedState>>,
    recording_id: String,
    match_id: Option<String>,
    label: String,
    kind: String,
    game_time_sec: f64,
) -> AppResult<RecordingClipRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        if storage::get_recording_by_id(&conn, &recording_id)?.is_none() {
            return Err(AppError::Storage(format!(
                "Recording not found for clip: {recording_id}"
            )));
        }
        let clean_time = if game_time_sec.is_finite() {
            game_time_sec.max(0.0)
        } else {
            0.0
        };
        let clean_label: String = label.trim().chars().take(120).collect();
        let final_label = if clean_label.is_empty() {
            "Saved Clip".to_string()
        } else {
            clean_label
        };
        let clean_kind = match kind.trim() {
            "bookmark" | "mistake" | "highlight" | "death" | "objective" => kind.trim().to_string(),
            _ => "bookmark".to_string(),
        };
        let start_sec = (clean_time - 12.0).max(0.0);
        let end_sec = clean_time + 6.0;
        let now = chrono::Utc::now();
        let seq = s.clip_seq.fetch_add(1, Ordering::Relaxed);
        let clip = RecordingClipRecord {
            id: format!("clip-{}-{seq}", now.timestamp_millis()),
            recording_id,
            match_id,
            label: final_label,
            kind: clean_kind,
            game_time_sec: clean_time,
            start_sec,
            end_sec,
            pinned: true,
            created_at: now.to_rfc3339(),
            notes: String::new(),
            tags: Vec::new(),
        };
        storage::upsert_recording_clip(&conn, &clip)?;
        Ok(clip)
    })
    .await
}

#[tauri::command]
pub async fn update_recording_clip(
    state: State<'_, Arc<SharedState>>,
    clip_id: String,
    label: String,
    notes: String,
    tags: Vec<String>,
    pinned: Option<bool>,
) -> AppResult<RecordingClipRecord> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        storage::update_recording_clip(&conn, &clip_id, &label, &notes, &tags, pinned)
    })
    .await
}

#[tauri::command]
pub async fn delete_recording_clip(
    state: State<'_, Arc<SharedState>>,
    clip_id: String,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        storage::delete_recording_clip(&conn, &clip_id)
    })
    .await
}

pub(crate) fn record_live_bookmark_sync(
    shared: &SharedState,
    label: Option<String>,
    game_time_sec: Option<f64>,
) -> Value {
    let live_sec = game_time_sec
        .filter(|t| t.is_finite() && *t >= 0.0)
        .or_else(|| {
            shared.runtime.lock().ok().and_then(|rt| {
                rt.live_game
                    .as_ref()
                    .and_then(|g| g.pointer("/gameData/gameTime").and_then(|v| v.as_f64()))
            })
        })
        .unwrap_or(0.0);
    let mins = (live_sec.floor() as i64) / 60;
    let secs = (live_sec.floor() as i64) % 60;
    let formatted_clock = format!("{mins}:{secs:02}");
    let clean_label = label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(100).collect::<String>())
        .unwrap_or_else(|| format!("Bookmark @ {formatted_clock}"));

    if let Some((rec_id, _elapsed)) = shared.recorder.current_elapsed_sec() {
        if let Ok(conn) = shared.db.lock() {
            let now = chrono::Utc::now();
            let seq = shared.clip_seq.fetch_add(1, Ordering::Relaxed);
            let clip = RecordingClipRecord {
                id: format!("clip-{}-{seq}", now.timestamp_millis()),
                recording_id: rec_id,
                match_id: None,
                label: clean_label.clone(),
                kind: "bookmark".to_string(),
                game_time_sec: live_sec,
                start_sec: (live_sec - 12.0).max(0.0),
                end_sec: live_sec + 6.0,
                pinned: true,
                created_at: now.to_rfc3339(),
                notes: "Live bookmark hotkey".to_string(),
                tags: vec!["live-bookmark".to_string()],
            };
            if storage::upsert_recording_clip(&conn, &clip).is_ok() {
                return serde_json::json!({
                    "label": clip.label,
                    "gameTimeSec": clip.game_time_sec,
                    "savedToClip": true,
                    "clipId": clip.id,
                    "createdAt": clip.created_at,
                });
            }
        }
    }

    serde_json::json!({
        "label": clean_label,
        "gameTimeSec": live_sec,
        "savedToClip": false,
        "clipId": null,
        "createdAt": chrono::Utc::now().to_rfc3339(),
    })
}

pub(crate) fn trigger_live_bookmark(
    app: &AppHandle,
    shared: &SharedState,
    label: Option<String>,
    game_time_sec: Option<f64>,
) -> Value {
    let payload = record_live_bookmark_sync(shared, label, game_time_sec);
    let _ = app.emit_to("hud", "hud-bookmark-saved", payload.clone());
    let _ = app.emit_to("main", "hud-bookmark-saved", payload.clone());
    payload
}

#[tauri::command]
pub async fn save_live_bookmark(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    label: Option<String>,
    game_time_sec: Option<f64>,
) -> AppResult<Value> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        Ok(trigger_live_bookmark(&app, s, label, game_time_sec))
    })
    .await
}

#[tauri::command]
pub async fn open_recordings_folder(state: State<'_, Arc<SharedState>>) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        std::fs::create_dir_all(&s.recordings_dir).map_err(|e| AppError::Storage(e.to_string()))?;
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(&s.recordings_dir)
                .spawn()
                .map_err(|e| AppError::Overlay(e.to_string()))?;
        }
        #[cfg(not(target_os = "windows"))]
        {
            tracing::info!(
                recordings_dir = %s.recordings_dir.display(),
                "Open recordings folder requested on non-Windows host"
            );
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn inspect_replay_config(
    state: State<'_, Arc<SharedState>>,
) -> AppResult<GameCfgReplayStatus> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let install_path = s.install_path.read().map(|p| p.clone()).unwrap_or_default();
        Ok(replay_api::inspect_game_cfg(&install_path))
    })
    .await
}

#[tauri::command]
pub async fn set_replay_api_enabled(
    state: State<'_, Arc<SharedState>>,
    enable: bool,
) -> AppResult<GameCfgReplayStatus> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let install_path = s.install_path.read().map(|p| p.clone()).unwrap_or_default();
        let cfg_status = replay_api::set_game_cfg_replay_api(&install_path, enable)?;
        if let Ok(conn) = s.db.lock() {
            if let Ok(mut settings) = storage::load_settings(&conn) {
                settings.recording.replay_api_enabled = cfg_status.replay_api_enabled;
                let _ = storage::save_settings(&conn, &settings);
                s.update_settings_cache(&settings);
            }
        }
        Ok(cfg_status)
    })
    .await
}

#[tauri::command]
pub async fn seek_riot_replay(
    state: State<'_, Arc<SharedState>>,
    match_id: String,
    time_sec: f64,
    launch_if_closed: bool,
) -> AppResult<ReplaySeekResult> {
    let target_sec = if time_sec.is_finite() {
        time_sec.max(0.0)
    } else {
        0.0
    };
    let install_path = state
        .install_path
        .read()
        .map(|p| p.clone())
        .unwrap_or_default();
    let shared = state.inner().clone();
    let mid_rofl = match_id.clone();
    let rofl = run_blocking(&shared, move |_s| {
        Ok(replay_api::discover_rofl_for_match(&mid_rofl, None))
    })
    .await?;

    let playback_now = replay_api::get_replay_api_status(&state.loopback_client).await;
    if playback_now.connected {
        let updated =
            replay_api::seek_replay_api(&state.loopback_client, target_sec, false).await?;
        return Ok(ReplaySeekResult {
            status: "seeked".to_string(),
            message: format!("Jumped LoL Replay to {:.0}s.", updated.time),
            target_sec,
            playback: Some(updated),
            rofl,
        });
    }

    if launch_if_closed {
        if let Some(creds) = lcu::discover_lockfile(&install_path) {
            if replay_api::launch_lcu_replay(&state.loopback_client, &creds, &match_id)
                .await
                .is_ok()
            {
                return Ok(ReplaySeekResult {
                    status: "launched".to_string(),
                    message: format!(
                        "Requested League Client replay watch. Click Seek once loaded to jump to {:.0}s.",
                        target_sec
                    ),
                    target_sec,
                    playback: None,
                    rofl,
                });
            }
        }
        if let Some(found) = rofl.clone() {
            let install_clone = install_path.clone();
            let found_clone = found.clone();
            run_blocking(&shared, move |_s| {
                replay_api::launch_rofl_replay(&install_clone, &found_clone)
            })
            .await?;
            return Ok(ReplaySeekResult {
                status: "launched".to_string(),
                message: format!(
                    "Launched {} in League Replay Client. Click Seek once loaded to jump to {:.0}s.",
                    found.file_name, target_sec
                ),
                target_sec,
                playback: None,
                rofl,
            });
        }
    }

    Ok(ReplaySeekResult {
        status: "unavailable".to_string(),
        message: "No open Riot Replay API session or .rofl replay file found for this match."
            .to_string(),
        target_sec,
        playback: None,
        rofl,
    })
}
