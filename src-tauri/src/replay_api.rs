use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::lcu::{assert_loopback_url, LockfileCredentials};

const REPLAY_PLAYBACK_URL: &str = "https://127.0.0.1:2999/replay/playback";

pub fn validate_lol_install_path(raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::SecurityPolicy(
            "League install path cannot be empty.".to_string(),
        ));
    }
    if trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        return Err(AppError::SecurityPolicy(
            "League install path cannot be a network UNC share.".to_string(),
        ));
    }
    let root = PathBuf::from(trimmed);
    if !root.is_absolute() || !root.is_dir() {
        return Err(AppError::ReplayApi(format!(
            "League install directory does not exist: {}",
            root.display()
        )));
    }
    let canon = std::fs::canonicalize(&root)
        .map_err(|e| AppError::ReplayApi(format!("Invalid League install directory: {e}")))?;
    let canon_str = canon.to_string_lossy();
    if canon_str.starts_with(r"\\?\UNC\")
        || canon_str.starts_with(r"\\?\unc\")
        || canon_str.starts_with("//")
        || !crate::lcu::is_local_fixed_drive_path(&canon)
    {
        return Err(AppError::SecurityPolicy(
            "League install path must point to a local fixed drive (network/removable drives rejected).".to_string(),
        ));
    }
    let has_client = canon.join("LeagueClient.exe").is_file();
    let has_game = canon.join("Game").join("League of Legends.exe").is_file();
    if !has_client && !has_game {
        return Err(AppError::SecurityPolicy(
            "Directory does not look like a League of Legends installation (missing LeagueClient.exe or Game/League of Legends.exe).".to_string(),
        ));
    }
    Ok(canon)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LeagueHudConfig {
    pub global_scale: Option<f64>,
    pub minimap_scale: Option<f64>,
    pub flip_minimap: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameCfgReplayStatus {
    pub cfg_exists: bool,
    pub cfg_path: String,
    pub replay_api_enabled: bool,
    pub window_mode: String,
    pub preview_diff: String,
    #[serde(default)]
    pub hud_config: LeagueHudConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoflReplayInfo {
    pub match_id: String,
    pub file_name: String,
    pub file_path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayPlaybackState {
    pub connected: bool,
    pub time: f64,
    pub length: f64,
    pub paused: bool,
    pub speed: f64,
}

impl Default for ReplayPlaybackState {
    fn default() -> Self {
        Self {
            connected: false,
            time: 0.0,
            length: 0.0,
            paused: false,
            speed: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaySeekResult {
    pub status: String,
    pub message: String,
    pub target_sec: f64,
    pub playback: Option<ReplayPlaybackState>,
    pub rofl: Option<RoflReplayInfo>,
}

pub fn resolve_game_cfg_path(lol_install_path: &str) -> PathBuf {
    PathBuf::from(lol_install_path)
        .join("Config")
        .join("game.cfg")
}

pub fn parse_game_cfg_status(contents: &str) -> (bool, String) {
    let mut in_general = false;
    let mut replay_enabled = false;
    let mut window_mode = "unknown".to_string();

    for raw_line in contents.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_general = line.eq_ignore_ascii_case("[General]");
            continue;
        }
        if !in_general {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("EnableReplayApi") {
                replay_enabled = val == "1" || val.eq_ignore_ascii_case("true");
            } else if key.eq_ignore_ascii_case("WindowMode") {
                window_mode = match val {
                    "0" => "fullscreen".to_string(),
                    "1" => "windowed".to_string(),
                    "2" => "borderless".to_string(),
                    _ => "unknown".to_string(),
                };
            }
        }
    }

    (replay_enabled, window_mode)
}

pub fn rewrite_game_cfg_replay_api(contents: &str, enable: bool) -> String {
    let target_val = if enable { "1" } else { "0" };
    let target_line = format!("EnableReplayApi={target_val}");
    let newline = if contents.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };

    let mut lines: Vec<String> = contents.lines().map(ToString::to_string).collect();
    let mut general_idx: Option<usize> = None;
    let mut general_end: usize = lines.len();
    let mut existing_key_idx: Option<usize> = None;

    for (idx, raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if trimmed.eq_ignore_ascii_case("[General]") {
                general_idx = Some(idx);
            } else if general_idx.is_some() {
                general_end = idx;
                break;
            }
            continue;
        }
        if general_idx.is_some() {
            if let Some((k, _)) = trimmed.split_once('=') {
                if k.trim().eq_ignore_ascii_case("EnableReplayApi") {
                    existing_key_idx = Some(idx);
                    break;
                }
            }
        }
    }

    match (general_idx, existing_key_idx) {
        (_, Some(idx)) => {
            lines[idx] = target_line;
        }
        (Some(_), None) => {
            lines.insert(general_end, target_line);
        }
        (None, None) => {
            let mut prefix = vec!["[General]".to_string(), target_line];
            prefix.append(&mut lines);
            lines = prefix;
        }
    }

    let mut out = lines.join(newline);
    if contents.ends_with('\n') || out.is_empty() {
        out.push_str(newline);
    }
    out
}

pub fn parse_game_cfg_hud_config(contents: &str) -> LeagueHudConfig {
    let mut in_hud = false;
    let mut cfg = LeagueHudConfig::default();

    for raw_line in contents.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_hud = line.eq_ignore_ascii_case("[HUD]");
            continue;
        }
        if !in_hud {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("GlobalScale") {
                if let Ok(parsed) = val.parse::<f64>() {
                    if parsed.is_finite() && (0.1..=3.0).contains(&parsed) {
                        cfg.global_scale = Some(parsed);
                    }
                }
            } else if key.eq_ignore_ascii_case("MinimapScale") {
                if let Ok(parsed) = val.parse::<f64>() {
                    if parsed.is_finite() && (0.1..=3.0).contains(&parsed) {
                        cfg.minimap_scale = Some(parsed);
                    }
                }
            } else if key.eq_ignore_ascii_case("FlipMiniMap") {
                cfg.flip_minimap = Some(val == "1" || val.eq_ignore_ascii_case("true"));
            }
        }
    }

    cfg
}

pub fn parse_persisted_settings_hud_config(contents: &str) -> LeagueHudConfig {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(contents) else {
        return LeagueHudConfig::default();
    };
    let mut cfg = LeagueHudConfig::default();
    let Some(files) = root.get("files").and_then(|v| v.as_array()) else {
        return cfg;
    };
    for file_entry in files {
        let Some(sections) = file_entry.get("sections").and_then(|v| v.as_array()) else {
            continue;
        };
        for section in sections {
            let name = section.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if !name.eq_ignore_ascii_case("HUD") {
                continue;
            }
            let Some(settings) = section.get("settings").and_then(|v| v.as_array()) else {
                continue;
            };
            for item in settings {
                let key = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let raw_val = item.get("value").and_then(|v| v.as_str()).unwrap_or("");
                if key.eq_ignore_ascii_case("GlobalScale") {
                    if let Ok(parsed) = raw_val.parse::<f64>() {
                        if parsed.is_finite() && (0.1..=3.0).contains(&parsed) {
                            cfg.global_scale = Some(parsed);
                        }
                    }
                } else if key.eq_ignore_ascii_case("MinimapScale") {
                    if let Ok(parsed) = raw_val.parse::<f64>() {
                        if parsed.is_finite() && (0.1..=3.0).contains(&parsed) {
                            cfg.minimap_scale = Some(parsed);
                        }
                    }
                } else if key.eq_ignore_ascii_case("FlipMiniMap") {
                    cfg.flip_minimap = Some(raw_val == "1" || raw_val.eq_ignore_ascii_case("true"));
                }
            }
        }
    }
    cfg
}

fn is_safe_local_install_root_for_inspect(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        return None;
    }
    let root = PathBuf::from(trimmed);
    if !root.is_absolute() || !crate::lcu::is_local_fixed_drive_path(&root) {
        return None;
    }
    Some(root)
}

fn is_symlink_or_reparse(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
}

pub fn inspect_game_cfg(lol_install_path: &str) -> GameCfgReplayStatus {
    let Some(safe_root) = is_safe_local_install_root_for_inspect(lol_install_path) else {
        return GameCfgReplayStatus {
            cfg_exists: false,
            cfg_path: String::new(),
            replay_api_enabled: false,
            window_mode: "unknown".to_string(),
            preview_diff: "[General]\nEnableReplayApi=1".to_string(),
            hud_config: LeagueHudConfig::default(),
        };
    };
    let config_dir = safe_root.join("Config");
    let cfg_path = config_dir.join("game.cfg");
    let cfg_str = cfg_path.to_string_lossy().to_string();
    if is_symlink_or_reparse(&config_dir) || is_symlink_or_reparse(&cfg_path) {
        return GameCfgReplayStatus {
            cfg_exists: false,
            cfg_path: cfg_str,
            replay_api_enabled: false,
            window_mode: "unknown".to_string(),
            preview_diff: "[General]\nEnableReplayApi=1".to_string(),
            hud_config: LeagueHudConfig::default(),
        };
    }

    let persisted_path = config_dir.join("PersistedSettings.json");
    let persisted_hud = if !is_symlink_or_reparse(&persisted_path) {
        std::fs::read_to_string(&persisted_path)
            .map(|c| parse_persisted_settings_hud_config(&c))
            .unwrap_or_default()
    } else {
        LeagueHudConfig::default()
    };

    match std::fs::read_to_string(&cfg_path) {
        Ok(contents) => {
            let (replay_api_enabled, window_mode) = parse_game_cfg_status(&contents);
            let cfg_hud = parse_game_cfg_hud_config(&contents);
            let hud_config = LeagueHudConfig {
                global_scale: persisted_hud.global_scale.or(cfg_hud.global_scale),
                minimap_scale: persisted_hud.minimap_scale.or(cfg_hud.minimap_scale),
                flip_minimap: persisted_hud.flip_minimap.or(cfg_hud.flip_minimap),
            };
            let next_val = if replay_api_enabled { 0 } else { 1 };
            GameCfgReplayStatus {
                cfg_exists: true,
                cfg_path: cfg_str,
                replay_api_enabled,
                window_mode,
                preview_diff: format!("[General]\nEnableReplayApi={next_val}"),
                hud_config,
            }
        }
        Err(_) => GameCfgReplayStatus {
            cfg_exists: false,
            cfg_path: cfg_str,
            replay_api_enabled: false,
            window_mode: "unknown".to_string(),
            preview_diff: "[General]\nEnableReplayApi=1".to_string(),
            hud_config: persisted_hud,
        },
    }
}

pub fn set_game_cfg_replay_api(
    lol_install_path: &str,
    enable: bool,
) -> AppResult<GameCfgReplayStatus> {
    let install_root = validate_lol_install_path(lol_install_path)?;
    let clean_root = strip_windows_verbatim_prefix(&install_root);
    let config_dir = PathBuf::from(&clean_root).join("Config");
    let cfg_path = resolve_game_cfg_path(&clean_root);
    if is_symlink_or_reparse(&config_dir) || is_symlink_or_reparse(&cfg_path) {
        return Err(AppError::SecurityPolicy(
            "Refusing to modify game.cfg through a symbolic link or junction.".to_string(),
        ));
    }
    if !cfg_path.is_file() {
        return Err(AppError::ReplayApi(format!(
            "League game.cfg not found at {}. Launch League of Legends once before toggling EnableReplayApi.",
            cfg_path.display()
        )));
    }

    let existing = std::fs::read_to_string(&cfg_path).map_err(|e| {
        AppError::ReplayApi(format!(
            "Unable to read existing game.cfg (close League first): {e}"
        ))
    })?;

    let bak_path = cfg_path.with_extension("cfg.bak");
    if !bak_path.exists() {
        std::fs::copy(&cfg_path, &bak_path).map_err(|e| AppError::ReplayApi(e.to_string()))?;
    }

    let updated = rewrite_game_cfg_replay_api(&existing, enable);
    let tmp_path = cfg_path.with_extension("cfg.tmp");
    std::fs::write(&tmp_path, updated.as_bytes())
        .map_err(|e| AppError::ReplayApi(e.to_string()))?;
    std::fs::rename(&tmp_path, &cfg_path).map_err(|e| AppError::ReplayApi(e.to_string()))?;

    Ok(inspect_game_cfg(lol_install_path))
}

pub fn default_replays_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
    #[cfg(not(target_os = "windows"))]
    let home = std::env::var_os("HOME").map(PathBuf::from);

    let root = home?;
    let standard = root
        .join("Documents")
        .join("League of Legends")
        .join("Replays");
    if standard.is_dir() {
        return Some(standard);
    }
    let onedrive = root
        .join("OneDrive")
        .join("Documents")
        .join("League of Legends")
        .join("Replays");
    if onedrive.is_dir() {
        return Some(onedrive);
    }
    Some(standard)
}

