use super::keyring::{
    has_ai_api_key, has_ai_api_key_for_provider, has_riot_api_key, has_riot_proxy_token,
};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Default)]
pub struct CachedKeyringFlags {
    pub has_api_key: AtomicBool,
    pub has_proxy_token: AtomicBool,
    pub has_gemini_key: AtomicBool,
    pub has_openai_key: AtomicBool,
    pub has_anthropic_key: AtomicBool,
    pub has_legacy_ai_key: AtomicBool,
}

impl CachedKeyringFlags {
    pub fn refresh_from_keyring(&self) {
        self.has_api_key
            .store(has_riot_api_key(), Ordering::Relaxed);
        self.has_proxy_token
            .store(has_riot_proxy_token(), Ordering::Relaxed);
        self.has_gemini_key
            .store(has_ai_api_key_for_provider("gemini"), Ordering::Relaxed);
        self.has_openai_key
            .store(has_ai_api_key_for_provider("openai"), Ordering::Relaxed);
        self.has_anthropic_key
            .store(has_ai_api_key_for_provider("anthropic"), Ordering::Relaxed);
        self.has_legacy_ai_key
            .store(has_ai_api_key(), Ordering::Relaxed);
    }

    pub fn snapshot(&self, ai_provider: &str) -> KeyringStatusSnapshot {
        let has_gemini = self.has_gemini_key.load(Ordering::Relaxed);
        let has_openai = self.has_openai_key.load(Ordering::Relaxed);
        let has_anthropic = self.has_anthropic_key.load(Ordering::Relaxed);
        let has_legacy = self.has_legacy_ai_key.load(Ordering::Relaxed);
        KeyringStatusSnapshot {
            has_api_key: self.has_api_key.load(Ordering::Relaxed),
            has_proxy_token: self.has_proxy_token.load(Ordering::Relaxed),
            has_gemini_key: has_gemini,
            has_openai_key: has_openai,
            has_anthropic_key: has_anthropic,
            has_ai_key: match ai_provider {
                "gemini" => has_gemini,
                "openai" => has_openai,
                "anthropic" => has_anthropic,
                _ => has_legacy,
            },
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct KeyringStatusSnapshot {
    pub has_api_key: bool,
    pub has_proxy_token: bool,
    pub has_gemini_key: bool,
    pub has_openai_key: bool,
    pub has_anthropic_key: bool,
    pub has_ai_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AiCoachConfig {
    pub provider: String, // "off" | "gemini" | "openai" | "anthropic" | "ollama"
    pub model: String,
    pub endpoint: String,
    pub has_api_key: bool,
    pub has_gemini_key: bool,
    pub has_openai_key: bool,
    #[serde(default)]
    pub has_anthropic_key: bool,
}

impl Default for AiCoachConfig {
    fn default() -> Self {
        Self {
            provider: "off".to_string(),
            model: "gemini-3.8-flash".to_string(),
            endpoint: "http://127.0.0.1:11434".to_string(),
            has_api_key: false,
            has_gemini_key: false,
            has_openai_key: false,
            has_anthropic_key: false,
        }
    }
}

pub fn detect_lol_install_path() -> String {
    #[cfg(target_os = "windows")]
    if let Some(program_data) = std::env::var_os("PROGRAMDATA") {
        let installs_json = PathBuf::from(program_data)
            .join("Riot Games")
            .join("RiotClientInstalls.json");
        if let Ok(raw) = std::fs::read_to_string(installs_json) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let mut client_paths: Vec<PathBuf> = Vec::new();
                if let Some(obj) = val.get("associated_client").and_then(|v| v.as_object()) {
                    for k in obj.keys() {
                        client_paths.push(PathBuf::from(k));
                    }
                }
                for p in client_paths {
                    let parent = p.parent().unwrap_or(&p);
                    for dir in [p.clone(), parent.join("League of Legends")] {
                        if dir.join("LeagueClient.exe").exists()
                            || dir.join("Game").join("League of Legends.exe").exists()
                        {
                            return dir.to_string_lossy().to_string();
                        }
                    }
                }
            }
        }
    }

    let candidates = [
        r"C:\Riot Games\League of Legends",
        r"D:\Riot Games\League of Legends",
        r"E:\Riot Games\League of Legends",
        r"F:\Riot Games\League of Legends",
        r"C:\Program Files\Riot Games\League of Legends",
        r"D:\Program Files\Riot Games\League of Legends",
    ];
    for path_str in candidates {
        let root = PathBuf::from(path_str);
        if root.join("LeagueClient.exe").exists()
            || root.join("Game").join("League of Legends.exe").exists()
        {
            return path_str.to_string();
        }
    }
    String::new()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RecordingSettings {
    pub enabled: bool,
    pub preset: String, // "720p30" | "1080p60" | "clips_only"
    pub max_storage_gb: u16,
    pub keep_last_n_games: u16,
    pub auto_record_ranked: bool,
    pub replay_api_enabled: bool,
}

impl Default for RecordingSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            preset: "720p30".to_string(),
            max_storage_gb: 5,
            keep_last_n_games: 10,
            auto_record_ranked: true,
            replay_api_enabled: false,
        }
    }
}

