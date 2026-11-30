use std::collections::HashMap;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::commands::run_blocking;
use crate::error::{AppError, AppResult};
use crate::overlay;
use crate::storage::{self, HudWidgetLayout, UserSettings};
use crate::SharedState;

pub(crate) fn persist_current_hud_position(
    app: &AppHandle,
    shared: &SharedState,
) -> AppResult<(i32, i32)> {
    let hud_window = app
        .get_webview_window("hud")
        .ok_or_else(|| AppError::Overlay("Dedicated HUD window not found".to_string()))?;
    let pos = hud_window
        .outer_position()
        .map_err(|e| AppError::Overlay(e.to_string()))?;
    let size = hud_window
        .outer_size()
        .map_err(|e| AppError::Overlay(e.to_string()))?;
    let monitors: Vec<(i32, i32, u32, u32)> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let mp = m.position();
            let ms = m.size();
            (mp.x, mp.y, ms.width, ms.height)
        })
        .collect();
    let (cx, cy) = overlay::clamp_custom_hud_pos(pos.x, pos.y, size.width, size.height, &monitors)
        .unwrap_or((pos.x, pos.y));
    {
        let conn = shared
            .db
            .lock()
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_x = Some(cx);
        settings.hud_y = Some(cy);
        storage::save_settings(&conn, &settings)?;
        shared.update_settings_cache(&settings);
    }
    shared
        .overlay
        .set_custom_position(Some(app), Some(cx), Some(cy), false);
    Ok((cx, cy))
}

pub(crate) fn apply_hud_lock_state(
    app: &AppHandle,
    shared: &SharedState,
    locked: bool,
) -> AppResult<()> {
    {
        let conn = shared
            .db
            .lock()
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_locked = locked;
        storage::save_settings(&conn, &settings)?;
        shared.update_settings_cache(&settings);
    }
    shared.overlay.set_hud_locked(app, locked)
}

#[tauri::command]
pub fn set_overlay_mode(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    mode: String,
) -> AppResult<()> {
    let compact = mode == "compact";
    state.overlay.set_mode(&app, compact)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn update_overlay_preferences(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    hud_corner: String,
    overlay_hotkey: String,
    hud_opacity: Option<u8>,
    hud_scale: Option<u16>,
    hud_monitor: Option<String>,
    minimap_side: Option<String>,
    bookmark_hotkey: Option<String>,
) -> AppResult<()> {
    let existing_hotkey = state.get_cached_settings().overlay_hotkey;
    let existing_bookmark_hotkey = state.get_cached_settings().bookmark_hotkey;
    let active_hotkey = state.overlay.active_hotkey();
    let hotkey_changed = active_hotkey.as_deref() != Some(overlay_hotkey.trim());
    if hotkey_changed {
        state.overlay.rebind_hotkey(&app, &overlay_hotkey)?;
    }

    let trimmed_bookmark = bookmark_hotkey
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let bookmark_changed = trimmed_bookmark
        .as_deref()
        .is_some_and(|bm| state.overlay.active_bookmark_hotkey().as_deref() != Some(bm));
    if let Some(ref bm) = trimmed_bookmark {
        if bookmark_changed {
            let shared_bm = Arc::clone(state.inner());
            state.overlay.rebind_bookmark_hotkey(
                &app,
                bm,
                Arc::new(move |handle| {
                    crate::commands::recording::trigger_live_bookmark(
                        handle, &shared_bm, None, None,
                    );
                }),
            )?;
        }
    }

    let shared = state.inner().clone();
    let overlay_hotkey_clone = overlay_hotkey.clone();
    let bookmark_hotkey_clone = trimmed_bookmark.clone();
    let save_res = run_blocking(&shared, move |s| -> AppResult<UserSettings> {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_corner = hud_corner;
        settings.overlay_hotkey = overlay_hotkey_clone;
        if let Some(bm) = bookmark_hotkey_clone {
            settings.bookmark_hotkey = bm;
        }
        if let Some(op) = hud_opacity {
            settings.hud_opacity = op.clamp(70, 100);
        }
        if let Some(sc) = hud_scale {
            settings.hud_scale = overlay::normalize_hud_scale(sc);
        }
        if let Some(mon) = hud_monitor {
            settings.hud_monitor = mon;
        }
        if let Some(side) = minimap_side {
            settings.minimap_side = side;
        }
        storage::save_settings(&conn, &settings)?;
        s.update_settings_cache(&settings);
        Ok(settings)
    })
    .await;

    let saved = match save_res {
        Ok(s) => s,
        Err(err) => {
            if hotkey_changed {
                let _ = state.overlay.rebind_hotkey(&app, &existing_hotkey);
            }
            if bookmark_changed {
                let shared_rb = Arc::clone(state.inner());
                let _ = state.overlay.rebind_bookmark_hotkey(
                    &app,
                    &existing_bookmark_hotkey,
                    Arc::new(move |handle| {
                        crate::commands::recording::trigger_live_bookmark(
                            handle, &shared_rb, None, None,
                        );
                    }),
                );
            }
            return Err(err);
        }
    };

    state.overlay.apply_preferences(
        Some(&app),
        &saved.hud_corner,
        &saved.overlay_hotkey,
        Some(&saved.bookmark_hotkey),
        saved.hud_opacity,
        saved.hud_scale,
        &saved.hud_monitor,
        &saved.minimap_side,
    );
    Ok(())
}

#[tauri::command]
pub async fn set_hud_locked(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    locked: bool,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_locked = locked;
        storage::save_settings(&conn, &settings)?;
        s.update_settings_cache(&settings);
        Ok(())
    })
    .await?;
    state.overlay.set_hud_locked(&app, locked)
}

#[tauri::command]
pub async fn save_hud_position(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
) -> AppResult<(i32, i32)> {
    persist_current_hud_position(&app, &state)
}

#[tauri::command]
pub async fn reset_hud_position(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
) -> AppResult<()> {
    let shared = state.inner().clone();
    run_blocking(&shared, |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_x = None;
        settings.hud_y = None;
        storage::save_settings(&conn, &settings)?;
        s.update_settings_cache(&settings);
        Ok(())
    })
    .await?;
    state
        .overlay
        .set_custom_position(Some(&app), None, None, true);
    Ok(())
}

#[tauri::command]
pub async fn save_hud_widgets(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    widgets: HashMap<String, HudWidgetLayout>,
) -> AppResult<HashMap<String, HudWidgetLayout>> {
    let clean = storage::sanitize_hud_widgets(widgets);
    let clean_save = clean.clone();
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_widgets = clean_save;
        storage::save_settings(&conn, &settings)?;
        s.update_settings_cache(&settings);
        Ok(())
    })
    .await?;
    state.overlay.set_hud_widgets(Some(&app), clean.clone());
    Ok(clean)
}

#[tauri::command]
pub async fn reset_hud_widgets(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
) -> AppResult<HashMap<String, HudWidgetLayout>> {
    let defaults = storage::default_hud_widgets();
    let defaults_save = defaults.clone();
    let shared = state.inner().clone();
    run_blocking(&shared, move |s| {
        let conn = s.db.lock().map_err(|e| AppError::Storage(e.to_string()))?;
        let mut settings = storage::load_settings(&conn).unwrap_or_default();
        settings.hud_widgets = defaults_save;
        storage::save_settings(&conn, &settings)?;
        s.update_settings_cache(&settings);
        Ok(())
    })
    .await?;
    state.overlay.set_hud_widgets(Some(&app), defaults.clone());
    Ok(defaults)
}
