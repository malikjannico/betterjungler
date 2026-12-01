mod ai_coach;
mod commands;
mod error;
mod high_elo_sampler;
mod lcu;
mod live_client;
mod overlay;
mod patch_pack;
mod poller_state;
mod rate_limiter;
mod recorder;
mod replay_api;
mod riot_api;
mod storage;
mod updater;

use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Mutex, RwLock};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::EnvFilter;

use crate::commands::hud::apply_hud_lock_state;
use crate::commands::recording::{
    stop_and_finalize_active_recording, stop_and_finalize_active_recording_async,
};
use crate::commands::*;
use crate::lcu::{ChampSelectMetaCache, SanitizedChampSelectSession};
use crate::live_client::LiveClientPollResult;
use crate::overlay::OverlayController;
use crate::poller_state::{
    poll_interval_ms, should_poll_live_client, PollerRecordingAction, PollerStateMachine,
};
use crate::rate_limiter::RiotRateLimiter;
use crate::recorder::HardwareEncoderStatus;
use crate::riot_api::SummonerProfileSummary;
use crate::storage::{CachedKeyringFlags, RecordingRecord, RecordingSettings, UserSettings};

const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024;

pub(crate) enum RecorderTaskCommand {
    SyncOrStart {
        game_time: f64,
        preset: String,
        install_path: String,
        skip_for_non_ranked: bool,
    },
    Stop,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRuntimeState {
    pub seq: u64,
    pub phase: String,
    pub gameflow_phase: String,
    pub can_install_update: bool,
    pub lcu_connected: bool,
    pub live_client_connected: bool,
    pub champ_select: Option<SanitizedChampSelectSession>,
    pub live_game: Option<Arc<Value>>,
    pub summoner_profile: Option<SummonerProfileSummary>,
    pub patch_version: String,
    pub recording_status: String,
    pub recording_elapsed_sec: f64,
}

impl Default for AppRuntimeState {
    fn default() -> Self {
        Self {
            seq: 0,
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
    pub(crate) db_read: Mutex<Connection>,
    pub(crate) runtime: Mutex<AppRuntimeState>,
    pub(crate) runtime_seq: AtomicU64,
    pub(crate) bounds_persist_seq: AtomicU64,
    pub(crate) sync_in_flight: Mutex<HashSet<String>>,
    pub(crate) recorder_tx: tokio::sync::mpsc::Sender<RecorderTaskCommand>,
    pub(crate) overlay: OverlayController,
    pub(crate) loopback_client: reqwest::Client,
    pub(crate) riot_web_client: reqwest::Client,
    pub(crate) ai_client: reqwest::Client,
    pub(crate) riot_limiter: Arc<RiotRateLimiter>,
    pub(crate) recordings_dir: PathBuf,
    pub(crate) legacy_recordings_dir: PathBuf,
    pub(crate) recorder: Arc<recorder::RecorderManager>,
    pub(crate) recording_settings: Arc<RwLock<RecordingSettings>>,
    pub(crate) settings_cache: Arc<RwLock<UserSettings>>,
    pub(crate) keyring_flags: CachedKeyringFlags,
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
        self.settings_cache.read().clone()
    }

    pub(crate) fn update_settings_cache(&self, settings: &UserSettings) {
        *self.settings_cache.write() = settings.clone();
        *self.recording_settings.write() = settings.recording.clone();
    }

    /// Atomically loads, mutates, saves, and cache-syncs settings under the write DB lock.
    pub(crate) fn update_settings<F>(&self, mutate: F) -> crate::error::AppResult<UserSettings>
    where
        F: FnOnce(&mut UserSettings) -> crate::error::AppResult<()>,
    {
        let conn = self.db.lock();
        let mut current =
            storage::load_settings_with_options(&conn, true, Some(&self.keyring_flags))?;
        mutate(&mut current)?;
        storage::save_settings(&conn, &current)?;
        self.update_settings_cache(&current);
        Ok(current)
    }
}

pub fn persist_main_window_bounds_sync(app: &AppHandle, shared: &SharedState) {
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
            let px = pos.x;
            let py = pos.y;
            let _ = shared.update_settings(|s| {
                s.window_width = Some(w);
                s.window_height = Some(h);
                s.window_x = Some(px);
                s.window_y = Some(py);
                Ok(())
            });
        }
    }
}

