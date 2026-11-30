mod ai_coach;
mod commands;
mod error;
mod high_elo_sampler;
mod lcu;
mod live_client;
mod overlay;
mod patch_pack;
mod rate_limiter;
mod recorder;
mod replay_api;
mod riot_api;
mod storage;
mod updater;

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tracing_subscriber::EnvFilter;

use crate::commands::hud::apply_hud_lock_state;
use crate::commands::recording::{
    stop_and_finalize_active_recording, stop_and_finalize_active_recording_async,
};
use crate::commands::*;
use crate::lcu::SanitizedChampSelectSession;
use crate::live_client::LiveClientPollResult;
use crate::overlay::OverlayController;
use crate::rate_limiter::RiotRateLimiter;
use crate::recorder::HardwareEncoderStatus;
use crate::riot_api::SummonerProfileSummary;
use crate::storage::{RecordingRecord, RecordingSettings, UserSettings};

const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRuntimeState {
    pub phase: String,
    pub gameflow_phase: String,
    pub can_install_update: bool,
    pub lcu_connected: bool,
    pub live_client_connected: bool,
    pub champ_select: Option<SanitizedChampSelectSession>,
    pub live_game: Option<Value>,
    pub summoner_profile: Option<SummonerProfileSummary>,
    pub patch_version: String,
    pub recording_status: String,
    pub recording_elapsed_sec: f64,
}

impl Default for AppRuntimeState {
    fn default() -> Self {
        Self {
            phase: "idle".to_string(),
            gameflow_phase: "Unknown".to_string(),
            can_install_update: false,
            lcu_connected: false,
            live_client_connected: false,
            champ_select: None,
            live_game: None,
            summoner_profile: None,
            patch_version: "16.23.1".to_string(),
            recording_status: "idle".to_string(),
            recording_elapsed_sec: 0.0,
        }
    }
}

pub struct SharedState {
    pub(crate) db: Mutex<Connection>,
    pub(crate) runtime: Mutex<AppRuntimeState>,
    pub(crate) overlay: OverlayController,
    pub(crate) loopback_client: reqwest::Client,
    pub(crate) riot_web_client: reqwest::Client,
    pub(crate) ai_client: reqwest::Client,
    pub(crate) riot_limiter: Arc<RiotRateLimiter>,
    pub(crate) install_path: Arc<RwLock<String>>,
    pub(crate) recordings_dir: PathBuf,
    pub(crate) recorder: Arc<recorder::RecorderManager>,
    pub(crate) recording_settings: Arc<RwLock<RecordingSettings>>,
    pub(crate) settings_cache: Arc<RwLock<UserSettings>>,
    pub(crate) active_pack_cache: Arc<RwLock<Option<patch_pack::ActivePatchPackStatus>>>,
    pub(crate) hardware_probe_cache: Mutex<Option<HardwareEncoderStatus>>,
    pub(crate) clip_seq: AtomicU64,
    pub(crate) live_miss_streak: Arc<AtomicU8>,
    pub(crate) pending_update: Mutex<Option<updater::PendingUpdate>>,
    pub(crate) log_dir: PathBuf,
    pub(crate) pack_dir: PathBuf,
}

impl SharedState {
    pub(crate) fn get_cached_settings(&self) -> UserSettings {
        self.settings_cache
            .read()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    pub(crate) fn update_settings_cache(&self, settings: &UserSettings) {
        if let Ok(mut guard) = self.settings_cache.write() {
            *guard = settings.clone();
        }
        if let Ok(mut path_guard) = self.install_path.write() {
            *path_guard = settings.lol_install_path.clone();
        }
        if let Ok(mut rec_guard) = self.recording_settings.write() {
            *rec_guard = settings.recording.clone();
        }
    }
}

pub fn persist_main_window_bounds(app: &AppHandle, shared: &SharedState) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let minimized = window.is_minimized().unwrap_or(false);
    let maximized = window.is_maximized().unwrap_or(false);
    if minimized || maximized {
        return;
    }
    let win_bounds = (window.inner_size(), window.outer_position());
    if let (Ok(size), Ok(pos)) = win_bounds {
        let scale = window.scale_factor().unwrap_or(1.0);
        let w = f64::from(size.width) / scale;
        let h = f64::from(size.height) / scale;
        if w >= 960.0 && h >= 680.0 && pos.x > -10_000 && pos.y > -10_000 {
            if let Ok(conn) = shared.db.lock() {
                if let Ok(mut s) = storage::load_settings(&conn) {
                    s.window_width = Some(w);
                    s.window_height = Some(h);
                    s.window_x = Some(pos.x);
                    s.window_y = Some(pos.y);
                    let _ = storage::save_settings(&conn, &s);
                    shared.update_settings_cache(&s);
                }
            }
        }
    }
}