pub fn normalize_match_id_to_rofl_stem(match_id: &str) -> Option<String> {
    let trimmed = match_id.trim();
    let (region, numeric) = trimmed.split_once('_')?;
    let valid_region =
        (2..=6).contains(&region.len()) && region.chars().all(|c| c.is_ascii_alphanumeric());
    let valid_num =
        (4..=18).contains(&numeric.len()) && numeric.chars().all(|c| c.is_ascii_digit());
    if valid_region && valid_num {
        Some(format!("{}-{numeric}", region.to_ascii_uppercase()))
    } else {
        None
    }
}

pub fn discover_rofl_for_match(
    match_id: &str,
    replays_dir: Option<&Path>,
) -> Option<RoflReplayInfo> {
    let stem = normalize_match_id_to_rofl_stem(match_id)?;
    let dir_buf;
    let dir = match replays_dir {
        Some(d) => d,
        None => {
            dir_buf = default_replays_dir()?;
            &dir_buf
        }
    };
    if !dir.is_dir() {
        return None;
    }

    let expected_name = format!("{stem}.rofl");
    let direct = dir.join(&expected_name);
    if let Ok(meta) = std::fs::symlink_metadata(&direct) {
        if meta.file_type().is_file() {
            return Some(RoflReplayInfo {
                match_id: match_id.to_string(),
                file_name: expected_name,
                file_path: direct.to_string_lossy().to_string(),
                size_bytes: meta.len(),
            });
        }
    }

    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let is_regular = entry.file_type().map(|t| t.is_file()).unwrap_or(false);
        if !is_regular {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.eq_ignore_ascii_case(&expected_name) {
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            return Some(RoflReplayInfo {
                match_id: match_id.to_string(),
                file_name: name,
                file_path: path.to_string_lossy().to_string(),
                size_bytes,
            });
        }
    }

    None
}