pub fn persist_main_window_bounds(app: &AppHandle, shared: &Arc<SharedState>) {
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
            let seq = shared.bounds_persist_seq.fetch_add(1, Ordering::SeqCst) + 1;
            let shared_bg = Arc::clone(shared);
            let px = pos.x;
            let py = pos.y;
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(450)).await;
                if shared_bg.bounds_persist_seq.load(Ordering::SeqCst) != seq {
                    return;
                }
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = shared_bg.update_settings(|s| {
                        s.window_width = Some(w);
                        s.window_height = Some(h);
                        s.window_x = Some(px);
                        s.window_y = Some(py);
                        Ok(())
                    });
                })
                .await;
            });
        }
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
    if let Some(ref prof) = state.summoner_profile {
        prof.puuid.hash(&mut hasher);
        prof.league_points.hash(&mut hasher);
    }
    if let Some(ref cs) = state.champ_select {
        cs.queue_id.hash(&mut hasher);
        cs.local_player_cell_id.hash(&mut hasher);
        cs.ally_bans.hash(&mut hasher);
        cs.enemy_bans.hash(&mut hasher);
        if let Some(ref t) = cs.timer {
            t.phase.hash(&mut hasher);
            (t.adjusted_time_left_in_phase_ms / 1000).hash(&mut hasher);
        }
        for slot in cs.my_team.iter().chain(cs.their_team.iter()) {
            slot.cell_id.hash(&mut hasher);
            slot.champion_id.hash(&mut hasher);
            slot.assigned_position.hash(&mut hasher);
            slot.spell1_id.hash(&mut hasher);
            slot.spell2_id.hash(&mut hasher);
            slot.completed.hash(&mut hasher);
        }
    }
    if let Some(ref lg) = state.live_game {
        lg.pointer("/activePlayer/currentGold")
            .and_then(|v| v.as_f64())
            .map(|g| (g / 50.0).round() as i64)
            .unwrap_or(0)
            .hash(&mut hasher);
        lg.pointer("/activePlayer/level")
            .and_then(|v| v.as_i64())
            .unwrap_or(1)
            .hash(&mut hasher);
        lg.pointer("/events/Events")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0)
            .hash(&mut hasher);
        if let Some(players) = lg.pointer("/allPlayers").and_then(|v| v.as_array()) {
            players.len().hash(&mut hasher);
            for p in players {
                p["championName"].as_str().unwrap_or("").hash(&mut hasher);
                p["level"].as_i64().unwrap_or(1).hash(&mut hasher);
                p["scores"]["creepScore"]
                    .as_i64()
                    .unwrap_or(0)
                    .hash(&mut hasher);
                p["scores"]["kills"].as_i64().unwrap_or(0).hash(&mut hasher);
                p["scores"]["deaths"]
                    .as_i64()
                    .unwrap_or(0)
                    .hash(&mut hasher);
                p["scores"]["assists"]
                    .as_i64()
                    .unwrap_or(0)
                    .hash(&mut hasher);
                if let Some(items) = p["items"].as_array() {
                    for it in items {
                        it["itemID"].as_i64().unwrap_or(0).hash(&mut hasher);
                        it["slot"].as_i64().unwrap_or(0).hash(&mut hasher);
                    }
                }
            }
        }
    }
    hasher.finish()
}