fn is_terminal_post_game_flow(gameflow: &str) -> bool {
    matches!(
        gameflow,
        "WaitingForStats" | "PreEndOfGame" | "EndOfGame" | "Lobby" | "None"
    )
}

fn is_playable_live_match(
    payload: &serde_json::Value,
    lcu_connected: bool,
    gameflow_phase: &str,
) -> bool {
    let has_active_player = payload
        .pointer("/activePlayer/riotId")
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty())
        || payload
            .pointer("/activePlayer/summonerName")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty());
    if !has_active_player {
        return false;
    }
    !lcu_connected || matches!(gameflow_phase, "InProgress" | "Reconnect")
}

fn should_poll_live_client(lcu_connected: bool, gameflow_phase: &str, was_in_game: bool) -> bool {
    if !lcu_connected || was_in_game {
        return true;
    }
    !matches!(
        gameflow_phase,
        "ChampSelect"
            | "Lobby"
            | "Matchmaking"
            | "ReadyCheck"
            | "None"
            | "PreEndOfGame"
            | "EndOfGame"
            | "WaitingForStats"
    )
}

fn poll_interval_ms(phase: &str, gameflow_phase: &str) -> u64 {
    if phase == "champ_select" || gameflow_phase == "ChampSelect" {
        500
    } else {
        1800
    }
}

fn compute_runtime_fingerprint(state: &AppRuntimeState) -> u64 {
    let mut hasher = DefaultHasher::new();
    state.phase.hash(&mut hasher);
    state.gameflow_phase.hash(&mut hasher);
    state.can_install_update.hash(&mut hasher);
    state.lcu_connected.hash(&mut hasher);
    state.live_client_connected.hash(&mut hasher);
    state.patch_version.hash(&mut hasher);
    state.recording_status.hash(&mut hasher);
    if state.recording_status == "recording" {
        (state.recording_elapsed_sec.floor() as i64).hash(&mut hasher);
    }
    if let Some(ref prof) = state.summoner_profile {
        prof.puuid.hash(&mut hasher);
        prof.league_points.hash(&mut hasher);
    }
    if let Some(ref cs) = state.champ_select {
        serde_json::to_string(cs)
            .unwrap_or_default()
            .hash(&mut hasher);
    }
    if let Some(ref lg) = state.live_game {
        lg.pointer("/gameData/gameTime")
            .and_then(|v| v.as_f64())
            .map(|t| t.floor() as i64)
            .unwrap_or(-1)
            .hash(&mut hasher);
        lg.pointer("/activePlayer/currentGold")
            .and_then(|v| v.as_f64())
            .map(|g| g.round() as i64)
            .unwrap_or(0)
            .hash(&mut hasher);
        lg.pointer("/events/Events")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0)
            .hash(&mut hasher);
        lg.pointer("/allPlayers")
            .and_then(|v| serde_json::to_string(v).ok())
            .unwrap_or_default()
            .hash(&mut hasher);
    }
    hasher.finish()
}

