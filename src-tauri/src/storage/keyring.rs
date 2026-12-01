use crate::error::{AppError, AppResult};
use keyring::Entry;

pub(crate) const KEYRING_SERVICE: &str = "betterjungler";
pub(crate) const KEYRING_USER: &str = "riot_api_key";
pub(crate) const KEYRING_PROXY_TOKEN_USER: &str = "riot_proxy_bearer_token";
pub(crate) const KEYRING_AI_USER: &str = "ai_api_key";
pub(crate) const KEYRING_AI_GEMINI_USER: &str = "ai_api_key_gemini";
pub(crate) const KEYRING_AI_OPENAI_USER: &str = "ai_api_key_openai";
pub(crate) const KEYRING_AI_ANTHROPIC_USER: &str = "ai_api_key_anthropic";

pub fn sanitize_riot_api_key(raw: &str) -> AppResult<String> {
    let cleaned: String = raw
        .chars()
        .filter(|&c| {
            !c.is_whitespace()
                && !c.is_control()
                && !matches!(c, '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}')
        })
        .collect();
    if cleaned.is_empty() {
        return Err(AppError::Credential("API key cannot be empty".to_string()));
    }
    if !cleaned.bytes().all(|b| (0x21..=0x7E).contains(&b)) {
        return Err(AppError::Credential(
            "Riot API key must contain printable ASCII characters only".to_string(),
        ));
    }
    if !cleaned.starts_with("RGAPI-") || cleaned.len() < 16 {
        return Err(AppError::Credential(
            "Invalid Riot API key format (expected RGAPI-...)".to_string(),
        ));
    }
    Ok(cleaned)
}

pub fn save_riot_api_key(api_key: &str) -> AppResult<()> {
    let cleaned = sanitize_riot_api_key(api_key)?;
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    entry
        .set_password(&cleaned)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    Ok(())
}

pub fn load_riot_api_key() -> AppResult<String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    let raw = entry
        .get_password()
        .map_err(|e| AppError::Credential(format!("No Riot API key configured: {e}")))?;
    sanitize_riot_api_key(&raw)
}

pub fn has_riot_api_key() -> bool {
    Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .and_then(|e| e.get_password())
        .map(|k| sanitize_riot_api_key(&k).is_ok())
        .unwrap_or(false)
}

pub fn save_riot_proxy_token(token: &str) -> AppResult<bool> {
    let cleaned = token.trim();
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_PROXY_TOKEN_USER)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    if cleaned.is_empty() {
        let _ = entry.delete_credential();
        return Ok(false);
    }
    if cleaned.len() > 512
        || !cleaned.is_ascii()
        || cleaned.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(AppError::Credential(
            "Proxy Bearer token must be 1-512 non-whitespace ASCII characters".to_string(),
        ));
    }
    entry
        .set_password(cleaned)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    Ok(true)
}

pub fn load_riot_proxy_token() -> Option<String> {
    Entry::new(KEYRING_SERVICE, KEYRING_PROXY_TOKEN_USER)
        .and_then(|e| e.get_password())
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s.len() <= 512)
}

pub fn has_riot_proxy_token() -> bool {
    load_riot_proxy_token().is_some()
}

fn keyring_ai_account_for_provider(provider: &str) -> Option<&'static str> {
    match provider.trim().to_ascii_lowercase().as_str() {
        "gemini" => Some(KEYRING_AI_GEMINI_USER),
        "openai" => Some(KEYRING_AI_OPENAI_USER),
        "anthropic" => Some(KEYRING_AI_ANTHROPIC_USER),
        _ => None,
    }
}

fn legacy_ai_key_matches_provider(provider: &str, key: &str) -> bool {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return false;
    }
    match provider.trim().to_ascii_lowercase().as_str() {
        "gemini" => trimmed.starts_with("AIza"),
        "openai" => trimmed.starts_with("sk-") && !trimmed.starts_with("sk-ant-"),
        "anthropic" => trimmed.starts_with("sk-ant-"),
        _ => true,
    }
}