fn spawn_recorder_worker(
    shared: Arc<SharedState>,
    mut rx: tokio::sync::mpsc::Receiver<RecorderTaskCommand>,
) {
    tauri::async_runtime::spawn(async move {
        let mut last_sync_point_at: Option<(String, Instant)> = None;
        let mut attempted_for_match = false;
        let mut resize_rollovers: u8 = 0;

        while let Some(cmd) = rx.recv().await {
            match cmd {
                RecorderTaskCommand::SyncOrStart {
                    game_time,
                    preset,
                    install_path,
                    skip_for_non_ranked,
                } => {
                    if let Some((rec_id, elapsed_sec)) = shared.recorder.current_elapsed_sec() {
                        let sync_due = last_sync_point_at.as_ref().is_none_or(|(id, at)| {
                            id != &rec_id || at.elapsed() >= Duration::from_secs(15)
                        });
                        if sync_due {
                            last_sync_point_at = Some((rec_id.clone(), Instant::now()));
                            let shared_sync = Arc::clone(&shared);
                            let _ = tokio::task::spawn_blocking(move || {
                                let conn = shared_sync.db.lock();
                                let now_str = chrono::Utc::now().to_rfc3339();
                                let _ = storage::insert_recording_sync_point(
                                    &conn,
                                    &rec_id,
                                    game_time,
                                    elapsed_sec,
                                    &now_str,
                                );
                            })
                            .await;
                        }
                    } else {
                        let resized = shared.recorder.was_resized();
                        if shared.recorder.has_pending_session() {
                            stop_and_finalize_active_recording_async(&shared).await;
                        }
                        if skip_for_non_ranked {
                            attempted_for_match = true;
                        } else if !attempted_for_match || (resized && resize_rollovers < 3) {
                            if resized {
                                resize_rollovers = resize_rollovers.saturating_add(1);
                                tracing::info!(
                                    rollover = resize_rollovers,
                                    "Rolling over WGC recording segment after window resize"
                                );
                            }
                            attempted_for_match = true;
                            let shared_rec = Arc::clone(&shared);
                            let start_res = tokio::task::spawn_blocking(move || {
                                let cached_hw = shared_rec.hardware_probe_cache.lock().clone();
                                let started = shared_rec.recorder.start_recording_with_cache(
                                    &shared_rec.recordings_dir,
                                    &preset,
                                    &install_path,
                                    cached_hw.as_ref(),
                                )?;
                                {
                                    let conn = shared_rec.db.lock();
                                    let row = RecordingRecord {
                                        id: started.recording_id.clone(),
                                        match_id: None,
                                        file_path: started.file_path.clone(),
                                        started_at: started.started_at.clone(),
                                        ended_at: None,
                                        duration_sec: 0.0,
                                        size_bytes: 0,
                                        width: started.width,
                                        height: started.height,
                                        fps: started.fps,
                                        preset: started.preset.clone(),
                                        encoder_name: started.encoder_name.clone(),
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
                                Ok::<_, crate::error::AppError>(started.recording_id)
                            })
                            .await;
                            match start_res {
                                Ok(Ok(rec_id)) => {
                                    last_sync_point_at = Some((rec_id, Instant::now()));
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
                RecorderTaskCommand::Stop => {
                    last_sync_point_at = None;
                    attempted_for_match = false;
                    resize_rollovers = 0;
                    if shared.recorder.has_pending_session() {
                        stop_and_finalize_active_recording_async(&shared).await;
                    }
                }
            }
        }
    });
}

fn spawn_local_poller(app: AppHandle, shared: Arc<SharedState>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let app_inner = app.clone();
            let shared_inner = Arc::clone(&shared);
            let handle = tauri::async_runtime::spawn(async move {
                run_local_poller_loop(app_inner, shared_inner).await;
            });
            match handle.await {
                Ok(()) => break,
                Err(err) => {
                    tracing::error!(error = %err, "Local poller task crashed; restarting in 2s");
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }
    });
}

async fn run_local_poller_loop(app: AppHandle, shared: Arc<SharedState>) {
    let mut sm = PollerStateMachine::default();
    let mut boot_tracker = live_client::LiveBootTracker::default();
    let mut cs_meta_cache = ChampSelectMetaCache::default();
    let mut last_phase = "idle".to_string();
    let mut last_fingerprint: Option<u64> = None;
    let mut last_emit_at = Instant::now();
    let mut recorder_session_dirty = false;

    loop {
        let cached_settings = shared.get_cached_settings();
        let install_path = cached_settings.lol_install_path.clone();
        let rec_settings = cached_settings.recording.clone();

        let install_for_lockfile = install_path.clone();
        let lcu_creds =
            tokio::task::spawn_blocking(move || lcu::discover_lockfile(&install_for_lockfile))
                .await
                .ok()
                .flatten();
        let lcu_connected = lcu_creds.is_some();

        let (champ_select, gameflow_phase) = if let Some(ref creds) = lcu_creds {
            let gf = lcu::fetch_gameflow_phase(&shared.loopback_client, creds)
                .await
                .unwrap_or_else(|_| "Unknown".to_string());
            let cs = if matches!(gf.as_str(), "ChampSelect" | "Unknown") {
                lcu::fetch_champ_select_session_with_cache(
                    &shared.loopback_client,
                    creds,
                    &mut cs_meta_cache,
                )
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

        let was_in_game_pre = shared.runtime.lock().phase == "in_game";
        let live_result =
            if should_poll_live_client(lcu_connected, &gameflow_phase, was_in_game_pre) {
                live_client::poll_live_client(&shared.loopback_client).await
            } else {
                LiveClientPollResult::NotInGame
            };

        let has_session = shared.recorder.has_active_session();
        let (mut updated_snapshot, rec_action) = {
            let mut rt = shared.runtime.lock();
            rt.lcu_connected = lcu_connected;
            rt.gameflow_phase = gameflow_phase.clone();

            let count_as_miss = matches!(live_result, LiveClientPollResult::NotInGame)
                || (rt.phase == "in_game" && matches!(live_result, LiveClientPollResult::Loading));
            let next_misses = if count_as_miss {
                shared
                    .live_miss_streak
                    .try_update(Ordering::SeqCst, Ordering::SeqCst, |prev| {
                        Some(prev.saturating_add(1))
                    })
                    .unwrap_or(255)
                    .saturating_add(1)
            } else {
                0
            };

            let tr = sm.evaluate_transition(
                &rt.phase,
                lcu_connected,
                &gameflow_phase,
                champ_select.as_ref(),
                &live_result,
                next_misses,
                rec_settings.enabled,
                has_session,
            );

            if tr.miss_streak_reset {
                shared.live_miss_streak.store(0, Ordering::SeqCst);
            }
            rt.phase = tr.phase;
            rt.live_client_connected = tr.live_client_connected;
            if let LiveClientPollResult::Active(mut payload) = live_result {
                boot_tracker.observe_and_annotate(&mut payload);
                rt.live_game = Some(Arc::new(payload));
            } else {
                if matches!(live_result, LiveClientPollResult::Loading)
                    || (tr.clear_live_game
                        && !matches!(tr.recording_action, PollerRecordingAction::SyncOrStart(_)))
                {
                    boot_tracker.reset();
                }
                if tr.clear_live_game {
                    rt.live_game = None;
                }
                if let Some(cs) = champ_select {
                    rt.champ_select = Some(cs);
                } else if tr.clear_champ_select {
                    rt.champ_select = None;
                }
            }

            let misses = shared.live_miss_streak.load(Ordering::SeqCst);
            rt.can_install_update = updater::is_safe_to_install_update(
                &rt.phase,
                &rt.gameflow_phase,
                rt.live_client_connected,
                misses,
            );
            (rt.clone(), tr.recording_action)
        };

        match rec_action {
            PollerRecordingAction::SyncOrStart(game_time) => {
                if !sm.rec_attempted_for_match
                    && rec_settings.auto_record_ranked
                    && sm.last_queue_is_ranked.is_none()
                {
                    if let Some(ref creds) = lcu_creds {
                        if let Some(queue_id) =
                            lcu::fetch_gameflow_queue_id(&shared.loopback_client, creds).await
                        {
                            sm.last_queue_is_ranked = Some(queue_id == 420 || queue_id == 440);
                        }
                    }
                }
                sm.rec_attempted_for_match = true;
                let skip_for_non_ranked =
                    rec_settings.auto_record_ranked && sm.last_queue_is_ranked != Some(true);
                recorder_session_dirty = true;
                let _ = shared
                    .recorder_tx
                    .try_send(RecorderTaskCommand::SyncOrStart {
                        game_time,
                        preset: rec_settings.preset.clone(),
                        install_path: install_path.clone(),
                        skip_for_non_ranked,
                    });
            }
            PollerRecordingAction::Stop => {
                if recorder_session_dirty || shared.recorder.has_pending_session() {
                    recorder_session_dirty = false;
                    let _ = shared.recorder_tx.try_send(RecorderTaskCommand::Stop);
                }
            }
            PollerRecordingAction::None => {}
        }

        if let Some((_id, elapsed)) = shared.recorder.current_elapsed_sec() {
            updated_snapshot.recording_status = "recording".to_string();
            updated_snapshot.recording_elapsed_sec = elapsed;
        } else {
            updated_snapshot.recording_status = "idle".to_string();
            updated_snapshot.recording_elapsed_sec = 0.0;
        }
        {
            let mut rt = shared.runtime.lock();
            rt.recording_status = updated_snapshot.recording_status.clone();
            rt.recording_elapsed_sec = updated_snapshot.recording_elapsed_sec;
        }

        // Phase-driven HUD auto-show / auto-lock / auto-hide & 90s safety auto-lock
        if updated_snapshot.phase == "in_game" && last_phase != "in_game" {
            if cached_settings.auto_show_hud_in_game {
                let app_lock = app.clone();
                let shared_lock = Arc::clone(&shared);
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = apply_hud_lock_state(&app_lock, &shared_lock, true);
                })
                .await;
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
            let app_lock = app.clone();
            let shared_lock = Arc::clone(&shared);
            let _ = tokio::task::spawn_blocking(move || {
                let _ = apply_hud_lock_state(&app_lock, &shared_lock, true);
            })
            .await;
        }

        let fingerprint = compute_runtime_fingerprint(&updated_snapshot);
        let phase_changed = updated_snapshot.phase != last_phase;
        let heartbeat_due = last_emit_at.elapsed() >= Duration::from_secs(30);
        if phase_changed || last_fingerprint != Some(fingerprint) || heartbeat_due {
            let seq = shared.runtime_seq.fetch_add(1, Ordering::SeqCst) + 1;
            updated_snapshot.seq = seq;
            shared.runtime.lock().seq = seq;
            let main_visible = app
                .get_webview_window("main")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(true);
            if main_visible || phase_changed {
                let _ = app.emit_to("main", "game-state-updated", &updated_snapshot);
            }
            if shared.overlay.is_hud_visible()
                || matches!(updated_snapshot.phase.as_str(), "in_game" | "champ_select")
            {
                let _ = app.emit_to("hud", "game-state-updated", &updated_snapshot);
            }
            last_fingerprint = Some(fingerprint);
            last_emit_at = Instant::now();
        }
        last_phase = updated_snapshot.phase.clone();

        let sleep_ms = poll_interval_ms(
            &updated_snapshot.phase,
            &updated_snapshot.gameflow_phase,
            updated_snapshot.lcu_connected,
        );
        tokio::time::sleep(Duration::from_millis(sleep_ms)).await;
    }
}

struct RotatingLogState {
    log_dir: PathBuf,
    base_name: String,
    file: File,
    bytes_written: u64,
}

#[derive(Clone)]
struct RotatingLogWriterFactory {
    inner: Arc<Mutex<RotatingLogState>>,
}

struct RotatingLogWriter {
    inner: Arc<Mutex<RotatingLogState>>,
}

impl Write for RotatingLogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let mut guard = self.inner.lock();
        if guard.bytes_written.saturating_add(buf.len() as u64) >= MAX_LOG_FILE_BYTES {
            let _ = guard.file.flush();
            rotate_log_file_if_needed(&guard.log_dir, &guard.base_name);
            let active = guard.log_dir.join(&guard.base_name);
            if let Ok(new_file) = OpenOptions::new().create(true).append(true).open(&active) {
                guard.file = new_file;
                guard.bytes_written = 0;
            }
        }
        let written = guard.file.write(buf)?;
        guard.bytes_written = guard.bytes_written.saturating_add(written as u64);
        Ok(written)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        let mut guard = self.inner.lock();
        guard.file.flush()
    }
}

impl<'a> MakeWriter<'a> for RotatingLogWriterFactory {
    type Writer = RotatingLogWriter;

    fn make_writer(&'a self) -> Self::Writer {
        RotatingLogWriter {
            inner: Arc::clone(&self.inner),
        }
    }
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
    let base_name = "betterjungler.log";
    rotate_log_file_if_needed(log_dir, base_name);
    let log_file = log_dir.join(base_name);
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("betterjungler_lib=info,betterjungler=info,warn"));
    if let Ok(file) = OpenOptions::new().create(true).append(true).open(&log_file) {
        let initial_len = file.metadata().map(|m| m.len()).unwrap_or(0);
        let factory = RotatingLogWriterFactory {
            inner: Arc::new(Mutex::new(RotatingLogState {
                log_dir: log_dir.to_path_buf(),
                base_name: base_name.to_string(),
                file,
                bytes_written: initial_len,
            })),
        };
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_ansi(false)
            .with_writer(factory)
            .try_init();
    } else {
        let _ = tracing_subscriber::fmt()
            .with_env_filter(filter)
            .with_ansi(false)
            .with_writer(std::io::stderr)
            .try_init();
    }
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        tracing::error!(location = %loc, panic = %payload, "Unhandled Rust panic");
        prev_hook(info);
    }));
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
            let local_app_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| app_dir.clone());
            let log_dir = app_dir.join("logs");
            let recordings_dir = local_app_dir.join("recordings");
            let legacy_recordings_dir = app_dir.join("recordings");
            let pack_dir = app_dir.join("packs");
            let _ = std::fs::create_dir_all(&recordings_dir);
            let _ = std::fs::create_dir_all(&pack_dir);
            init_file_logging(&log_dir);

            let db_path = app_dir.join("betterjungler.db");
            let conn = storage::init_database(&db_path)?;
            let read_conn = storage::init_read_connection(&db_path)?;
            let _ = storage::reconcile_interrupted_recordings(&conn);
            let loopback_client = lcu::build_loopback_client()?;
            let riot_web_client = riot_api::build_riot_web_client()?;
            let ai_client = ai_coach::build_ai_client()?;
            let overlay_ctrl = OverlayController::default();
            let keyring_flags = CachedKeyringFlags::default();
            keyring_flags.refresh_from_keyring();
            let initial_settings =
                storage::load_settings_with_options(&conn, true, Some(&keyring_flags))
                    .unwrap_or_default();
            let initial_pack = patch_pack::load_active_patch_pack_with_hwm(
                &pack_dir,
                storage::load_patch_pack_hwm(&conn)
                    .ok()
                    .flatten()
                    .as_deref(),
            )
            .ok();
            overlay_ctrl.apply_preferences(
                None,
                &initial_settings.hud_corner,
                &initial_settings.overlay_hotkey,
                Some(&initial_settings.bookmark_hotkey),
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
            overlay_ctrl.sync_appearance_preferences(None, &initial_settings);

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
            let initial_bookmark_hotkey = initial_settings.bookmark_hotkey.clone();
            let (recorder_tx, recorder_rx) = tokio::sync::mpsc::channel(8);
            let shared = Arc::new(SharedState {
                db: Mutex::new(conn),
                db_read: Mutex::new(read_conn),
                runtime: Mutex::new(AppRuntimeState::default()),
                runtime_seq: AtomicU64::new(0),
                bounds_persist_seq: AtomicU64::new(0),
                sync_in_flight: Mutex::new(HashSet::new()),
                recorder_tx,
                overlay: overlay_ctrl.clone(),
                loopback_client,
                riot_web_client,
                ai_client,
                riot_limiter: Arc::new(RiotRateLimiter::with_default_pacing()),
                recordings_dir,
                legacy_recordings_dir,
                recorder: Arc::new(recorder::RecorderManager::default()),
                recording_settings: Arc::new(RwLock::new(initial_settings.recording.clone())),
                settings_cache: Arc::new(RwLock::new(initial_settings)),
                keyring_flags,
                active_pack_cache: Arc::new(RwLock::new(initial_pack)),
                hardware_probe_cache: Mutex::new(None),
                clip_seq: AtomicU64::new(1),
                live_miss_streak: Arc::new(AtomicU8::new(0)),
                pending_update: Mutex::new(None),
                log_dir,
                pack_dir,
            });

            let quit_shared = shared.clone();
            let on_quit: Arc<dyn Fn(&AppHandle) + Send + Sync> = Arc::new(move |handle| {
                if quit_shared.recorder.has_pending_session() {
                    let (tx, rx) = std::sync::mpsc::sync_channel(1);
                    let rec_shared = Arc::clone(&quit_shared);
                    std::thread::spawn(move || {
                        stop_and_finalize_active_recording(&rec_shared);
                        let _ = tx.send(());
                    });
                    if rx.recv_timeout(Duration::from_secs(4)).is_err() {
                        tracing::warn!("Timed out waiting 4s for recording finalization on quit");
                    }
                }
                persist_main_window_bounds_sync(handle, &quit_shared);
                {
                    let conn = quit_shared.db.lock();
                    let _ = conn.execute_batch("PRAGMA optimize;");
                }
                let is_safe = {
                    let rt = quit_shared.runtime.lock();
                    let misses = quit_shared.live_miss_streak.load(Ordering::SeqCst);
                    updater::is_safe_to_install_update(
                        &rt.phase,
                        &rt.gameflow_phase,
                        rt.live_client_connected,
                        misses,
                    )
                };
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

            let bookmark_shared = shared.clone();
            let on_bookmark: Arc<dyn Fn(&AppHandle) + Send + Sync> = Arc::new(move |handle| {
                crate::commands::recording::trigger_live_bookmark(
                    handle,
                    &bookmark_shared,
                    None,
                    None,
                );
            });

            if let Err(err) = overlay::setup_overlay_controls(
                app.handle(),
                overlay_ctrl,
                &initial_hotkey,
                &initial_bookmark_hotkey,
                on_toggle_lock,
                on_bookmark,
                on_quit,
            ) {
                tracing::warn!(
                    error = %err,
                    "Failed to register initial overlay hotkey; continuing with tray controls"
                );
            }

            app.manage(shared.clone());
            spawn_recorder_worker(shared.clone(), recorder_rx);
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
            list_ai_models,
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
            save_ddragon_catalog,
            save_focus_checkin,
            list_focus_checkins,
            list_matchup_notes,
            upsert_matchup_note,
            delete_matchup_note,
            save_live_bookmark,
            save_riot_proxy_token,
            delete_all_local_data,
            log_frontend_error,
            list_lesson_cards,
            upsert_lesson_card,
            review_lesson_card,
            delete_lesson_card,
            save_readiness_checkin,
            list_readiness_checkins,
            save_puzzle_attempt,
            list_puzzle_attempts,
            list_if_then_plans,
            upsert_if_then_plan,
            delete_if_then_plan
        ])
        .run(tauri::generate_context!())
        .expect("error while running BetterJungler");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::riot::record_lp_if_changed;
    use crate::poller_state::is_playable_live_match;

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
        assert_eq!(poll_interval_ms("champ_select", "None", true), 500);
        assert_eq!(poll_interval_ms("idle", "ChampSelect", true), 500);
        assert_eq!(poll_interval_ms("in_game", "InProgress", true), 1800);
        assert_eq!(poll_interval_ms("idle", "Lobby", true), 1800);
        assert_eq!(poll_interval_ms("idle", "None", false), 5000);

        assert!(!should_poll_live_client(true, "ChampSelect", false));
        assert!(!should_poll_live_client(true, "Lobby", false));
        assert!(should_poll_live_client(true, "InProgress", false));
        assert!(should_poll_live_client(true, "GameStart", false));
        assert!(should_poll_live_client(true, "Unknown", false));
        assert!(should_poll_live_client(true, "ChampSelect", true));
        assert!(should_poll_live_client(false, "None", false));
    }
}
