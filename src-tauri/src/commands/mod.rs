pub mod ai;
pub mod hud;
pub mod packs;
pub mod recording;
pub mod riot;
pub mod settings;

pub use ai::*;
pub use hud::*;
pub use packs::*;
pub use recording::*;
pub use riot::*;
pub use settings::*;

use std::sync::Arc;

use crate::error::{AppError, AppResult};
use crate::SharedState;

pub(crate) async fn run_blocking<F, T>(shared: &Arc<SharedState>, f: F) -> AppResult<T>
where
    F: FnOnce(&SharedState) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    let state_clone = Arc::clone(shared);
    tokio::task::spawn_blocking(move || f(&state_clone))
        .await
        .map_err(|e| AppError::Storage(format!("Background worker panicked: {e}")))?
}