pub async fn get_replay_api_status(client: &Client) -> ReplayPlaybackState {
    let Ok(url) = assert_loopback_url(REPLAY_PLAYBACK_URL) else {
        return ReplayPlaybackState::default();
    };
    let Ok(resp) = client
        .get(url)
        .timeout(Duration::from_millis(1200))
        .send()
        .await
    else {
        return ReplayPlaybackState::default();
    };
    if !resp.status().is_success() {
        return ReplayPlaybackState::default();
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return ReplayPlaybackState::default();
    };
    ReplayPlaybackState {
        connected: true,
        time: json["time"].as_f64().unwrap_or(0.0),
        length: json["length"].as_f64().unwrap_or(0.0),
        paused: json["paused"].as_bool().unwrap_or(false),
        speed: json["speed"].as_f64().unwrap_or(1.0),
    }
}

pub async fn seek_replay_api(
    client: &Client,
    time_sec: f64,
    paused: bool,
) -> AppResult<ReplayPlaybackState> {
    let url = assert_loopback_url(REPLAY_PLAYBACK_URL)?;
    let clamped = if time_sec.is_finite() {
        time_sec.max(0.0)
    } else {
        0.0
    };
    let body = serde_json::json!({
        "time": clamped,
        "paused": paused
    });
    let resp = client
        .post(url)
        .json(&body)
        .timeout(Duration::from_millis(1500))
        .send()
        .await
        .map_err(|e| AppError::Lcu(format!("Riot Replay API not reachable: {e}")))?;

    if !resp.status().is_success() {
        return Err(AppError::Lcu(format!(
            "Riot Replay API returned status {}",
            resp.status()
        )));
    }
    let json = resp
        .json::<serde_json::Value>()
        .await
        .map_err(|e| AppError::Lcu(e.to_string()))?;
    Ok(ReplayPlaybackState {
        connected: true,
        time: json["time"].as_f64().unwrap_or(clamped),
        length: json["length"].as_f64().unwrap_or(0.0),
        paused: json["paused"].as_bool().unwrap_or(paused),
        speed: json["speed"].as_f64().unwrap_or(1.0),
    })
}

fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    if let Some(local) = raw.strip_prefix(r"\\?\") {
        return local.to_string();
    }
    raw.to_string()
}

/// Triggers official LCU replay playback (`POST /lol-replays/v1/rofls/{gameId}/watch`)
/// when the League Client is running, avoiding direct process spawning.
pub async fn launch_lcu_replay(
    client: &Client,
    creds: &LockfileCredentials,
    match_id: &str,
) -> AppResult<()> {
    let (_, numeric_id) = match_id.trim().split_once('_').ok_or_else(|| {
        AppError::ReplayApi("Invalid Match-V5 ID for LCU replay watch.".to_string())
    })?;
    if numeric_id.is_empty() || !numeric_id.chars().all(|c| c.is_ascii_digit()) {
        return Err(AppError::ReplayApi(
            "Match ID numeric suffix is invalid for LCU replay watch.".to_string(),
        ));
    }
    let url = assert_loopback_url(&format!(
        "{}://127.0.0.1:{}/lol-replays/v1/rofls/{numeric_id}/watch",
        creds.protocol, creds.port
    ))?;
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine as _;
    let token = STANDARD.encode(format!("riot:{}", creds.password));
    let res = client
        .post(url)
        .header("Authorization", format!("Basic {token}"))
        .json(&serde_json::json!({}))
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .map_err(|e| AppError::ReplayApi(format!("LCU replay watch request failed: {e}")))?;
    if !res.status().is_success() {
        return Err(AppError::ReplayApi(format!(
            "LCU replay watch returned HTTP {}",
            res.status()
        )));
    }
    Ok(())
}

