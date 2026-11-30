use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::{patch_pack, storage, SharedState};

fn emit_patch_pack_updated(app: &AppHandle, status: &patch_pack::ActivePatchPackStatus) {
    let _ = app.emit_to("main", "patch-pack-updated", status);
    let _ = app.emit_to("hud", "patch-pack-updated", status);
}

#[tauri::command]
pub async fn get_active_patch_pack(
    state: State<'_, Arc<SharedState>>,
) -> AppResult<patch_pack::ActivePatchPackStatus> {
    if let Some(ref cached) = *state.active_pack_cache.read() {
        return Ok(cached.clone());
    }
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s.db.lock();
        let hwm = storage::load_patch_pack_hwm(&conn)?;
        let status = patch_pack::load_active_patch_pack_with_hwm(&s.pack_dir, hwm.as_deref())?;
        storage::save_patch_pack_hwm(&conn, &status.issued_at)?;
        *s.active_pack_cache.write() = Some(status.clone());
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn install_signed_patch_pack(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    envelope_json: String,
) -> AppResult<patch_pack::ActivePatchPackStatus> {
    let shared = state.inner().clone();
    let status = run_blocking(&shared, move |s| {
        // Hold a single DB lock across HWM read -> verify/install -> HWM save to prevent TOCTOU races.
        let conn = s.db.lock();
        let hwm = storage::load_patch_pack_hwm(&conn)?;
        let installed = patch_pack::install_signed_patch_pack_with_hwm(
            &s.pack_dir,
            &envelope_json,
            hwm.as_deref(),
        )?;
        storage::save_patch_pack_hwm(&conn, &installed.issued_at)?;
        *s.active_pack_cache.write() = Some(installed.clone());
        Ok(installed)
    })
    .await?;
    emit_patch_pack_updated(&app, &status);
    Ok(status)
}

#[tauri::command]
pub async fn check_and_update_patch_pack(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
) -> AppResult<patch_pack::RemotePatchPackSyncResult> {
    let shared = state.inner().clone();
    let hwm = run_blocking(&shared, |s| {
        let conn = s.db.lock();
        storage::load_patch_pack_hwm(&conn)
    })
    .await?;

    let result = patch_pack::fetch_and_install_remote_patch_pack(
        &state.riot_web_client,
        &state.pack_dir,
        patch_pack::REMOTE_PACK_MANIFEST_URL,
        env!("CARGO_PKG_VERSION"),
        hwm.as_deref(),
    )
    .await?;

    if result.updated {
        let status_save = result.status.clone();
        let persisted = run_blocking(&shared, move |s| {
            let conn = s.db.lock();
            let current_hwm = storage::load_patch_pack_hwm(&conn)?;
            if let Some(ref cur) = current_hwm {
                // Re-check HWM atomically under the write lock before advancing HWM/cache.
                let cur_dt = chrono::DateTime::parse_from_rfc3339(cur.trim()).map_err(|_| {
                    AppError::SecurityPolicy("Stored patch pack HWM is invalid".to_string())
                })?;
                let new_dt = chrono::DateTime::parse_from_rfc3339(status_save.issued_at.trim())
                    .map_err(|_| {
                        AppError::SecurityPolicy(
                            "Fetched patch pack issuedAt is invalid".to_string(),
                        )
                    })?;
                if new_dt <= cur_dt {
                    return Err(AppError::SecurityPolicy(
                        "Concurrent patch pack update already advanced HWM".to_string(),
                    ));
                }
            }
            storage::save_patch_pack_hwm(&conn, &status_save.issued_at)?;
            *s.active_pack_cache.write() = Some(status_save.clone());
            Ok(status_save)
        })
        .await?;
        emit_patch_pack_updated(&app, &persisted);
    }
    Ok(result)
}
