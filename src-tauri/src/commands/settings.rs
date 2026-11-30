use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::riot_api::{self, ApiKeyHealthStatus};
use crate::storage::{self, UserSettings};
use crate::updater::{self, AppMetaInfo, UpdateCheckResult};
use crate::{commands, SharedState};

#[tauri::command]
pub async fn get_settings(state: State<'_, Arc<SharedState>>) -> AppResult<UserSettings> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s
            .db_read
            .lock()
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let loaded = storage::load_settings(&conn)?;
        s.update_settings_cache(&loaded);
        Ok(loaded)
    })
    .await
}

#[tauri::command]
pub async fn save_settings(
    state: State<'_, Arc<SharedState>>,
    mut settings: UserSettings,
) -> AppResult<()> {
    settings.update_mode = updater::normalize_update_mode(&settings.update_mode);
    settings.primary_role = storage::normalize_coached_role(&settings.primary_role, "jungle");
    settings.secondary_role = storage::normalize_coached_role(&settings.secondary_role, "bottom");
    settings.audio_callouts_mode =
        storage::normalize_audio_callouts_mode(&settings.audio_callouts_mode);
    settings.stop_loss_streak = settings.stop_loss_streak.clamp(1, 5);
    settings.max_session_minutes = settings.max_session_minutes.clamp(30, 480);
    settings.recording.preset = storage::normalize_recording_preset(&settings.recording.preset);
    settings.recording.max_storage_gb = settings.recording.max_storage_gb.clamp(1, 50);
    settings.recording.keep_last_n_games = settings.recording.keep_last_n_games.clamp(1, 100);
    let trimmed_install = settings.lol_install_path.trim().to_string();
    settings.lol_install_path = if trimmed_install.is_empty() {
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
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        // Window bounds & overlay state are owned by dedicated handlers; preserve stored values
        if let Ok(existing) = storage::load_settings(&conn) {
            settings.window_width = existing.window_width;
            settings.window_height = existing.window_height;
            settings.window_x = existing.window_x;
            settings.window_y = existing.window_y;
            settings.hud_corner = existing.hud_corner;
            settings.overlay_hotkey = existing.overlay_hotkey;
            settings.bookmark_hotkey = existing.bookmark_hotkey;
            settings.hud_opacity = existing.hud_opacity;
            settings.hud_scale = existing.hud_scale;
            settings.hud_monitor = existing.hud_monitor;
            settings.minimap_side = existing.minimap_side;
            settings.hud_x = existing.hud_x;
            settings.hud_y = existing.hud_y;
            settings.hud_locked = existing.hud_locked;
            settings.hud_widgets = existing.hud_widgets;
        }
        storage::save_settings(&conn, &settings)?;
        let refreshed = storage::load_settings(&conn).unwrap_or(settings);
        s.update_settings_cache(&refreshed);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn save_riot_api_key(
    state: State<'_, Arc<SharedState>>,
    api_key: String,
) -> AppResult<bool> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        storage::save_riot_api_key(&api_key)?;
        if let Ok(conn) = s.db_read.lock() {
            if let Ok(loaded) = storage::load_settings(&conn) {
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
        if let Ok(conn) = s.db_read.lock() {
            if let Ok(loaded) = storage::load_settings(&conn) {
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
            std::process::Command::new("explorer")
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
        let rt = shared
            .runtime
            .lock()
            .map_err(|e| AppError::Updater(e.to_string()))?;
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
        let conn = s
            .db_read
            .lock()
            .map_err(|e| AppError::Storage(e.to_string()))?;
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
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        storage::save_ddragon_catalog(&conn, &patch_version, &payload)
    })
    .await
}