pub(crate) fn default_true() -> bool {
    true
}

pub(crate) fn default_jungle_role() -> String {
    "jungle".to_string()
}

pub(crate) fn default_bottom_role() -> String {
    "bottom".to_string()
}

pub fn normalize_coached_role(raw: &str, fallback: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "jungle" => "jungle".to_string(),
        "bottom" | "bot" | "adc" => "bottom".to_string(),
        _ => fallback.to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct HudWidgetLayout {
    pub enabled: bool,
    pub x_pct: f64,
    pub y_pct: f64,
}

impl Default for HudWidgetLayout {
    fn default() -> Self {
        Self {
            enabled: true,
            x_pct: 70.0,
            y_pct: 80.0,
        }
    }
}

fn default_theme() -> String {
    "dark".to_string()
}

fn default_colorblind_mode() -> String {
    "none".to_string()
}

fn default_text_scale_pct() -> u16 {
    100
}

fn default_hud_focus_fade_streak() -> u8 {
    3
}

pub fn normalize_theme(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "high-contrast" => "high-contrast".to_string(),
        "light" => "light".to_string(),
        "system" => "system".to_string(),
        _ => "dark".to_string(),
    }
}

pub fn normalize_colorblind_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "protanopia" => "protanopia".to_string(),
        "deuteranopia" => "deuteranopia".to_string(),
        "tritanopia" => "tritanopia".to_string(),
        _ => "none".to_string(),
    }
}

pub fn normalize_hud_layout_preset(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "left_stack" => "left_stack".to_string(),
        "minimal" => "minimal".to_string(),
        "focus" => "focus".to_string(),
        "glance" => "glance".to_string(),
        _ => "minimap_cluster".to_string(),
    }
}

fn default_hud_layout_preset() -> String {
    "minimap_cluster".to_string()
}

fn default_bookmark_hotkey() -> String {
    "Alt+K".to_string()
}

fn default_audio_callouts_mode() -> String {
    "chime".to_string()
}

fn default_stop_loss_streak() -> u8 {
    2
}

fn default_max_session_minutes() -> u16 {
    120
}

pub fn normalize_audio_callouts_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "speech" => "speech".to_string(),
        _ => "chime".to_string(),
    }
}

pub fn default_hud_widgets() -> HashMap<String, HudWidgetLayout> {
    let mut map = HashMap::new();
    map.insert(
        "objectives".to_string(),
        HudWidgetLayout {
            enabled: true,
            x_pct: 69.0,
            y_pct: 79.0,
        },
    );
    map.insert(
        "build".to_string(),
        HudWidgetLayout {
            enabled: true,
            x_pct: 69.0,
            y_pct: 89.0,
        },
    );
    map.insert(
        "cs".to_string(),
        HudWidgetLayout {
            enabled: true,
            x_pct: 69.0,
            y_pct: 71.5,
        },
    );
    map.insert(
        "skillOrder".to_string(),
        HudWidgetLayout {
            enabled: true,
            x_pct: 42.5,
            y_pct: 75.5,
        },
    );
    map.insert(
        "gamePlan".to_string(),
        HudWidgetLayout {
            enabled: true,
            x_pct: 1.5,
            y_pct: 14.0,
        },
    );
    map.insert(
        "cue".to_string(),
        HudWidgetLayout {
            enabled: true,
            x_pct: 35.0,
            y_pct: 4.5,
        },
    );
    map
}