fn spawn_local_poller(app: AppHandle, shared: Arc<SharedState>) {
    enum PollerRecAction {
        None,
        SyncOrStart(f64),
        Stop,
    }

    tauri::async_runtime::spawn(async move {
        let mut post_game_latch_ticks: u8 = 0;
        let mut rec_attempted_for_match = false;
        let mut last_queue_is_ranked: Option<bool> = None;
        let mut boot_tracker = live_client::LiveBootTracker::default();
        let mut last_phase = "idle".to_string();
        let mut last_fingerprint: Option<u64> = None;
        let mut last_emit_at = Instant::now();

        loop {
            let cached_settings = shared.get_cached_settings();
            let install_path = cached_settings.lol_install_path.clone();
            let rec_settings = cached_settings.recording.clone();

            let pre_lcu_elapsed = shared.recorder.current_elapsed_sec();
            let lcu_creds = lcu::discover_lockfile(&install_path);
            let lcu_connected = lcu_creds.is_some();

            let (champ_select, gameflow_phase) = if let Some(ref creds) = lcu_creds {
                let gf = lcu::fetch_gameflow_phase(&shared.loopback_client, creds)
                    .await
                    .unwrap_or_else(|_| "Unknown".to_string());
                let cs = if matches!(gf.as_str(), "ChampSelect" | "Unknown") {
                    lcu::fetch_champ_select_session(&shared.loopback_client, creds)
                        .await
                        .ok()
                        .flatten()
                } else {
                    None
                };
                (cs, gf)
            } else {
                (None, "None".to_string())
            };

            let was_in_game_pre = shared
                .runtime
                .lock()
                .map(|rt| rt.phase == "in_game")
                .unwrap_or(false);
            let live_result =
                if should_poll_live_client(lcu_connected, &gameflow_phase, was_in_game_pre) {
                    live_client::poll_live_client(&shared.loopback_client).await
                } else {
                    LiveClientPollResult::NotInGame
                };

            let locked_result = {
                if let Ok(mut rt) = shared.runtime.lock() {
                    rt.lcu_connected = lcu_connected;
                    rt.gameflow_phase = gameflow_phase.clone();

                    let mut action = PollerRecAction::None;
                    match live_result {
                        LiveClientPollResult::Active(mut payload) => {
                            post_game_latch_ticks = 0;
                            shared.live_miss_streak.store(0, Ordering::SeqCst);
                            rt.phase = "in_game".to_string();
                            rt.live_client_connected = true;
                            let game_time = payload
                                .pointer("/gameData/gameTime")
                                .and_then(|v| v.as_f64())
                                .unwrap_or(0.0);
                            let has_session = shared.recorder.has_active_session();
                            if !rec_settings.enabled && has_session {
                                action = PollerRecAction::Stop;
                            } else if rec_settings.enabled
                                && game_time >= 1.0
                                && is_playable_live_match(&payload, lcu_connected, &gameflow_phase)
                            {
                                action = PollerRecAction::SyncOrStart(game_time);
                            }
                            boot_tracker.observe_and_annotate(&mut payload);
                            rt.live_game = Some(payload);
                        }
                        LiveClientPollResult::Loading => {
                            post_game_latch_ticks = 0;
                            rec_attempted_for_match = false;
                            boot_tracker.reset();
                            shared.live_miss_streak.store(0, Ordering::SeqCst);
                            rt.phase = "loading".to_string();
                            rt.live_client_connected = true;
                            rt.live_game = None;
                        }
                        LiveClientPollResult::NotInGame => {
                            let misses = shared
                                .live_miss_streak
                                .try_update(Ordering::SeqCst, Ordering::SeqCst, |prev| {
                                    Some(prev.saturating_add(1))
                                })
                                .unwrap_or(255)
                                .saturating_add(1);
                            let was_in_game = rt.phase == "in_game";
                            let should_keep_in_game = was_in_game
                                && misses < 3
                                && !is_terminal_post_game_flow(&gameflow_phase);

                            if should_keep_in_game {
                                rt.live_client_connected = false;
                            } else {
                                action = PollerRecAction::Stop;
                                rec_attempted_for_match = false;
                                boot_tracker.reset();
                                rt.live_client_connected = false;
                                rt.live_game = None;
                                if let Some(cs) = champ_select {
                                    post_game_latch_ticks = 0;
                                    last_queue_is_ranked = Some(cs.is_ranked_solo_duo);
                                    rt.phase = "champ_select".to_string();
                                    rt.champ_select = Some(cs);
                                } else {
                                    rt.champ_select = None;
                                    if was_in_game
                                        || matches!(
                                            gameflow_phase.as_str(),
                                            "EndOfGame" | "PreEndOfGame" | "WaitingForStats"
                                        )
                                    {
                                        post_game_latch_ticks = 10;
                                        rt.phase = "post_game".to_string();
                                    } else if post_game_latch_ticks > 0 {
                                        post_game_latch_ticks -= 1;
                                        rt.phase = "post_game".to_string();
                                    } else {
                                        if matches!(
                                            gameflow_phase.as_str(),
                                            "None"
                                                | "Lobby"
                                                | "EndOfGame"
                                                | "PreEndOfGame"
                                                | "WaitingForStats"
                                        ) {
                                            last_queue_is_ranked = None;
                                        }
                                        rt.phase = "idle".to_string();
                                    }
                                }
                            }
                        }
                    }
                    let misses = shared.live_miss_streak.load(Ordering::SeqCst);
                    rt.can_install_update = updater::is_safe_to_install_update(
                        &rt.phase,
                        &rt.gameflow_phase,
                        rt.live_client_connected,
                        misses,
                    );
                    Some((rt.clone(), action))
                } else {
                    None
                }
            };
            let Some((mut updated_snapshot, rec_action)) = locked_result else {
                tokio::time::sleep(Duration::from_millis(1800)).await;
                continue;
            };

            match rec_action {
                PollerRecAction::SyncOrStart(game_time) => {
                    if let Some((rec_id, elapsed_sec)) =
                        pre_lcu_elapsed.or_else(|| shared.recorder.current_elapsed_sec())
                    {
                        if let Ok(conn) = shared.db.lock() {
                            let now_str = chrono::Utc::now().to_rfc3339();
                            let _ = storage::insert_recording_sync_point(
                                &conn,
                                &rec_id,
                                game_time,
                                elapsed_sec,
                                &now_str,
                            );
                        }
                    } else {
                        if shared.recorder.has_active_session() {
                            stop_and_finalize_active_recording_async(&shared).await;
                        }
                        if !rec_attempted_for_match {
                            if rec_settings.auto_record_ranked && last_queue_is_ranked.is_none() {
                                if let Some(ref creds) = lcu_creds {
                                    if let Some(queue_id) =
                                        lcu::fetch_gameflow_queue_id(&shared.loopback_client, creds)
                                            .await
                                    {
                                        last_queue_is_ranked = Some(queue_id == 420);
                                    }
                                }
                            }
                            rec_attempted_for_match = true;
                            let skip_for_non_ranked = rec_settings.auto_record_ranked
                                && last_queue_is_ranked != Some(true);
                            if !skip_for_non_ranked {
                                let shared_rec = Arc::clone(&shared);
                                let preset = rec_settings.preset.clone();
                                let install_path_clone = install_path.clone();
                                let start_res = tokio::task::spawn_blocking(move || {
                                    shared_rec.recorder.start_recording(
                                        &shared_rec.recordings_dir,
                                        &preset,
                                        &install_path_clone,
                                    )
                                })
                                .await;
                                match start_res {
                                    Ok(Ok(started)) => {
                                        if let Ok(conn) = shared.db.lock() {
                                            let row = RecordingRecord {
                                                id: started.recording_id.clone(),
                                                match_id: None,
                                                file_path: started.file_path,
                                                started_at: started.started_at,
                                                ended_at: None,
                                                duration_sec: 0.0,
                                                size_bytes: 0,
                                                width: started.width,
                                                height: started.height,
                                                fps: started.fps,
                                                preset: started.preset,
                                                encoder_name: started.encoder_name,
                                                sync_offset_sec: 0.0,
                                                pinned: false,
                                                status: "recording".to_string(),
                                            };
                                            let _ = storage::insert_recording_started(&conn, &row);
                                            let now_str = chrono::Utc::now().to_rfc3339();
                                            let _ = storage::insert_recording_sync_point(
                                                &conn,
                                                &started.recording_id,
                                                game_time,
                                                0.0,
                                                &now_str,
                                            );
                                        }
                                    }
                                    Ok(Err(err)) => {
                                        tracing::warn!(
                                            error = %err,
                                            "Opt-in WGC recorder could not start"
                                        );
                                    }
                                    Err(err) => {
                                        tracing::warn!(
                                            error = %err,
                                            "Blocking WGC recorder start panicked"
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
                PollerRecAction::Stop => {
                    if shared.recorder.has_active_session() {
                        stop_and_finalize_active_recording_async(&shared).await;
                    }
                }
                PollerRecAction::None => {}
            }

            if let Some((_id, elapsed)) = shared.recorder.current_elapsed_sec() {
                updated_snapshot.recording_status = "recording".to_string();
                updated_snapshot.recording_elapsed_sec = elapsed;
            } else {
                updated_snapshot.recording_status = "idle".to_string();
                updated_snapshot.recording_elapsed_sec = 0.0;
            }
            if let Ok(mut rt) = shared.runtime.lock() {
                rt.recording_status = updated_snapshot.recording_status.clone();
                rt.recording_elapsed_sec = updated_snapshot.recording_elapsed_sec;
            }

            // Phase-driven HUD auto-show / auto-lock / auto-hide & 90s safety auto-lock
            if updated_snapshot.phase == "in_game" && last_phase != "in_game" {
                if cached_settings.auto_show_hud_in_game {
                    let _ = apply_hud_lock_state(&app, &shared, true);
                    let _ = shared.overlay.set_mode(&app, true);
                }
            } else if last_phase == "in_game"
                && matches!(updated_snapshot.phase.as_str(), "post_game" | "idle")
                && shared.overlay.is_hud_visible()
            {
                let _ = shared.overlay.set_mode(&app, false);
            }
            if updated_snapshot.phase == "in_game"
                && shared
                    .overlay
                    .unlocked_elapsed()
                    .is_some_and(|d| d >= Duration::from_secs(90))
            {
                let _ = apply_hud_lock_state(&app, &shared, true);
            }

            let fingerprint = compute_runtime_fingerprint(&updated_snapshot);
            let phase_changed = updated_snapshot.phase != last_phase;
            let heartbeat_due = last_emit_at.elapsed() >= Duration::from_secs(30);
            if phase_changed || last_fingerprint != Some(fingerprint) || heartbeat_due {
                let _ = app.emit_to("main", "game-state-updated", &updated_snapshot);
                if shared.overlay.is_hud_visible()
                    || matches!(updated_snapshot.phase.as_str(), "in_game" | "champ_select")
                {
                    let _ = app.emit_to("hud", "game-state-updated", &updated_snapshot);
                }
                last_fingerprint = Some(fingerprint);
                last_emit_at = Instant::now();
            }
            last_phase = updated_snapshot.phase.clone();

            let sleep_ms =
                poll_interval_ms(&updated_snapshot.phase, &updated_snapshot.gameflow_phase);
            tokio::time::sleep(Duration::from_millis(sleep_ms)).await;
        }
    });
}

fn rotate_log_file_if_needed(log_dir: &Path, base_name: &str) {
    let active = log_dir.join(base_name);
    let Ok(meta) = std::fs::metadata(&active) else {
        return;
    };
    if meta.len() < MAX_LOG_FILE_BYTES {
        return;
    }
    let log3 = log_dir.join(format!("{base_name}.3"));
    let log2 = log_dir.join(format!("{base_name}.2"));
    let log1 = log_dir.join(format!("{base_name}.1"));
    let _ = std::fs::remove_file(&log3);
    if log2.exists() {
        let _ = std::fs::rename(&log2, &log3);
    }
    if log1.exists() {
        let _ = std::fs::rename(&log1, &log2);
    }
    let _ = std::fs::rename(&active, &log1);
}

fn init_file_logging(log_dir: &Path) {
    let _ = std::fs::create_dir_all(log_dir);
    rotate_log_file_if_needed(log_dir, "betterjungler.log");
    let log_file = log_dir.join("betterjungler.log");
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("betterjungler_lib=info,betterjungler=info,warn"));
    if let Ok(file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file)
    {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_ansi(false)
            .with_writer(Mutex::new(file))
            .try_init();
    } else {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_ansi(false)
            .with_writer(std::io::stderr)
            .try_init();
    }
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        "BetterJungler desktop started"
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "hud" {
                    api.prevent_close();
                    let shared = window.state::<Arc<SharedState>>();
                    shared.overlay.mark_hud_hidden();
                    let _ = window.hide();
                    let _ = window
                        .app_handle()
                        .emit_to("main", "overlay-mode-changed", "expanded");
                    let _ = window
                        .app_handle()
                        .emit_to("hud", "overlay-mode-changed", "expanded");
                    return;
                }
                if window.label() == "main" {
                    api.prevent_close();
                    let shared = window.state::<Arc<SharedState>>();
                    persist_main_window_bounds(window.app_handle(), &shared);
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let app_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("betterjungler"));
            let log_dir = app_dir.join("logs");
            let recordings_dir = app_dir.join("recordings");
            let pack_dir = app_dir.join("packs");
            let _ = std::fs::create_dir_all(&recordings_dir);
            let _ = std::fs::create_dir_all(&pack_dir);
            init_file_logging(&log_dir);

            let db_path = app_dir.join("betterjungler.db");
            let conn = storage::init_database(&db_path)?;
            let _ = storage::reconcile_interrupted_recordings(&conn);
            let loopback_client = lcu::build_loopback_client()?;
            let riot_web_client = riot_api::build_riot_web_client()?;
            let ai_client = ai_coach::build_ai_client()?;
            let overlay_ctrl = OverlayController::default();
            let initial_settings = storage::load_settings(&conn).unwrap_or_default();
            overlay_ctrl.apply_preferences(
                None,
                &initial_settings.hud_corner,
                &initial_settings.overlay_hotkey,
                initial_settings.hud_opacity,
                initial_settings.hud_scale,
                &initial_settings.hud_monitor,
                &initial_settings.minimap_side,
            );
            overlay_ctrl.set_custom_position(
                None,
                initial_settings.hud_x,
                initial_settings.hud_y,
                false,
            );
            overlay_ctrl.set_hud_widgets(None, initial_settings.hud_widgets.clone());

            if let Some(main_win) = app.get_webview_window("main") {
                if let Some(icon) = app.default_window_icon().cloned() {
                    if let Err(err) = main_win.set_icon(icon) {
                        tracing::warn!(error = %err, "Failed to bind main window taskbar icon");
                    }
                }
                let saved_dims = (
                    initial_settings.window_width,
                    initial_settings.window_height,
                );
                if let (Some(w), Some(h)) = saved_dims {
                    if w >= 960.0 && h >= 680.0 {
                        let _ = main_win.set_size(tauri::LogicalSize::new(w, h));
                    }
                    let saved_pos = (initial_settings.window_x, initial_settings.window_y);
                    if let (Some(px), Some(py)) = saved_pos {
                        let in_bounds = app
                            .available_monitors()
                            .map(|monitors| {
                                monitors.into_iter().any(|m| {
                                    let mp = m.position();
                                    let ms = m.size();
                                    (mp.x - 100..mp.x + ms.width as i32).contains(&px)
                                        && (mp.y - 40..mp.y + ms.height as i32).contains(&py)
                                })
                            })
                            .unwrap_or(false);
                        if in_bounds {
                            let _ = main_win.set_position(tauri::PhysicalPosition::new(px, py));
                        }
                    }
                }
            }

            let initial_hotkey = initial_settings.overlay_hotkey.clone();
            let shared = Arc::new(SharedState {
                db: Mutex::new(conn),
                runtime: Mutex::new(AppRuntimeState::default()),
                overlay: overlay_ctrl.clone(),
                loopback_client,
                riot_web_client,
                ai_client,
                riot_limiter: Arc::new(RiotRateLimiter::with_default_pacing()),
                install_path: Arc::new(RwLock::new(initial_settings.lol_install_path.clone())),
                recordings_dir,
                recorder: Arc::new(recorder::RecorderManager::default()),
                recording_settings: Arc::new(RwLock::new(initial_settings.recording.clone())),
                settings_cache: Arc::new(RwLock::new(initial_settings)),
                active_pack_cache: Arc::new(RwLock::new(None)),
                hardware_probe_cache: Mutex::new(None),
                clip_seq: AtomicU64::new(1),
                live_miss_streak: Arc::new(AtomicU8::new(0)),
                pending_update: Mutex::new(None),
                log_dir,
                pack_dir,
            });

            let quit_shared = shared.clone();
            let on_quit: Arc<dyn Fn(&AppHandle) + Send + Sync> = Arc::new(move |handle| {
                stop_and_finalize_active_recording(&quit_shared);
                persist_main_window_bounds(handle, &quit_shared);
                let is_safe = quit_shared
                    .runtime
                    .lock()
                    .map(|rt| {
                        let misses = quit_shared.live_miss_streak.load(Ordering::SeqCst);
                        updater::is_safe_to_install_update(
                            &rt.phase,
                            &rt.gameflow_phase,
                            rt.live_client_connected,
                            misses,
                        )
                    })
                    .unwrap_or(false);
                if let Err(err) =
                    updater::apply_staged_update_if_safe(&quit_shared.pending_update, is_safe)
                {
                    tracing::warn!(error = %err, "Failed to install staged update on quit");
                }
                handle.exit(0);
            });

            let lock_shared = shared.clone();
            let on_toggle_lock: Arc<dyn Fn(&AppHandle) + Send + Sync> = Arc::new(move |handle| {
                let next_locked = !lock_shared.overlay.is_hud_locked();
                if let Err(err) = apply_hud_lock_state(handle, &lock_shared, next_locked) {
                    tracing::warn!(error = %err, "Failed to toggle HUD drag lock via tray");
                }
            });

            if let Err(err) = overlay::setup_overlay_controls(
                app.handle(),
                overlay_ctrl,
                &initial_hotkey,
                on_toggle_lock,
                on_quit,
            ) {
                tracing::warn!(
                    error = %err,
                    "Failed to register initial overlay hotkey; continuing with tray controls"
                );
            }

            app.manage(shared.clone());
            spawn_local_poller(app.handle().clone(), shared);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_state,
            set_overlay_mode,
            get_settings,
            save_settings,
            save_riot_api_key,
            sync_ddragon,
            fetch_summoner_profile,
            get_lcu_profile,
            apply_runes_and_spells,
            sync_recent_matches,
            get_cached_matches,
            get_climb_goals,
            upsert_climb_goal,
            delete_climb_goal,
            set_focus_goal,
            refresh_high_elo_meta,
            get_cached_meta_snapshot,
            save_ai_api_key,
            generate_ai_debrief,
            test_ai_connection,
            validate_ai_response,
            submit_ai_feedback,
            update_overlay_preferences,
            set_hud_locked,
            save_hud_position,
            reset_hud_position,
            save_hud_widgets,
            reset_hud_widgets,
            get_lp_history,
            check_riot_api_key_health,
            get_app_meta,
            open_logs_folder,
            check_update,
            install_update,
            stage_update,
            probe_hardware_encoder,
            get_recording_status,
            list_recordings,
            get_match_recording,
            toggle_recording_pin,
            delete_recording,
            save_recording_clip,
            update_recording_clip,
            delete_recording_clip,
            open_recordings_folder,
            get_personal_learning_snapshot,
            get_active_patch_pack,
            install_signed_patch_pack,
            check_and_update_patch_pack,
            inspect_replay_config,
            set_replay_api_enabled,
            seek_riot_replay,
            get_ddragon_catalog,
            save_ddragon_catalog
        ])
        .run(tauri::generate_context!())
        .expect("error while running BetterJungler");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::riot::record_lp_if_changed;

    fn sample_profile(tier: &str, rank: &str, lp: i32) -> SummonerProfileSummary {
        SummonerProfileSummary {
            riot_id: "Tester#EUW".to_string(),
            puuid: "puuid-test".to_string(),
            region: "EUW1".to_string(),
            summoner_level: 120,
            profile_icon_id: Some(29),
            tier: tier.to_string(),
            rank: rank.to_string(),
            league_points: lp,
            wins: 10,
            losses: 8,
            top_mastery_champion_ids: vec![234],
        }
    }

    #[test]
    fn lp_recorder_deduplicates_by_match_id_and_captures_zero_lp_demotion_shield() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        storage::run_migrations(&conn).expect("migrations");

        record_lp_if_changed(
            &conn,
            &sample_profile("GOLD", "IV", 20),
            Some(true),
            Some("M1".to_string()),
        );
        record_lp_if_changed(
            &conn,
            &sample_profile("GOLD", "IV", 0),
            Some(true),
            Some("M2".to_string()),
        );
        record_lp_if_changed(
            &conn,
            &sample_profile("GOLD", "IV", 0),
            Some(false),
            Some("M3".to_string()),
        );
        record_lp_if_changed(
            &conn,
            &sample_profile("GOLD", "IV", 0),
            Some(false),
            Some("M3".to_string()),
        );
        record_lp_if_changed(
            &conn,
            &sample_profile("GOLD", "IV", 42),
            Some(true),
            Some("M4".to_string()),
        );
        record_lp_if_changed(
            &conn,
            &sample_profile("GOLD", "IV", 42),
            Some(true),
            Some("M5".to_string()),
        );

        let hist = storage::list_lp_history(&conn, 10).expect("list lp");
        assert_eq!(hist.len(), 4);
        assert_eq!(hist[0].win, Some(true));
        assert_eq!(hist[1].win, Some(false));
        assert_eq!(hist[2].win, Some(false));
        assert_eq!(hist[2].match_id.as_deref(), Some("M3"));
        assert_eq!(hist[3].match_id.as_deref(), Some("M4"));

        let conn2 = Connection::open_in_memory().expect("in-memory sqlite 2");
        storage::run_migrations(&conn2).expect("migrations 2");
        record_lp_if_changed(&conn2, &sample_profile("GOLD", "IV", 50), None, None);
        let base_hist = storage::list_lp_history(&conn2, 5).expect("base hist");
        assert_eq!(base_hist.len(), 1);
        assert_eq!(base_hist[0].win, None);
    }

    #[test]
    fn live_match_detection_ignores_replay_and_spectator_sessions() {
        let live_payload = serde_json::json!({
            "activePlayer": { "riotId": "JungleMain#EUW", "summonerName": "JungleMain" },
            "gameData": { "gameTime": 142.0 }
        });
        assert!(is_playable_live_match(&live_payload, true, "InProgress"));
        assert!(is_playable_live_match(&live_payload, false, "None"));
        assert!(!is_playable_live_match(&live_payload, true, "None"));
        assert!(!is_playable_live_match(&live_payload, true, "Lobby"));

        let replay_payload = serde_json::json!({
            "activePlayer": { "error": "Spectator mode doesn't currently support this feature" },
            "gameData": { "gameTime": 420.0 }
        });
        assert!(!is_playable_live_match(&replay_payload, false, "None"));
        assert!(!is_playable_live_match(&replay_payload, true, "InProgress"));
    }

    #[test]
    fn adaptive_poller_cadence_accelerates_champ_select_and_skips_dead_2999_probes() {
        assert_eq!(poll_interval_ms("champ_select", "None"), 500);
        assert_eq!(poll_interval_ms("idle", "ChampSelect"), 500);
        assert_eq!(poll_interval_ms("in_game", "InProgress"), 1800);
        assert_eq!(poll_interval_ms("idle", "Lobby"), 1800);

        assert!(!should_poll_live_client(true, "ChampSelect", false));
        assert!(!should_poll_live_client(true, "Lobby", false));
        assert!(should_poll_live_client(true, "InProgress", false));
        assert!(should_poll_live_client(true, "GameStart", false));
        assert!(should_poll_live_client(true, "Unknown", false));
        assert!(should_poll_live_client(true, "ChampSelect", true));
        assert!(should_poll_live_client(false, "None", false));
    }
}
