use std::sync::Arc;

use tauri::State;

use crate::ai_coach;
use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::storage;
use crate::SharedState;

pub(crate) fn ensure_remote_ai_consent(provider: &str, accepted: bool) -> AppResult<()> {
    let norm = provider.trim().to_ascii_lowercase();
    if matches!(norm.as_str(), "" | "off" | "ollama") {
        return Ok(());
    }
    if !accepted {
        return Err(AppError::SecurityPolicy(
            "External AI telemetry disclosure must be accepted in Settings before using remote AI providers.".to_string(),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn save_ai_api_key(
    state: State<'_, Arc<SharedState>>,
    api_key: String,
    provider: Option<String>,
) -> AppResult<bool> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let target_provider = provider
            .filter(|p| !p.trim().is_empty())
            .unwrap_or_else(|| s.get_cached_settings().ai_coach.provider);
        let target_opt = if target_provider.trim().is_empty() || target_provider == "off" {
            None
        } else {
            Some(target_provider.as_str())
        };
        storage::save_ai_api_key_for_provider(target_opt, &api_key)?;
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
pub async fn generate_ai_debrief(
    state: State<'_, Arc<SharedState>>,
    context: String,
) -> AppResult<String> {
    let sanitized_context = ai_coach::sanitize_ai_context_json(&context)?;
    let shared = state.inner().clone();
    let (config, api_key) = run_blocking(&shared, |s| {
        let settings = s.get_cached_settings();
        ensure_remote_ai_consent(&settings.ai_coach.provider, settings.ai_disclosure_accepted)?;
        let config = settings.ai_coach;
        let key = storage::load_ai_api_key_for_provider(&config.provider).ok();
        Ok((config, key))
    })
    .await?;
    ai_coach::generate_ai_debrief(&state.ai_client, &config, api_key, &sanitized_context).await
}

#[tauri::command]
pub async fn test_ai_connection(
    state: State<'_, Arc<SharedState>>,
    provider: String,
    model: String,
    endpoint: String,
) -> AppResult<String> {
    let norm_provider = provider.trim().to_ascii_lowercase();
    let config = storage::AiCoachConfig {
        provider: norm_provider.clone(),
        model: model.trim().to_string(),
        endpoint: endpoint.trim().to_string(),
        ..Default::default()
    };
    let shared = state.inner().clone();
    let api_key = run_blocking(&shared, move |_s| {
        Ok(storage::load_ai_api_key_for_provider(&norm_provider).ok())
    })
    .await?;
    ai_coach::test_ai_connection(&state.ai_client, &config, api_key).await
}

#[tauri::command]
pub async fn list_ai_models(
    state: State<'_, Arc<SharedState>>,
    provider: String,
    endpoint: String,
) -> AppResult<Vec<String>> {
    let norm_provider = provider.trim().to_ascii_lowercase();
    let shared = state.inner().clone();
    let api_key = run_blocking(&shared, move |_s| {
        Ok(storage::load_ai_api_key_for_provider(&norm_provider).ok())
    })
    .await?;
    ai_coach::list_ai_models(&state.ai_client, &provider, api_key, &endpoint).await
}

#[tauri::command]
pub fn validate_ai_response(context: String, response: String) -> Vec<String> {
    match ai_coach::validate_grounded_ai_response(&context, &response) {
        Ok(()) => Vec::new(),
        Err(errs) => errs,
    }
}

#[tauri::command]
pub async fn submit_ai_feedback(
    state: State<'_, Arc<SharedState>>,
    match_id: String,
    provider: String,
    rating: String,
    note: String,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock();
        storage::insert_ai_feedback(&conn, &match_id, &provider, &rating, &note)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::ensure_remote_ai_consent;

    #[test]
    fn enforces_remote_ai_consent_while_exempting_ollama_and_off() {
        assert!(ensure_remote_ai_consent("gemini", false).is_err());
        assert!(ensure_remote_ai_consent("openai", false).is_err());
        assert!(ensure_remote_ai_consent("anthropic", false).is_err());
        assert!(ensure_remote_ai_consent("gemini", true).is_ok());
        assert!(ensure_remote_ai_consent("ollama", false).is_ok());
        assert!(ensure_remote_ai_consent("off", false).is_ok());
    }
}
