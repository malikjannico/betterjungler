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
    if let Ok(guard) = state.active_pack_cache.read() {
        if let Some(ref cached) = *guard {
            return Ok(cached.clone());
        }
    }
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let hwm =
            s.db.lock()
                .ok()
                .and_then(|conn| storage::load_patch_pack_hwm(&conn).ok().flatten());
        let status = patch_pack::load_active_patch_pack_with_hwm(&s.pack_dir, hwm.as_deref())?;
        if let Ok(conn) = s.db.lock() {
            let _ = storage::save_patch_pack_hwm(&conn, &status.issued_at);
        }
        if let Ok(mut guard) = s.active_pack_cache.write() {
            *guard = Some(status.clone());
        }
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
        let hwm =
            s.db.lock()
                .ok()
                .and_then(|conn| storage::load_patch_pack_hwm(&conn).ok().flatten());
        let installed = patch_pack::install_signed_patch_pack_with_hwm(
            &s.pack_dir,
            &envelope_json,
            hwm.as_deref(),
        )?;
        if let Ok(conn) = s.db.lock() {
            storage::save_patch_pack_hwm(&conn, &installed.issued_at)?;
        } else {
            return Err(AppError::Storage("DB lock unavailable".to_string()));
        }
        if let Ok(mut guard) = s.active_pack_cache.write() {
            *guard = Some(installed.clone());
        }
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
        Ok(s.db
            .lock()
            .ok()
            .and_then(|conn| storage::load_patch_pack_hwm(&conn).ok().flatten()))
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
        let _ = run_blocking(&shared, move |s| {
            if let Ok(conn) = s.db.lock() {
                let _ = storage::save_patch_pack_hwm(&conn, &status_save.issued_at);
            }
            if let Ok(mut guard) = s.active_pack_cache.write() {
                *guard = Some(status_save);
            }
            Ok(())
        })
        .await;
        emit_patch_pack_updated(&app, &result.status);
    }
    Ok(result)
}
