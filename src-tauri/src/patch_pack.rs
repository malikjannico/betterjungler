use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use chrono::DateTime;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

pub const BETTERJUNGLER_PACK_PUBLIC_KEY_B64: &str = "Baft49B+jTbKBNsdoqgDdbO7pPHC3YvUH/j6N5+yrYg=";
/// Trusted Ed25519 verifying keys (supports staged key rotation across binary releases).
pub const BETTERJUNGLER_TRUSTED_PACK_PUBLIC_KEYS_B64: &[&str] =
    &[BETTERJUNGLER_PACK_PUBLIC_KEY_B64];
pub const REMOTE_PACK_MANIFEST_URL: &str =
    "https://raw.githubusercontent.com/malikjannico/betterjungler/main/knowledge/latest.json";
/// `riot_web_client` disables HTTP redirects, so only non-redirecting raw GitHub hosts are allowed.
const ALLOWED_REMOTE_PACK_HOSTS: &[&str] = &["raw.githubusercontent.com"];
pub const MAX_PACK_BYTES: usize = 512 * 1024;
pub const MAX_MANIFEST_BYTES: usize = 32 * 1024;
const ACTIVE_KNOWLEDGE_FILENAME: &str = "knowledge-active.json";
const EMBEDDED_KNOWLEDGE_PACK: &str = include_str!("../../knowledge/16.23.1.json");
const EMBEDDED_META_PACK: &str = include_str!("../../knowledge/meta-16.23.1.json");