pub fn launch_rofl_replay(lol_install_path: &str, rofl: &RoflReplayInfo) -> AppResult<()> {
    let rofl_path = PathBuf::from(&rofl.file_path);
    let ext_ok = rofl_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("rofl"));
    let rofl_is_regular = std::fs::symlink_metadata(&rofl_path)
        .map(|m| m.file_type().is_file())
        .unwrap_or(false);
    if !ext_ok || !rofl_is_regular {
        return Err(AppError::ReplayApi(
            "Replay .rofl file could not be verified on disk.".to_string(),
        ));
    }

    let root_canon = validate_lol_install_path(lol_install_path)?;
    let game_dir = root_canon.join("Game");
    let exe_path = game_dir.join("League of Legends.exe");
    if !exe_path.is_file() {
        return Err(AppError::ReplayApi(format!(
            "League of Legends.exe not found at {}",
            exe_path.display()
        )));
    }
    let exe_canon = std::fs::canonicalize(&exe_path)
        .map_err(|e| AppError::ReplayApi(format!("Invalid League executable path: {e}")))?;
    if !exe_canon.starts_with(&root_canon) {
        return Err(AppError::SecurityPolicy(
            "League executable path escapes configured install directory.".to_string(),
        ));
    }

    let base_dir_arg = strip_windows_verbatim_prefix(&root_canon);

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&exe_canon)
            .current_dir(&game_dir)
            .arg(format!("-GameBaseDir={base_dir_arg}"))
            .arg(&rofl_path)
            .spawn()
            .map_err(|e| AppError::Storage(format!("Failed to launch League replay: {e}")))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&exe_path, &game_dir, &rofl_path, &base_dir_arg);
        Err(AppError::Storage(
            "Launching .rofl replays is only supported on Windows.".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_rewrites_game_cfg_enable_replay_api() {
        let sample = "[General]\r\nWindowMode=2\r\nWaitForVerticalSync=0\r\n\r\n[HUD]\r\nMinimapScale=1.0000\r\n";
        let (enabled, mode) = parse_game_cfg_status(sample);
        assert!(!enabled);
        assert_eq!(mode, "borderless");

        let updated = rewrite_game_cfg_replay_api(sample, true);
        assert!(updated.contains("EnableReplayApi=1"));
        assert!(updated.contains("[HUD]\r\nMinimapScale=1.0000"));
        let (enabled_after, mode_after) = parse_game_cfg_status(&updated);
        assert!(enabled_after);
        assert_eq!(mode_after, "borderless");

        let disabled = rewrite_game_cfg_replay_api(&updated, false);
        let (enabled_off, _) = parse_game_cfg_status(&disabled);
        assert!(!enabled_off);

        let hud = parse_game_cfg_hud_config(
            "[HUD]\r\nGlobalScale=0.8000\r\nMinimapScale=1.2500\r\nFlipMiniMap=1\r\n",
        );
        assert_eq!(hud.global_scale, Some(0.8));
        assert_eq!(hud.minimap_scale, Some(1.25));
        assert_eq!(hud.flip_minimap, Some(true));

        let persisted = r#"{"files":[{"name":"PersistedSettings.json","sections":[{"name":"HUD","settings":[{"name":"MinimapScale","value":"1.4000"},{"name":"FlipMiniMap","value":"0"}]}]}]}"#;
        let p_hud = parse_persisted_settings_hud_config(persisted);
        assert_eq!(p_hud.minimap_scale, Some(1.4));
        assert_eq!(p_hud.flip_minimap, Some(false));

        let unc = inspect_game_cfg(r"\\attacker\share\League");
        assert!(!unc.cfg_exists);
    }

    #[test]
    fn normalizes_match_id_and_discovers_rofl_safely() {
        assert_eq!(
            normalize_match_id_to_rofl_stem("EUW1_71001").as_deref(),
            Some("EUW1-71001")
        );
        assert_eq!(
            normalize_match_id_to_rofl_stem("na1_987654321").as_deref(),
            Some("NA1-987654321")
        );
        assert!(normalize_match_id_to_rofl_stem("../EUW1_71001").is_none());
        assert!(normalize_match_id_to_rofl_stem("EUW1_71001;calc").is_none());

        let tmp = std::env::temp_dir().join(format!(
            "bj_rofl_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).expect("create temp replays dir");
        let rofl_file = tmp.join("EUW1-71001.rofl");
        std::fs::write(&rofl_file, b"RIOT_ROFL_STUB").expect("write rofl");

        let found = discover_rofl_for_match("EUW1_71001", Some(&tmp)).expect("find rofl");
        assert_eq!(found.file_name, "EUW1-71001.rofl");
        assert_eq!(found.size_bytes, 14);
        assert!(discover_rofl_for_match("EUW1_99999", Some(&tmp)).is_none());

        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Riot Games\League of Legends")),
            r"C:\Riot Games\League of Legends"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\League")),
            r"\\server\share\League"
        );
        assert!(validate_lol_install_path(r"\\server\share\League").is_err());
        assert!(validate_lol_install_path("//server/share/League").is_err());
        assert!(validate_lol_install_path("").is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
