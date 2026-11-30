use serde::ser::SerializeStruct;
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Storage error: {0}")]
    Storage(String),

    #[error("Credential error: {0}")]
    Credential(String),

    #[error("League Client (LCU) error: {0}")]
    Lcu(String),

    #[error("Riot API error: {0}")]
    RiotApi(String),

    #[error("Riot API request failed (HTTP {status}){detail}")]
    RiotHttp { status: u16, detail: String },

    #[error("{0}")]
    Unauthorized(String),

    #[error("Riot API rate limit hit (429). Retry after {retry_after_secs}s.")]
    RateLimited { retry_after_secs: u64 },

    #[error("AI Coach error: {0}")]
    AiCoach(String),

    #[error("Security policy violation: {0}")]
    SecurityPolicy(String),

    #[error("Overlay error: {0}")]
    Overlay(String),

    #[error("Updater error: {0}")]
    Updater(String),

    #[error("Recorder error: {0}")]
    Recorder(String),

    #[error("Replay API error: {0}")]
    ReplayApi(String),

    #[error("Patch pack error: {0}")]
    PatchPack(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Storage(_) => "STORAGE_ERROR",
            AppError::Credential(_) => "CREDENTIAL_ERROR",
            AppError::Lcu(_) => "LCU_ERROR",
            AppError::RiotApi(_) => "RIOT_API_ERROR",
            AppError::RiotHttp { .. } => "RIOT_HTTP_ERROR",
            AppError::Unauthorized(_) => "UNAUTHORIZED",
            AppError::RateLimited { .. } => "RATE_LIMITED",
            AppError::AiCoach(_) => "AI_COACH_ERROR",
            AppError::SecurityPolicy(_) => "SECURITY_POLICY",
            AppError::Overlay(_) => "OVERLAY_ERROR",
            AppError::Updater(_) => "UPDATER_ERROR",
            AppError::Recorder(_) => "RECORDER_ERROR",
            AppError::ReplayApi(_) => "REPLAY_API_ERROR",
            AppError::PatchPack(_) => "PATCH_PACK_ERROR",
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            AppError::RateLimited { .. }
                | AppError::RiotApi(_)
                | AppError::RiotHttp {
                    status: 500..=599,
                    ..
                }
        )
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let mut st = serializer.serialize_struct("AppError", 3)?;
        st.serialize_field("code", self.code())?;
        st.serialize_field("message", &self.to_string())?;
        st.serialize_field("retryable", &self.retryable())?;
        st.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