fn default_voidgrubs_despawn_sec() -> i64 {
    885
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectiveTimingsConfig {
    pub scuttle_initial_sec: i64,
    pub dragon_first_spawn_sec: i64,
    pub dragon_respawn_sec: i64,
    pub elder_respawn_sec: i64,
    pub voidgrubs_spawn_sec: i64,
    #[serde(default = "default_voidgrubs_despawn_sec")]
    pub voidgrubs_despawn_sec: i64,
    pub herald_spawn_sec: i64,
    pub herald_despawn_sec: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atakhan_spawn_sec: Option<i64>,
    pub baron_spawn_sec: i64,
    pub baron_respawn_sec: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SmiteThresholdsConfig {
    pub base_damage: i64,
    pub unleashed_damage: i64,
    pub primal_damage: i64,
    pub unleashed_stacks: i64,
    pub primal_stacks: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChampionTierOverride {
    pub champion_id: i64,
    pub champion_name: String,
    pub meta_tier: String,
    pub meta_score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgePackPayload {
    pub objective_timings: ObjectiveTimingsConfig,
    pub smite_thresholds: SmiteThresholdsConfig,
    pub meta_tier_overrides: Vec<ChampionTierOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_benchmarks: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_app_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed_item_ids: Option<Vec<i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_remap: Option<HashMap<String, i64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub champion_overrides: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sequence: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePackManifest {
    pub schema_version: u32,
    pub latest_patch: String,
    pub issued_at: String,
    pub pack_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_app_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature_b64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePatchPackSyncResult {
    pub status: ActivePatchPackStatus,
    pub updated: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaPackChampionSummary {
    pub champion_id: i64,
    pub champion_name: String,
    pub win_rate: f64,
    pub pick_rate: f64,
    pub tier: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaPackPayload {
    pub patch: String,
    pub region: String,
    pub sample_matches: i64,
    pub updated_at: String,
    #[serde(default)]
    pub top_junglers: Vec<MetaPackChampionSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedPackEnvelope {
    pub schema_version: u32,
    pub kind: String,
    pub patch: String,
    pub issued_at: String,
    pub payload_json: String,
    pub signature_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivePatchPackStatus {
    pub patch: String,
    pub issued_at: String,
    pub verified: bool,
    pub meta_verified: bool,
    pub source: String,
    pub fallback_reason: Option<String>,
    pub payload: KnowledgePackPayload,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta_payload: Option<MetaPackPayload>,
}

fn push_len_prefixed(buf: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    buf.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    buf.extend_from_slice(bytes);
}

/// Unambiguous domain-separated, length-prefixed canonical signing bytes matching
/// `scripts/sign-patch-pack.mjs::buildCanonicalSigningBytes`.
pub fn canonical_signing_bytes(env: &SignedPackEnvelope) -> Vec<u8> {
    let mut buf = Vec::with_capacity(
        32 + env.kind.len() + env.patch.len() + env.issued_at.len() + env.payload_json.len(),
    );
    buf.extend_from_slice(b"betterjungler-pack-v1\0");
    buf.extend_from_slice(&env.schema_version.to_be_bytes());
    push_len_prefixed(&mut buf, &env.kind);
    push_len_prefixed(&mut buf, &env.patch);
    push_len_prefixed(&mut buf, &env.issued_at);
    push_len_prefixed(&mut buf, &env.payload_json);
    buf
}

pub fn decode_pinned_public_key(b64: &str) -> AppResult<[u8; 32]> {
    let raw = BASE64
        .decode(b64.trim())
        .map_err(|e| AppError::SecurityPolicy(format!("Invalid pinned Ed25519 key: {e}")))?;
    let arr: [u8; 32] = raw
        .try_into()
        .map_err(|_| AppError::SecurityPolicy("Pinned Ed25519 key must be 32 bytes".to_string()))?;
    Ok(arr)
}

fn validate_knowledge_payload(payload: &KnowledgePackPayload) -> AppResult<()> {
    let t = &payload.objective_timings;
    if [
        t.scuttle_initial_sec,
        t.dragon_first_spawn_sec,
        t.dragon_respawn_sec,
        t.elder_respawn_sec,
        t.voidgrubs_spawn_sec,
        t.voidgrubs_despawn_sec,
        t.herald_spawn_sec,
        t.herald_despawn_sec,
        t.baron_spawn_sec,
        t.baron_respawn_sec,
    ]
    .iter()
    .any(|&v| v <= 0 || v > 7200)
    {
        return Err(AppError::SecurityPolicy(
            "Knowledge pack objective timings out of valid bounds (1..7200s)".to_string(),
        ));
    }
    if t.voidgrubs_despawn_sec <= t.voidgrubs_spawn_sec {
        return Err(AppError::SecurityPolicy(
            "Knowledge pack voidgrubsDespawnSec must exceed voidgrubsSpawnSec".to_string(),
        ));
    }
    if t.herald_despawn_sec <= t.herald_spawn_sec {
        return Err(AppError::SecurityPolicy(
            "Knowledge pack heraldDespawnSec must exceed heraldSpawnSec".to_string(),
        ));
    }
    let s = &payload.smite_thresholds;
    if s.base_damage <= 0
        || s.unleashed_damage <= s.base_damage
        || s.primal_damage <= s.unleashed_damage
        || s.primal_damage > 5000
        || s.unleashed_stacks <= 0
        || s.primal_stacks <= s.unleashed_stacks
        || s.primal_stacks > 200
    {
        return Err(AppError::SecurityPolicy(
            "Knowledge pack smite thresholds out of valid monotonic bounds".to_string(),
        ));
    }
    if payload
        .meta_tier_overrides
        .iter()
        .any(|c| !c.meta_score.is_finite() || !(0.0..=100.0).contains(&c.meta_score))
    {
        return Err(AppError::SecurityPolicy(
            "Knowledge pack metaScore must be finite within 0..=100".to_string(),
        ));
    }
    if let Some(overrides_map) = payload
        .champion_overrides
        .as_ref()
        .and_then(|v| v.as_object())
    {
        for (champ_id, entry) in overrides_map {
            let needs_sample_size = entry.get("runes").is_some()
                || entry.get("summonerSpells").is_some()
                || entry.get("skillMaxOrder").is_some();
            match entry.get("sampleSize") {
                Some(raw_size) => {
                    let Some(sample_size) = raw_size.as_u64() else {
                        return Err(AppError::SecurityPolicy(format!(
                            "Champion override '{champ_id}' sampleSize must be an integer >= 300"
                        )));
                    };
                    if sample_size < 300 {
                        return Err(AppError::SecurityPolicy(format!(
                            "Champion override '{champ_id}' sampleSize ({sample_size}) below 300 minimum"
                        )));
                    }
                }
                None if needs_sample_size => {
                    return Err(AppError::SecurityPolicy(format!(
                        "Champion override '{champ_id}' with runes/summonerSpells/skillMaxOrder requires sampleSize >= 300"
                    )));
                }
                None => {}
            }
        }
    }
    Ok(())
}

pub fn verify_envelope_with_key(
    env: &SignedPackEnvelope,
    expected_kind: &str,
    public_key_bytes: &[u8; 32],
) -> AppResult<()> {
    if env.schema_version != 1 {
        return Err(AppError::SecurityPolicy(format!(
            "Unsupported patch pack schemaVersion: {}",
            env.schema_version
        )));
    }
    if env.kind != expected_kind {
        return Err(AppError::SecurityPolicy(format!(
            "Patch pack kind mismatch: expected '{}', got '{}'",
            expected_kind, env.kind
        )));
    }
    if env.patch.trim().is_empty() || env.patch.contains(':') {
        return Err(AppError::SecurityPolicy(
            "Patch pack patch version must be non-empty without colons".to_string(),
        ));
    }
    let issued_dt = DateTime::parse_from_rfc3339(env.issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Patch pack issuedAt must be a valid RFC3339 timestamp".into())
    })?;
    if issued_dt.with_timezone(&chrono::Utc) > chrono::Utc::now() + chrono::Duration::hours(24) {
        return Err(AppError::SecurityPolicy(
            "Patch pack issuedAt cannot be more than 24 hours in the future".to_string(),
        ));
    }

    let verifying_key = VerifyingKey::from_bytes(public_key_bytes)
        .map_err(|e| AppError::SecurityPolicy(format!("Invalid Ed25519 verifying key: {e}")))?;
    let sig_raw = BASE64
        .decode(env.signature_b64.trim())
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed pack signature Base64: {e}")))?;
    let sig_arr: [u8; 64] = sig_raw.try_into().map_err(|_| {
        AppError::SecurityPolicy("Ed25519 pack signature must be 64 bytes".to_string())
    })?;
    let signature = Signature::from_bytes(&sig_arr);
    let msg = canonical_signing_bytes(env);
    verifying_key.verify_strict(&msg, &signature).map_err(|e| {
        AppError::SecurityPolicy(format!("Ed25519 signature verification failed: {e}"))
    })
}

pub fn verify_and_decode_knowledge_pack_with_key(
    raw_json: &str,
    public_key_bytes: &[u8; 32],
) -> AppResult<(SignedPackEnvelope, KnowledgePackPayload)> {
    if raw_json.len() > MAX_PACK_BYTES {
        return Err(AppError::SecurityPolicy(
            "Patch pack exceeds 512 KB maximum size limit".to_string(),
        ));
    }
    let env: SignedPackEnvelope = serde_json::from_str(raw_json)
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed signed pack JSON: {e}")))?;
    verify_envelope_with_key(&env, "knowledge", public_key_bytes)?;
    let payload: KnowledgePackPayload = serde_json::from_str(&env.payload_json)
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed knowledge pack payload: {e}")))?;
    validate_knowledge_payload(&payload)?;
    Ok((env, payload))
}

fn load_embedded_knowledge_pack() -> AppResult<(SignedPackEnvelope, KnowledgePackPayload)> {
    let pub_key = decode_pinned_public_key(BETTERJUNGLER_PACK_PUBLIC_KEY_B64)?;
    verify_and_decode_knowledge_pack_with_key(EMBEDDED_KNOWLEDGE_PACK, &pub_key)
}

fn verify_embedded_meta_pack_with_key(
    public_key_bytes: &[u8; 32],
) -> AppResult<(SignedPackEnvelope, MetaPackPayload)> {
    let env: SignedPackEnvelope = serde_json::from_str(EMBEDDED_META_PACK)
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed embedded meta pack JSON: {e}")))?;
    verify_envelope_with_key(&env, "meta", public_key_bytes)?;
    let meta_payload: MetaPackPayload = serde_json::from_str(&env.payload_json)
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed meta pack payload: {e}")))?;
    if meta_payload.patch.trim().is_empty()
        || meta_payload.patch.trim() != env.patch.trim()
        || meta_payload.sample_matches <= 0
    {
        return Err(AppError::SecurityPolicy(
            "Meta pack payload requires non-empty matching patch and positive sampleMatches"
                .to_string(),
        ));
    }
    Ok((env, meta_payload))
}

#[cfg(test)]
pub fn verify_embedded_meta_pack() -> AppResult<SignedPackEnvelope> {
    let pub_key = decode_pinned_public_key(BETTERJUNGLER_PACK_PUBLIC_KEY_B64)?;
    verify_embedded_meta_pack_with_key(&pub_key).map(|(env, _)| env)
}

fn ensure_not_older(candidate_issued_at: &str, baseline_issued_at: &str) -> AppResult<()> {
    let new_dt = DateTime::parse_from_rfc3339(candidate_issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Candidate patch pack issuedAt is not valid RFC3339".to_string())
    })?;
    let cur_dt = DateTime::parse_from_rfc3339(baseline_issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Active patch pack issuedAt is not valid RFC3339".to_string())
    })?;
    if new_dt < cur_dt {
        return Err(AppError::SecurityPolicy(format!(
            "Rejected patch pack rollback ({} is older than active {})",
            candidate_issued_at, baseline_issued_at
        )));
    }
    Ok(())
}

fn ensure_strictly_newer_or_higher_seq(
    candidate_issued_at: &str,
    candidate_seq: u64,
    baseline_issued_at: &str,
    baseline_seq: u64,
) -> AppResult<()> {
    ensure_not_older(candidate_issued_at, baseline_issued_at)?;
    let new_dt = DateTime::parse_from_rfc3339(candidate_issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Candidate patch pack issuedAt is not valid RFC3339".to_string())
    })?;
    let cur_dt = DateTime::parse_from_rfc3339(baseline_issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Active patch pack issuedAt is not valid RFC3339".to_string())
    })?;
    if new_dt == cur_dt && candidate_seq <= baseline_seq {
        return Err(AppError::SecurityPolicy(format!(
            "Rejected patch pack replay/rollback (issuedAt {candidate_issued_at} seq {candidate_seq} must strictly advance active {baseline_issued_at} seq {baseline_seq})"
        )));
    }
    Ok(())
}

fn ensure_not_expired(payload: &KnowledgePackPayload) -> Option<String> {
    let raw = payload.expires_at.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    let Ok(exp) = DateTime::parse_from_rfc3339(raw) else {
        return Some("Patch pack expiresAt is not valid RFC3339.".to_string());
    };
    if chrono::Utc::now() > exp.with_timezone(&chrono::Utc) {
        return Some(format!(
            "Signed patch pack expired at {raw}; check for updates."
        ));
    }
    None
}

pub fn load_active_patch_pack_with_key_and_hwm(
    pack_dir: &Path,
    public_key_bytes: &[u8; 32],
    hwm_issued_at: Option<&str>,
) -> AppResult<ActivePatchPackStatus> {
    let (emb_env, emb_payload) = load_embedded_knowledge_pack()?;
    let verified_meta = verify_embedded_meta_pack_with_key(public_key_bytes).ok();
    let meta_verified = verified_meta.is_some();
    let meta_payload = verified_meta.map(|(_, payload)| payload);

    let hot_path = pack_dir.join(ACTIVE_KNOWLEDGE_FILENAME);
    let mut fallback_reason: Option<String> = None;

    if hot_path.exists() {
        let size_ok = fs::metadata(&hot_path)
            .map(|m| m.len() <= MAX_PACK_BYTES as u64)
            .unwrap_or(false);
        if !size_ok {
            fallback_reason =
                Some("Hot-swapped patch pack exceeded 512 KB size limit or metadata error".into());
        } else {
            match fs::read_to_string(&hot_path) {
                Ok(raw) => {
                    match verify_and_decode_knowledge_pack_with_key(&raw, public_key_bytes) {
                        Ok((env, payload)) => {
                            let hwm_check = hwm_issued_at
                                .map(|hwm| ensure_not_older(&env.issued_at, hwm))
                                .unwrap_or(Ok(()));
                            if !is_app_version_compatible(
                                env!("CARGO_PKG_VERSION"),
                                payload.min_app_version.as_deref(),
                            ) {
                                tracing::warn!(
                                    min_app_version = payload.min_app_version.as_deref().unwrap_or(""),
                                    "Installed patch pack requires newer BetterJungler; falling back to embedded verified pack"
                                );
                                fallback_reason = Some(format!(
                                    "Installed patch pack requires BetterJungler v{} or newer",
                                    payload.min_app_version.as_deref().unwrap_or("")
                                ));
                            } else if let Err(rollback_err) =
                                ensure_not_older(&env.issued_at, &emb_env.issued_at).and(hwm_check)
                            {
                                tracing::warn!(error = %rollback_err, "Rollback hot-swapped pack rejected; falling back to embedded verified pack");
                                fallback_reason = Some(rollback_err.to_string());
                            } else if let Some(exp_msg) = ensure_not_expired(&payload) {
                                tracing::warn!(reason = %exp_msg, "Hot-swapped patch pack expired; falling back to embedded verified pack");
                                fallback_reason = Some(exp_msg);
                            } else {
                                return Ok(ActivePatchPackStatus {
                                    patch: env.patch,
                                    issued_at: env.issued_at,
                                    verified: true,
                                    meta_verified,
                                    source: "hot_swapped".to_string(),
                                    fallback_reason: None,
                                    payload,
                                    meta_payload,
                                });
                            }
                        }
                        Err(err) => {
                            tracing::warn!(error = %err, "Invalid hot-swapped patch pack; falling back to embedded verified pack");
                            fallback_reason = Some(err.to_string());
                        }
                    }
                }
                Err(err) => {
                    tracing::warn!(error = %err, "Unreadable hot-swapped patch pack; falling back to embedded verified pack");
                    fallback_reason = Some(err.to_string());
                }
            }
        }
    }

    Ok(ActivePatchPackStatus {
        patch: emb_env.patch,
        issued_at: emb_env.issued_at,
        verified: true,
        meta_verified,
        source: if fallback_reason.is_some() {
            "embedded_fallback".to_string()
        } else {
            "embedded".to_string()
        },
        fallback_reason,
        payload: emb_payload,
        meta_payload,
    })
}

#[cfg(test)]
pub fn load_active_patch_pack_with_key(
    pack_dir: &Path,
    public_key_bytes: &[u8; 32],
) -> AppResult<ActivePatchPackStatus> {
    load_active_patch_pack_with_key_and_hwm(pack_dir, public_key_bytes, None)
}

pub fn decode_trusted_public_keys(keys_b64: &[&str]) -> AppResult<Vec<[u8; 32]>> {
    let mut keys = Vec::with_capacity(keys_b64.len());
    for raw in keys_b64 {
        keys.push(decode_pinned_public_key(raw)?);
    }
    if keys.is_empty() {
        return Err(AppError::SecurityPolicy(
            "No trusted Ed25519 patch-pack verifying keys configured".to_string(),
        ));
    }
    Ok(keys)
}

pub fn validate_remote_pack_url(raw_url: &str) -> AppResult<url::Url> {
    let parsed = url::Url::parse(raw_url.trim())
        .map_err(|e| AppError::SecurityPolicy(format!("Invalid remote patch pack URL: {e}")))?;
    if parsed.scheme() != "https" {
        return Err(AppError::SecurityPolicy(
            "Remote patch pack URL must use HTTPS".to_string(),
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::SecurityPolicy(
            "Remote patch pack URL cannot include credentials".to_string(),
        ));
    }
    let host = parsed
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_REMOTE_PACK_HOSTS
        .iter()
        .any(|allowed| *allowed == host)
    {
        return Err(AppError::SecurityPolicy(format!(
            "Remote patch pack host '{host}' is not in the trusted GitHub allowlist"
        )));
    }
    if !parsed.path().starts_with("/malikjannico/betterjungler/") || parsed.path().contains("..") {
        return Err(AppError::SecurityPolicy(
            "Remote patch pack URL path must stay within /malikjannico/betterjungler/".to_string(),
        ));
    }
    Ok(parsed)
}

fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().trim_start_matches('v');
    let core = clean.split('-').next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_app_version_compatible(current_app_version: &str, min_app_version: Option<&str>) -> bool {
    let Some(min_raw) = min_app_version.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let (Some(cur), Some(min)) = (
        parse_semver_triplet(current_app_version),
        parse_semver_triplet(min_raw),
    ) else {
        return false;
    };
    cur >= min
}

pub fn verify_envelope_with_any_key(
    env: &SignedPackEnvelope,
    expected_kind: &str,
    trusted_keys: &[[u8; 32]],
) -> AppResult<()> {
    let mut last_err = None;
    for key in trusted_keys {
        match verify_envelope_with_key(env, expected_kind, key) {
            Ok(()) => return Ok(()),
            Err(err) => last_err = Some(err),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        AppError::SecurityPolicy("Ed25519 signature verification failed".to_string())
    }))
}

pub fn verify_and_decode_knowledge_pack_with_keys(
    raw_json: &str,
    trusted_keys: &[[u8; 32]],
) -> AppResult<(SignedPackEnvelope, KnowledgePackPayload)> {
    if raw_json.len() > MAX_PACK_BYTES {
        return Err(AppError::SecurityPolicy(
            "Patch pack exceeds 512 KB maximum size limit".to_string(),
        ));
    }
    let env: SignedPackEnvelope = serde_json::from_str(raw_json)
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed signed pack JSON: {e}")))?;
    verify_envelope_with_any_key(&env, "knowledge", trusted_keys)?;
    let payload: KnowledgePackPayload = serde_json::from_str(&env.payload_json)
        .map_err(|e| AppError::SecurityPolicy(format!("Malformed knowledge pack payload: {e}")))?;
    validate_knowledge_payload(&payload)?;
    Ok((env, payload))
}

pub fn load_active_patch_pack_with_keys_and_hwm(
    pack_dir: &Path,
    trusted_keys: &[[u8; 32]],
    hwm_issued_at: Option<&str>,
) -> AppResult<ActivePatchPackStatus> {
    let first_key = trusted_keys.first().ok_or_else(|| {
        AppError::SecurityPolicy("No trusted Ed25519 patch-pack verifying keys".to_string())
    })?;
    let mut status = load_active_patch_pack_with_key_and_hwm(pack_dir, first_key, hwm_issued_at)?;
    if status.source == "embedded_fallback" && trusted_keys.len() > 1 {
        let hot_path = pack_dir.join(ACTIVE_KNOWLEDGE_FILENAME);
        let within_size_limit = fs::metadata(&hot_path)
            .map(|m| m.len() <= MAX_PACK_BYTES as u64)
            .unwrap_or(false);
        if within_size_limit {
            if let Ok(raw) = fs::read_to_string(&hot_path) {
                if let Ok((env, payload)) =
                    verify_and_decode_knowledge_pack_with_keys(&raw, trusted_keys)
                {
                    let version_ok = is_app_version_compatible(
                        env!("CARGO_PKG_VERSION"),
                        payload.min_app_version.as_deref(),
                    );
                    let hwm_ok = hwm_issued_at
                        .map(|hwm| ensure_not_older(&env.issued_at, hwm).is_ok())
                        .unwrap_or(true);
                    if version_ok
                        && hwm_ok
                        && ensure_not_older(&env.issued_at, &status.issued_at).is_ok()
                        && ensure_not_expired(&payload).is_none()
                    {
                        status = ActivePatchPackStatus {
                            patch: env.patch,
                            issued_at: env.issued_at,
                            verified: true,
                            meta_verified: status.meta_verified,
                            source: "hot_swapped".to_string(),
                            fallback_reason: None,
                            payload,
                            meta_payload: status.meta_payload.clone(),
                        };
                    }
                }
            }
        }
    }
    Ok(status)
}

pub fn load_active_patch_pack_with_hwm(
    pack_dir: &Path,
    hwm_issued_at: Option<&str>,
) -> AppResult<ActivePatchPackStatus> {
    let pub_keys = decode_trusted_public_keys(BETTERJUNGLER_TRUSTED_PACK_PUBLIC_KEYS_B64)?;
    load_active_patch_pack_with_keys_and_hwm(pack_dir, &pub_keys, hwm_issued_at)
}

pub fn load_active_patch_pack(pack_dir: &Path) -> AppResult<ActivePatchPackStatus> {
    load_active_patch_pack_with_hwm(pack_dir, None)
}

pub fn install_signed_patch_pack_with_keys_and_hwm(
    pack_dir: &Path,
    envelope_json: &str,
    trusted_keys: &[[u8; 32]],
    current_app_version: Option<&str>,
    hwm_issued_at: Option<&str>,
) -> AppResult<ActivePatchPackStatus> {
    let (env, payload) = verify_and_decode_knowledge_pack_with_keys(envelope_json, trusted_keys)?;
    if let Some(exp_msg) = ensure_not_expired(&payload) {
        return Err(AppError::SecurityPolicy(exp_msg));
    }
    if let Some(app_ver) = current_app_version {
        if !is_app_version_compatible(app_ver, payload.min_app_version.as_deref()) {
            return Err(AppError::SecurityPolicy(format!(
                "Patch pack {} requires BetterJungler v{} or newer",
                env.patch,
                payload.min_app_version.as_deref().unwrap_or_default()
            )));
        }
    }
    let baseline = load_active_patch_pack_with_keys_and_hwm(pack_dir, trusted_keys, hwm_issued_at)?;
    let cand_seq = payload.sequence.unwrap_or(0);
    let base_seq = baseline.payload.sequence.unwrap_or(0);
    ensure_strictly_newer_or_higher_seq(&env.issued_at, cand_seq, &baseline.issued_at, base_seq)?;
    if let Some(hwm) = hwm_issued_at {
        ensure_strictly_newer_or_higher_seq(&env.issued_at, cand_seq, hwm, base_seq)?;
    }

    fs::create_dir_all(pack_dir).map_err(|e| AppError::PatchPack(e.to_string()))?;
    let target_path = pack_dir.join(ACTIVE_KNOWLEDGE_FILENAME);
    let unique_suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = pack_dir.join(format!(
        "{ACTIVE_KNOWLEDGE_FILENAME}.{}.{unique_suffix}.tmp",
        std::process::id()
    ));
    fs::write(&tmp_path, envelope_json).map_err(|e| AppError::PatchPack(e.to_string()))?;
    fs::rename(&tmp_path, &target_path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        AppError::PatchPack(e.to_string())
    })?;

    Ok(ActivePatchPackStatus {
        patch: env.patch,
        issued_at: env.issued_at,
        verified: true,
        meta_verified: baseline.meta_verified,
        source: "hot_swapped".to_string(),
        fallback_reason: ensure_not_expired(&payload),
        payload,
        meta_payload: baseline.meta_payload,
    })
}

#[cfg(test)]
pub fn install_signed_patch_pack_with_keys(
    pack_dir: &Path,
    envelope_json: &str,
    trusted_keys: &[[u8; 32]],
    current_app_version: Option<&str>,
) -> AppResult<ActivePatchPackStatus> {
    install_signed_patch_pack_with_keys_and_hwm(
        pack_dir,
        envelope_json,
        trusted_keys,
        current_app_version,
        None,
    )
}

#[cfg(test)]
pub fn install_signed_patch_pack_with_key(
    pack_dir: &Path,
    envelope_json: &str,
    public_key_bytes: &[u8; 32],
) -> AppResult<ActivePatchPackStatus> {
    install_signed_patch_pack_with_keys(pack_dir, envelope_json, &[*public_key_bytes], None)
}

pub fn install_signed_patch_pack_with_hwm(
    pack_dir: &Path,
    envelope_json: &str,
    hwm_issued_at: Option<&str>,
) -> AppResult<ActivePatchPackStatus> {
    let pub_keys = decode_trusted_public_keys(BETTERJUNGLER_TRUSTED_PACK_PUBLIC_KEYS_B64)?;
    install_signed_patch_pack_with_keys_and_hwm(
        pack_dir,
        envelope_json,
        &pub_keys,
        Some(env!("CARGO_PKG_VERSION")),
        hwm_issued_at,
    )
}

async fn fetch_bounded_text(
    client: &reqwest::Client,
    url: &url::Url,
    max_bytes: usize,
) -> AppResult<String> {
    let mut response = client
        .get(url.as_str())
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| AppError::RiotApi(format!("Remote patch pack request failed: {e}")))?;
    if !response.status().is_success() {
        return Err(AppError::RiotApi(format!(
            "Remote patch pack endpoint returned HTTP {}",
            response.status().as_u16()
        )));
    }
    if let Some(len) = response.content_length() {
        if len > max_bytes as u64 {
            return Err(AppError::SecurityPolicy(format!(
                "Remote patch pack Content-Length ({len} bytes) exceeded {max_bytes} byte limit"
            )));
        }
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| AppError::RiotApi(format!("Unable to read remote patch pack body: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AppError::SecurityPolicy(format!(
                "Remote patch pack response exceeded {max_bytes} byte limit"
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    String::from_utf8(buf).map_err(|e| {
        AppError::SecurityPolicy(format!("Remote patch pack was not valid UTF-8: {e}"))
    })
}

pub async fn fetch_and_install_remote_patch_pack(
    client: &reqwest::Client,
    pack_dir: &Path,
    manifest_url: &str,
    current_app_version: &str,
    hwm_issued_at: Option<&str>,
) -> AppResult<RemotePatchPackSyncResult> {
    let current = load_active_patch_pack_with_hwm(pack_dir, hwm_issued_at)?;
    let parsed_manifest_url = validate_remote_pack_url(manifest_url)?;
    let manifest_raw = fetch_bounded_text(client, &parsed_manifest_url, MAX_MANIFEST_BYTES).await?;
    let manifest: RemotePackManifest = serde_json::from_str(&manifest_raw).map_err(|e| {
        AppError::SecurityPolicy(format!("Malformed remote patch pack manifest: {e}"))
    })?;

    if manifest.schema_version != 1 {
        return Ok(RemotePatchPackSyncResult {
            status: current,
            updated: false,
            message: format!(
                "Remote patch pack schema v{} requires a newer app update.",
                manifest.schema_version
            ),
        });
    }

    let pub_keys = decode_trusted_public_keys(BETTERJUNGLER_TRUSTED_PACK_PUBLIC_KEYS_B64)?;
    if let Some(sig_b64) = manifest
        .signature_b64
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let manifest_payload = serde_json::json!({
            "latestPatch": manifest.latest_patch,
            "packUrl": manifest.pack_url,
            "minAppVersion": manifest.min_app_version,
        });
        let manifest_env = SignedPackEnvelope {
            schema_version: manifest.schema_version,
            kind: "manifest".to_string(),
            patch: manifest.latest_patch.clone(),
            issued_at: manifest.issued_at.clone(),
            payload_json: manifest_payload.to_string(),
            signature_b64: sig_b64.to_string(),
        };
        verify_envelope_with_any_key(&manifest_env, "manifest", &pub_keys)?;
    }

    if !is_app_version_compatible(current_app_version, manifest.min_app_version.as_deref()) {
        return Ok(RemotePatchPackSyncResult {
            status: current,
            updated: false,
            message: format!(
                "Remote patch pack {} requires app v{} or newer.",
                manifest.latest_patch,
                manifest.min_app_version.unwrap_or_default()
            ),
        });
    }

    let manifest_dt = DateTime::parse_from_rfc3339(manifest.issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Remote pack manifest issuedAt is not valid RFC3339".into())
    })?;
    let current_dt = DateTime::parse_from_rfc3339(current.issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Active patch pack issuedAt is not valid RFC3339".into())
    })?;

    if manifest_dt <= current_dt {
        let patch_name = current.patch.clone();
        return Ok(RemotePatchPackSyncResult {
            status: current,
            updated: false,
            message: format!("Already on latest signed patch pack ({patch_name})."),
        });
    }

    let parsed_pack_url = validate_remote_pack_url(&manifest.pack_url)?;
    let envelope_json = fetch_bounded_text(client, &parsed_pack_url, MAX_PACK_BYTES).await?;

    let (env, payload) = verify_and_decode_knowledge_pack_with_keys(&envelope_json, &pub_keys)?;
    let env_dt = DateTime::parse_from_rfc3339(env.issued_at.trim()).map_err(|_| {
        AppError::SecurityPolicy("Signed pack envelope issuedAt is not valid RFC3339".into())
    })?;
    if env_dt <= current_dt {
        let patch_name = current.patch.clone();
        return Ok(RemotePatchPackSyncResult {
            status: current,
            updated: false,
            message: format!("Already on latest signed patch pack ({patch_name})."),
        });
    }
    if !is_app_version_compatible(current_app_version, payload.min_app_version.as_deref()) {
        return Ok(RemotePatchPackSyncResult {
            status: current,
            updated: false,
            message: format!(
                "Remote patch pack {} requires app v{} or newer.",
                env.patch,
                payload.min_app_version.unwrap_or_default()
            ),
        });
    }

    let installed = install_signed_patch_pack_with_keys_and_hwm(
        pack_dir,
        &envelope_json,
        &pub_keys,
        Some(current_app_version),
        hwm_issued_at,
    )?;
    let patch_name = installed.patch.clone();
    Ok(RemotePatchPackSyncResult {
        status: installed,
        updated: true,
        message: format!("Updated to verified signed patch pack {patch_name}."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn sign_test_envelope(
        signing_key: &SigningKey,
        patch: &str,
        issued_at: &str,
        dragon_spawn: i64,
    ) -> String {
        let payload = serde_json::json!({
            "objectiveTimings": {
                "scuttleInitialSec": 175,
                "dragonFirstSpawnSec": dragon_spawn,
                "dragonRespawnSec": 300,
                "elderRespawnSec": 360,
                "voidgrubsSpawnSec": 480,
                "voidgrubsDespawnSec": 885,
                "heraldSpawnSec": 900,
                "heraldDespawnSec": 1185,
                "baronSpawnSec": 1200,
                "baronRespawnSec": 360
            },
            "smiteThresholds": {
                "baseDamage": 600,
                "unleashedDamage": 1000,
                "primalDamage": 1400,
                "unleashedStacks": 20,
                "primalStacks": 35
            },
            "metaTierOverrides": []
        });
        let mut env = SignedPackEnvelope {
            schema_version: 1,
            kind: "knowledge".to_string(),
            patch: patch.to_string(),
            issued_at: issued_at.to_string(),
            payload_json: payload.to_string(),
            signature_b64: String::new(),
        };
        let msg = canonical_signing_bytes(&env);
        let sig = signing_key.sign(&msg);
        env.signature_b64 = BASE64.encode(sig.to_bytes());
        serde_json::to_string(&env).expect("serialize test envelope")
    }

    #[test]
    fn embedded_knowledge_and_meta_packs_verify_with_pinned_key() {
        let (k_env, k_payload) = load_embedded_knowledge_pack().expect("embedded knowledge valid");
        assert_eq!(k_env.patch, "16.23.1");
        assert_eq!(k_payload.objective_timings.dragon_first_spawn_sec, 300);
        assert_eq!(k_payload.objective_timings.herald_spawn_sec, 900);
        assert_eq!(k_payload.objective_timings.baron_spawn_sec, 1200);
        assert_eq!(k_payload.smite_thresholds.primal_damage, 1400);

        let m_env = verify_embedded_meta_pack().expect("embedded meta valid");
        assert_eq!(m_env.patch, "16.23.1");
        assert_eq!(m_env.kind, "meta");
    }

    #[test]
    fn legacy_pack_payload_with_atakhan_still_deserializes() {
        let legacy_json = serde_json::json!({
            "objectiveTimings": {
                "scuttleInitialSec": 210,
                "dragonFirstSpawnSec": 300,
                "dragonRespawnSec": 300,
                "elderRespawnSec": 360,
                "voidgrubsSpawnSec": 360,
                "heraldSpawnSec": 840,
                "heraldDespawnSec": 1485,
                "atakhanSpawnSec": 1200,
                "baronSpawnSec": 1500,
                "baronRespawnSec": 360
            },
            "smiteThresholds": {
                "baseDamage": 600,
                "unleashedDamage": 900,
                "primalDamage": 1200,
                "unleashedStacks": 20,
                "primalStacks": 40
            },
            "metaTierOverrides": []
        });
        let parsed: KnowledgePackPayload =
            serde_json::from_value(legacy_json).expect("legacy payload should deserialize cleanly");
        assert_eq!(parsed.objective_timings.voidgrubs_despawn_sec, 885);
        validate_knowledge_payload(&parsed).expect("legacy payload should validate");
    }

    #[test]
    fn hot_swap_anti_rollback_and_tampered_pack_fallback() {
        let temp_root = std::env::temp_dir().join(format!(
            "bj-pack-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&temp_root).expect("create temp pack dir");

        let signing_key = SigningKey::from_bytes(&[7_u8; 32]);
        let pub_bytes = signing_key.verifying_key().to_bytes();

        // 1. Fresh install falls back cleanly to embedded verified 16.23.1
        let initial =
            load_active_patch_pack_with_key(&temp_root, &pub_bytes).expect("initial load");
        assert_eq!(initial.source, "embedded");
        assert_eq!(
            initial.payload.objective_timings.dragon_first_spawn_sec,
            300
        );

        // 2. Valid newer hot-swapped pack updates dragonFirstSpawnSec from 300 -> 330
        let signed_hot = sign_test_envelope(&signing_key, "16.24.1", "2026-12-01T00:00:00Z", 330);
        let installed = install_signed_patch_pack_with_key(&temp_root, &signed_hot, &pub_bytes)
            .expect("install signed hot pack");
        assert_eq!(installed.source, "hot_swapped");
        assert_eq!(installed.patch, "16.24.1");
        assert_eq!(
            installed.payload.objective_timings.dragon_first_spawn_sec,
            330
        );

        // 3. Anti-rollback rejects older validly-signed pack (issuedAt < active)
        let older_signed = sign_test_envelope(&signing_key, "16.20.1", "2026-11-01T00:00:00Z", 300);
        assert!(install_signed_patch_pack_with_key(&temp_root, &older_signed, &pub_bytes).is_err());

        // 3b. Anti-rollback rejects equal-timestamp pack without strictly higher sequence
        let same_ts_replay =
            sign_test_envelope(&signing_key, "16.24.1", "2026-12-01T00:00:00Z", 315);
        assert!(
            install_signed_patch_pack_with_key(&temp_root, &same_ts_replay, &pub_bytes).is_err()
        );

        // 4. Attempting to install forged pack fails without clobbering disk
        let tampered_install = signed_hot.replace("330", "335");
        assert!(
            install_signed_patch_pack_with_key(&temp_root, &tampered_install, &pub_bytes).is_err()
        );
        let still_hot =
            load_active_patch_pack_with_key(&temp_root, &pub_bytes).expect("still intact");
        assert_eq!(still_hot.patch, "16.24.1");

        // 5. Direct on-disk tamper triggers clean fallback to verified embedded defaults
        fs::write(temp_root.join(ACTIVE_KNOWLEDGE_FILENAME), &tampered_install)
            .expect("write tampered disk pack");
        let recovered =
            load_active_patch_pack_with_key(&temp_root, &pub_bytes).expect("clean fallback");
        assert_eq!(recovered.source, "embedded_fallback");
        assert!(recovered.fallback_reason.is_some());
        assert_eq!(
            recovered.payload.objective_timings.dragon_first_spawn_sec,
            300
        );

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn length_prefixed_canonical_bytes_prevent_delimiter_field_shifting() {
        let signing_key = SigningKey::from_bytes(&[9_u8; 32]);
        let pub_bytes = signing_key.verifying_key().to_bytes();
        let valid_raw = sign_test_envelope(&signing_key, "16.23.1", "2026-11-27T00:00:00Z", 300);
        let mut shifted: SignedPackEnvelope =
            serde_json::from_str(&valid_raw).expect("parse envelope");
        shifted.patch = "16.23.1:2026-11-27T00".to_string();
        shifted.issued_at = "00:00Z".to_string();
        assert!(verify_envelope_with_key(&shifted, "knowledge", &pub_bytes).is_err());
    }

    #[test]
    fn validates_remote_pack_url_allowlist() {
        assert!(validate_remote_pack_url(REMOTE_PACK_MANIFEST_URL).is_ok());
        assert!(validate_remote_pack_url(
            "https://raw.githubusercontent.com/malikjannico/betterjungler/main/knowledge/16.24.1.json"
        )
        .is_ok());
        assert!(validate_remote_pack_url("http://raw.githubusercontent.com/foo/bar.json").is_err());
        assert!(validate_remote_pack_url(
            "https://github.com/malikjannico/betterjungler/releases/download/v2.2.0/latest.json"
        )
        .is_err());
        assert!(validate_remote_pack_url("https://evil.example.com/16.24.1.json").is_err());
        assert!(validate_remote_pack_url(
            "https://raw.githubusercontent.com/evil/repo/main/latest.json"
        )
        .is_err());
        assert!(validate_remote_pack_url(
            "https://user:pass@raw.githubusercontent.com/malikjannico/betterjungler/main/knowledge/latest.json"
        )
        .is_err());
    }

    #[test]
    fn checks_min_app_version_compatibility() {
        assert!(is_app_version_compatible("2.2.0", None));
        assert!(is_app_version_compatible("2.2.0", Some("2.2.0")));
        assert!(is_app_version_compatible("2.3.0", Some("2.2.0")));
        assert!(!is_app_version_compatible("2.1.0", Some("2.2.0")));
        assert!(!is_app_version_compatible("2.2.0", Some("3.0.0")));
        assert!(!is_app_version_compatible("2.2.0", Some("invalid")));
    }

    #[test]
    fn payload_round_trip_with_champion_overrides_and_legacy_16_23_1() {
        let with_overrides = serde_json::json!({
            "objectiveTimings": {
                "scuttleInitialSec": 175,
                "dragonFirstSpawnSec": 300,
                "dragonRespawnSec": 300,
                "elderRespawnSec": 360,
                "voidgrubsSpawnSec": 480,
                "voidgrubsDespawnSec": 885,
                "heraldSpawnSec": 900,
                "heraldDespawnSec": 1185,
                "baronSpawnSec": 1200,
                "baronRespawnSec": 360
            },
            "smiteThresholds": {
                "baseDamage": 600,
                "unleashedDamage": 1000,
                "primalDamage": 1400,
                "unleashedStacks": 20,
                "primalStacks": 35
            },
            "metaTierOverrides": [],
            "minAppVersion": "2.2.0",
            "removedItemIds": [6672],
            "itemRemap": { "3094": 3046 },
            "championOverrides": {
                "222": {
                    "coreItemIds": [3032, 3031],
                    "sampleSize": 420,
                    "notes": "Yun Tal rush on Patch 16.24"
                }
            },
            "unknownFutureField": { "enabled": true }
        });
        let mut parsed: KnowledgePackPayload =
            serde_json::from_value(with_overrides).expect("forward-compatible deserialize");
        assert_eq!(parsed.min_app_version.as_deref(), Some("2.2.0"));
        assert_eq!(parsed.removed_item_ids.as_deref(), Some(&[6672][..]));
        assert_eq!(
            parsed
                .item_remap
                .as_ref()
                .and_then(|m| m.get("3094"))
                .copied(),
            Some(3046)
        );
        assert!(parsed.champion_overrides.is_some());
        validate_knowledge_payload(&parsed).expect("payload with overrides validates");

        parsed.champion_overrides = Some(serde_json::json!({
            "222": { "coreItemIds": [3032], "sampleSize": 150 }
        }));
        assert!(validate_knowledge_payload(&parsed).is_err());

        parsed.champion_overrides = Some(serde_json::json!({
            "222": { "coreItemIds": [3032], "sampleSize": "400" }
        }));
        assert!(validate_knowledge_payload(&parsed).is_err());

        parsed.champion_overrides = Some(serde_json::json!({
            "222:BOTTOM": { "skillMaxOrder": ["Q", "W", "E"] }
        }));
        assert!(validate_knowledge_payload(&parsed).is_err());
    }

    #[test]
    fn verify_envelope_with_trusted_key_rotation_list() {
        let old_key = SigningKey::from_bytes(&[1_u8; 32]);
        let new_key = SigningKey::from_bytes(&[2_u8; 32]);
        let untrusted_key = SigningKey::from_bytes(&[3_u8; 32]);
        let trusted = [
            old_key.verifying_key().to_bytes(),
            new_key.verifying_key().to_bytes(),
        ];

        let signed_by_new = sign_test_envelope(&new_key, "16.25.1", "2026-12-01T00:00:00Z", 300);
        let (_, payload) = verify_and_decode_knowledge_pack_with_keys(&signed_by_new, &trusted)
            .expect("second key in rotation list verifies");
        assert_eq!(payload.objective_timings.dragon_first_spawn_sec, 300);

        let signed_by_untrusted =
            sign_test_envelope(&untrusted_key, "16.25.1", "2026-12-01T00:00:00Z", 300);
        assert!(
            verify_and_decode_knowledge_pack_with_keys(&signed_by_untrusted, &trusted).is_err()
        );

        let dir = std::env::temp_dir().join(format!(
            "bj_pack_rotation_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create pack temp dir");
        fs::write(dir.join(ACTIVE_KNOWLEDGE_FILENAME), &signed_by_new).expect("write rotated pack");
        let loaded = load_active_patch_pack_with_keys_and_hwm(&dir, &trusted, None)
            .expect("load rotated hot pack");
        assert_eq!(loaded.source, "hot_swapped");
        assert_eq!(loaded.patch, "16.25.1");

        // Oversized hot file must be rejected even if readable
        let huge = format!("{signed_by_new}{}", " ".repeat(MAX_PACK_BYTES));
        fs::write(dir.join(ACTIVE_KNOWLEDGE_FILENAME), huge).expect("write oversized pack");
        let fallback = load_active_patch_pack_with_keys_and_hwm(&dir, &trusted, None)
            .expect("fallback on oversized pack");
        assert_eq!(fallback.source, "embedded_fallback");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_far_future_issued_at_and_expired_packs() {
        let signing_key = SigningKey::from_bytes(&[11_u8; 32]);
        let pub_bytes = signing_key.verifying_key().to_bytes();
        let future_ts = (chrono::Utc::now() + chrono::Duration::hours(48)).to_rfc3339();
        let future_raw = sign_test_envelope(&signing_key, "16.26.1", &future_ts, 300);
        assert!(verify_and_decode_knowledge_pack_with_key(&future_raw, &pub_bytes).is_err());

        let dir = std::env::temp_dir().join(format!(
            "bj_pack_expiry_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).expect("create temp expiry dir");
        let expired_payload = serde_json::json!({
            "objectiveTimings": {
                "scuttleInitialSec": 175,
                "dragonFirstSpawnSec": 300,
                "dragonRespawnSec": 300,
                "elderRespawnSec": 360,
                "voidgrubsSpawnSec": 480,
                "voidgrubsDespawnSec": 885,
                "heraldSpawnSec": 900,
                "heraldDespawnSec": 1185,
                "baronSpawnSec": 1200,
                "baronRespawnSec": 360
            },
            "smiteThresholds": {
                "baseDamage": 600,
                "unleashedDamage": 1000,
                "primalDamage": 1400,
                "unleashedStacks": 20,
                "primalStacks": 35
            },
            "metaTierOverrides": [],
            "expiresAt": "2020-01-01T00:00:00Z"
        });
        let mut expired_env = SignedPackEnvelope {
            schema_version: 1,
            kind: "knowledge".to_string(),
            patch: "16.24.1".to_string(),
            issued_at: "2026-12-01T00:00:00Z".to_string(),
            payload_json: expired_payload.to_string(),
            signature_b64: String::new(),
        };
        let sig = signing_key.sign(&canonical_signing_bytes(&expired_env));
        expired_env.signature_b64 = BASE64.encode(sig.to_bytes());
        let expired_raw = serde_json::to_string(&expired_env).expect("serialize expired");

        assert!(install_signed_patch_pack_with_key(&dir, &expired_raw, &pub_bytes).is_err());
        fs::write(dir.join(ACTIVE_KNOWLEDGE_FILENAME), &expired_raw).expect("write expired");
        let loaded =
            load_active_patch_pack_with_key(&dir, &pub_bytes).expect("fallback on expired");
        assert_eq!(loaded.source, "embedded_fallback");
        assert!(loaded.fallback_reason.is_some());
        let _ = fs::remove_dir_all(&dir);
    }
}