pub fn save_ai_api_key_for_provider(provider: Option<&str>, api_key: &str) -> AppResult<()> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err(AppError::Credential(
            "AI API key cannot be empty".to_string(),
        ));
    }
    if trimmed.len() > 512
        || !trimmed.is_ascii()
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(AppError::Credential(
            "AI API key must be 1-512 printable non-whitespace ASCII characters".to_string(),
        ));
    }
    let account = provider
        .and_then(keyring_ai_account_for_provider)
        .unwrap_or(KEYRING_AI_USER);
    let entry =
        Entry::new(KEYRING_SERVICE, account).map_err(|e| AppError::Credential(e.to_string()))?;
    entry
        .set_password(trimmed)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    Ok(())
}

pub fn load_ai_api_key_for_provider(provider: &str) -> AppResult<String> {
    if let Some(account) = keyring_ai_account_for_provider(provider) {
        if let Ok(entry) = Entry::new(KEYRING_SERVICE, account) {
            if let Ok(pwd) = entry.get_password() {
                if !pwd.trim().is_empty() {
                    return Ok(pwd);
                }
            }
        }
        if let Ok(legacy_entry) = Entry::new(KEYRING_SERVICE, KEYRING_AI_USER) {
            if let Ok(pwd) = legacy_entry.get_password() {
                if legacy_ai_key_matches_provider(provider, &pwd) {
                    return Ok(pwd);
                }
            }
        }
        return Err(AppError::Credential(format!(
            "No AI API key configured for provider '{provider}'"
        )));
    }
    load_ai_api_key()
}

pub fn has_ai_api_key_for_provider(provider: &str) -> bool {
    if let Some(account) = keyring_ai_account_for_provider(provider) {
        if Entry::new(KEYRING_SERVICE, account)
            .and_then(|e| e.get_password())
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
        {
            return true;
        }
        return Entry::new(KEYRING_SERVICE, KEYRING_AI_USER)
            .and_then(|e| e.get_password())
            .map(|k| legacy_ai_key_matches_provider(provider, &k))
            .unwrap_or(false);
    }
    has_ai_api_key()
}

pub fn load_ai_api_key() -> AppResult<String> {
    let entry = Entry::new(KEYRING_SERVICE, KEYRING_AI_USER)
        .map_err(|e| AppError::Credential(e.to_string()))?;
    entry
        .get_password()
        .map_err(|e| AppError::Credential(format!("No AI API key configured: {e}")))
}

pub fn has_ai_api_key() -> bool {
    Entry::new(KEYRING_SERVICE, KEYRING_AI_USER)
        .and_then(|e| e.get_password())
        .map(|k| !k.trim().is_empty())
        .unwrap_or(false)
        || Entry::new(KEYRING_SERVICE, KEYRING_AI_GEMINI_USER)
            .and_then(|e| e.get_password())
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
        || Entry::new(KEYRING_SERVICE, KEYRING_AI_OPENAI_USER)
            .and_then(|e| e.get_password())
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
        || Entry::new(KEYRING_SERVICE, KEYRING_AI_ANTHROPIC_USER)
            .and_then(|e| e.get_password())
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
}

pub fn delete_all_keyring_secrets() -> Vec<String> {
    let mut errors = Vec::new();
    for account in [
        KEYRING_USER,
        KEYRING_PROXY_TOKEN_USER,
        KEYRING_AI_USER,
        KEYRING_AI_GEMINI_USER,
        KEYRING_AI_OPENAI_USER,
        KEYRING_AI_ANTHROPIC_USER,
    ] {
        match Entry::new(KEYRING_SERVICE, account) {
            Ok(entry) => {
                if let Err(err) = entry.delete_credential() {
                    if !matches!(err, keyring::Error::NoEntry) {
                        errors.push(format!("{account}: {err}"));
                    }
                }
            }
            Err(err) => errors.push(format!("{account}: {err}")),
        }
    }
    errors
}