pub fn sanitize_hud_widgets(
    raw: HashMap<String, HudWidgetLayout>,
) -> HashMap<String, HudWidgetLayout> {
    let mut merged = default_hud_widgets();
    for (key, layout) in raw {
        if merged.contains_key(&key) {
            let safe_x = if layout.x_pct.is_finite() {
                layout.x_pct.clamp(0.0, 92.0)
            } else {
                merged[&key].x_pct
            };
            let safe_y = if layout.y_pct.is_finite() {
                layout.y_pct.clamp(0.0, 92.0)
            } else {
                merged[&key].y_pct
            };
            merged.insert(
                key,
                HudWidgetLayout {
                    enabled: layout.enabled,
                    x_pct: (safe_x * 100.0).round() / 100.0,
                    y_pct: (safe_y * 100.0).round() / 100.0,
                },
            );
        }
    }
    merged
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UserSettings {
    pub riot_id: String,
    pub region: String,
    pub lol_install_path: String,
    pub overlay_hotkey: String,
    pub hud_corner: String,
    pub hud_opacity: u8,
    pub hud_scale: u16,
    pub hud_monitor: String,
    pub minimap_side: String,
    pub hud_x: Option<i32>,
    pub hud_y: Option<i32>,
    #[serde(default = "default_true")]
    pub hud_locked: bool,
    #[serde(default = "default_hud_widgets")]
    pub hud_widgets: HashMap<String, HudWidgetLayout>,
    #[serde(default = "default_hud_layout_preset")]
    pub hud_layout_preset: String,
    #[serde(default = "default_true")]
    pub auto_show_hud_in_game: bool,
    #[serde(default = "default_true")]
    pub show_adaptive_builds: bool,
    #[serde(default)]
    pub riot_strict_hud_mode: bool,
    #[serde(default = "default_true")]
    pub auto_switch_tabs: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_colorblind_mode")]
    pub colorblind_mode: String,
    #[serde(default = "default_text_scale_pct")]
    pub text_scale_pct: u16,
    #[serde(default)]
    pub hud_captions_enabled: bool,
    #[serde(default = "default_hud_focus_fade_streak")]
    pub hud_focus_fade_streak: u8,
    #[serde(default)]
    pub ai_disclosure_accepted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_safe_zones: Option<Value>,
    #[serde(default = "default_jungle_role")]
    pub primary_role: String,
    #[serde(default = "default_bottom_role")]
    pub secondary_role: String,
    #[serde(default = "default_true")]
    pub auto_detect_role: bool,
    pub window_width: Option<f64>,
    pub window_height: Option<f64>,
    pub window_x: Option<i32>,
    pub window_y: Option<i32>,
    pub target_division: String,
    pub has_api_key: bool,
    pub update_mode: String,
    pub riot_api_proxy_url: String,
    #[serde(default)]
    pub has_proxy_token: bool,
    #[serde(default = "default_bookmark_hotkey")]
    pub bookmark_hotkey: String,
    #[serde(default)]
    pub audio_callouts_enabled: bool,
    #[serde(default = "default_audio_callouts_mode")]
    pub audio_callouts_mode: String,
    #[serde(default = "default_stop_loss_streak")]
    pub stop_loss_streak: u8,
    #[serde(default = "default_max_session_minutes")]
    pub max_session_minutes: u16,
    pub ai_coach: AiCoachConfig,
    pub recording: RecordingSettings,
}

impl Default for UserSettings {
    fn default() -> Self {
        Self {
            riot_id: String::new(),
            region: "EUW1".to_string(),
            lol_install_path: detect_lol_install_path(),
            overlay_hotkey: "Alt+J".to_string(),
            hud_corner: "beside-minimap".to_string(),
            hud_opacity: 80,
            hud_scale: 100,
            hud_monitor: "primary".to_string(),
            minimap_side: "right".to_string(),
            hud_x: None,
            hud_y: None,
            hud_locked: true,
            hud_widgets: default_hud_widgets(),
            hud_layout_preset: default_hud_layout_preset(),
            auto_show_hud_in_game: true,
            show_adaptive_builds: true,
            riot_strict_hud_mode: false,
            auto_switch_tabs: true,
            theme: default_theme(),
            colorblind_mode: default_colorblind_mode(),
            text_scale_pct: default_text_scale_pct(),
            hud_captions_enabled: false,
            hud_focus_fade_streak: default_hud_focus_fade_streak(),
            ai_disclosure_accepted: false,
            custom_safe_zones: None,
            primary_role: "jungle".to_string(),
            secondary_role: "bottom".to_string(),
            auto_detect_role: true,
            window_width: None,
            window_height: None,
            window_x: None,
            window_y: None,
            target_division: "PLATINUM IV".to_string(),
            has_api_key: false,
            update_mode: "manual".to_string(),
            riot_api_proxy_url: String::new(),
            has_proxy_token: false,
            bookmark_hotkey: default_bookmark_hotkey(),
            audio_callouts_enabled: false,
            audio_callouts_mode: default_audio_callouts_mode(),
            stop_loss_streak: default_stop_loss_streak(),
            max_session_minutes: default_max_session_minutes(),
            ai_coach: AiCoachConfig::default(),
            recording: RecordingSettings::default(),
        }
    }
}

pub fn normalize_recording_preset(raw: &str) -> String {
    match raw {
        "1080p60" => "1080p60".to_string(),
        "clips_only" => "clips_only".to_string(),
        _ => "720p30".to_string(),
    }
}

pub fn load_settings_with_options(
    conn: &Connection,
    allow_corrupt_backup: bool,
    cached_keyring: Option<&CachedKeyringFlags>,
) -> AppResult<UserSettings> {
    let mut stmt = conn
        .prepare("SELECT value FROM settings WHERE key = 'user_settings'")
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut rows = stmt
        .query([])
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut settings = if let Some(row) =
        rows.next().map_err(|e| AppError::Storage(e.to_string()))?
    {
        let json: String = row.get(0).map_err(|e| AppError::Storage(e.to_string()))?;
        match serde_json::from_str::<UserSettings>(&json) {
            Ok(parsed) => parsed,
            Err(err) => {
                tracing::warn!(error = %err, "Corrupt user_settings JSON detected");
                if allow_corrupt_backup {
                    let _ = conn.execute(
                        "INSERT INTO settings (key, value) VALUES ('user_settings_corrupt_backup', ?1)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        params![json],
                    );
                }
                UserSettings::default()
            }
        }
    } else {
        UserSettings::default()
    };

    settings.hud_opacity = settings.hud_opacity.clamp(70, 100);
    settings.hud_scale = settings.hud_scale.clamp(90, 200);
    settings.hud_layout_preset = normalize_hud_layout_preset(&settings.hud_layout_preset);
    settings.theme = normalize_theme(&settings.theme);
    settings.colorblind_mode = normalize_colorblind_mode(&settings.colorblind_mode);
    settings.text_scale_pct = settings.text_scale_pct.clamp(90, 130);
    settings.hud_focus_fade_streak = settings.hud_focus_fade_streak.min(10);
    settings.recording.preset = normalize_recording_preset(&settings.recording.preset);
    settings.recording.max_storage_gb = settings.recording.max_storage_gb.clamp(1, 50);
    settings.recording.keep_last_n_games = settings.recording.keep_last_n_games.clamp(1, 100);
    settings.primary_role = normalize_coached_role(&settings.primary_role, "jungle");
    settings.secondary_role = normalize_coached_role(&settings.secondary_role, "bottom");
    settings.audio_callouts_mode = normalize_audio_callouts_mode(&settings.audio_callouts_mode);
    settings.stop_loss_streak = settings.stop_loss_streak.clamp(1, 5);
    settings.max_session_minutes = settings.max_session_minutes.clamp(30, 480);
    if settings.bookmark_hotkey.trim().is_empty() {
        settings.bookmark_hotkey = default_bookmark_hotkey();
    }
    settings.hud_widgets = sanitize_hud_widgets(settings.hud_widgets);
    if settings.lol_install_path.trim().is_empty()
        || !PathBuf::from(&settings.lol_install_path).exists()
    {
        settings.lol_install_path = detect_lol_install_path();
    }
    if let Some(flags) = cached_keyring {
        let snap = flags.snapshot(settings.ai_coach.provider.as_str());
        settings.has_api_key = snap.has_api_key;
        settings.has_proxy_token = snap.has_proxy_token;
        settings.ai_coach.has_gemini_key = snap.has_gemini_key;
        settings.ai_coach.has_openai_key = snap.has_openai_key;
        settings.ai_coach.has_anthropic_key = snap.has_anthropic_key;
        settings.ai_coach.has_api_key = snap.has_ai_key;
    } else {
        settings.has_api_key = has_riot_api_key();
        settings.has_proxy_token = has_riot_proxy_token();
        settings.ai_coach.has_gemini_key = has_ai_api_key_for_provider("gemini");
        settings.ai_coach.has_openai_key = has_ai_api_key_for_provider("openai");
        settings.ai_coach.has_anthropic_key = has_ai_api_key_for_provider("anthropic");
        settings.ai_coach.has_api_key = match settings.ai_coach.provider.as_str() {
            "gemini" => settings.ai_coach.has_gemini_key,
            "openai" => settings.ai_coach.has_openai_key,
            "anthropic" => settings.ai_coach.has_anthropic_key,
            _ => has_ai_api_key(),
        };
    }
    Ok(settings)
}

pub fn load_settings(conn: &Connection) -> AppResult<UserSettings> {
    load_settings_with_options(conn, true, None)
}

pub fn save_settings(conn: &Connection, settings: &UserSettings) -> AppResult<()> {
    let json = serde_json::to_string(settings).map_err(|e| AppError::Storage(e.to_string()))?;
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('user_settings', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![json],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn save_ddragon_catalog(
    conn: &Connection,
    patch_version: &str,
    payload: &Value,
) -> AppResult<()> {
    let serialized =
        serde_json::to_string(payload).map_err(|e| AppError::Storage(e.to_string()))?;
    let updated_at = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO ddragon_cache (key, patch_version, payload, updated_at)
         VALUES ('catalog_en_US', ?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
            patch_version = excluded.patch_version,
            payload = excluded.payload,
            updated_at = excluded.updated_at",
        params![patch_version.trim(), serialized, updated_at],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn load_ddragon_catalog(conn: &Connection) -> AppResult<Option<Value>> {
    let mut stmt = conn
        .prepare("SELECT payload FROM ddragon_cache WHERE key = 'catalog_en_US'")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    if let Some(row) = rows.next().map_err(|e| AppError::Storage(e.to_string()))? {
        let json: String = row.get(0).map_err(|e| AppError::Storage(e.to_string()))?;
        return Ok(serde_json::from_str::<Value>(&json).ok());
    }
    Ok(None)
}

pub fn load_patch_pack_hwm(conn: &Connection) -> AppResult<Option<String>> {
    let mut stmt = conn
        .prepare("SELECT value FROM settings WHERE key = 'patch_pack_hwm_issued_at'")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    if let Some(row) = rows.next().map_err(|e| AppError::Storage(e.to_string()))? {
        let val: String = row.get(0).map_err(|e| AppError::Storage(e.to_string()))?;
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Ok(Some(trimmed.to_string()));
        }
    }
    Ok(None)
}

pub fn save_patch_pack_hwm(conn: &Connection, issued_at: &str) -> AppResult<()> {
    let trimmed = issued_at.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let candidate_dt = chrono::DateTime::parse_from_rfc3339(trimmed).map_err(|_| {
        AppError::SecurityPolicy("Patch pack HWM issuedAt is not valid RFC3339".to_string())
    })?;
    if let Ok(Some(prev)) = load_patch_pack_hwm(conn) {
        if let Ok(prev_dt) = chrono::DateTime::parse_from_rfc3339(prev.trim()) {
            if prev_dt.with_timezone(&chrono::Utc) >= candidate_dt.with_timezone(&chrono::Utc) {
                return Ok(());
            }
        }
    }
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('patch_pack_hwm_issued_at', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![trimmed],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn delete_all_local_data(conn: &mut Connection) -> AppResult<()> {
    conn.pragma_update(None, "secure_delete", "ON")
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| AppError::Storage(e.to_string()))?;

    const TABLES: &[&str] = &[
        "settings",
        "ddragon_cache",
        "match_summaries",
        "match_details_cache",
        "climb_goals",
        "climb_goals_v2",
        "meta_snapshots",
        "lp_history",
        "matches_fact",
        "match_metrics",
        "match_events",
        "mistake_hits",
        "baselines",
        "recordings",
        "recording_sync_points",
        "recording_clips",
        "high_elo_match_samples",
        "ai_feedback",
        "focus_checkins",
        "matchup_notes",
        "lesson_cards",
        "readiness_checkins",
        "puzzle_attempts",
        "if_then_plans",
    ];

    for table in TABLES {
        tx.execute(&format!("DELETE FROM {table}"), [])
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    tx.commit().map_err(|e| AppError::Storage(e.to_string()))?;

    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
    Ok(())
}
