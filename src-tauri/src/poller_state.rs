use crate::lcu::SanitizedChampSelectSession;
use crate::live_client::LiveClientPollResult;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PollerRecordingAction {
    None,
    SyncOrStart(f64),
    Stop,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PollerPhaseTransition {
    pub phase: String,
    pub live_client_connected: bool,
    pub clear_live_game: bool,
    pub miss_streak_reset: bool,
    pub clear_champ_select: bool,
    pub recording_action: PollerRecordingAction,
}

pub fn is_terminal_post_game_flow(gameflow: &str) -> bool {
    matches!(
        gameflow,
        "WaitingForStats" | "PreEndOfGame" | "EndOfGame" | "Lobby" | "None"
    )
}

pub fn is_playable_live_match(
    payload: &serde_json::Value,
    lcu_connected: bool,
    gameflow_phase: &str,
) -> bool {
    let has_active_player = payload
        .pointer("/activePlayer/riotId")
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.trim().is_empty())
        || payload
            .pointer("/activePlayer/summonerName")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty());
    if !has_active_player {
        return false;
    }
    !lcu_connected || matches!(gameflow_phase, "InProgress" | "Reconnect")
}

pub fn should_poll_live_client(
    lcu_connected: bool,
    gameflow_phase: &str,
    was_in_game: bool,
) -> bool {
    if !lcu_connected || was_in_game {
        return true;
    }
    !matches!(
        gameflow_phase,
        "ChampSelect"
            | "Lobby"
            | "Matchmaking"
            | "ReadyCheck"
            | "None"
            | "PreEndOfGame"
            | "EndOfGame"
            | "WaitingForStats"
    )
}

pub fn poll_interval_ms(phase: &str, gameflow_phase: &str, lcu_connected: bool) -> u64 {
    if phase == "champ_select" || gameflow_phase == "ChampSelect" {
        500
    } else if phase == "idle" && !lcu_connected {
        5000
    } else {
        1800
    }
}

#[derive(Debug, Default)]
pub struct PollerStateMachine {
    pub post_game_latch_ticks: u8,
    pub rec_attempted_for_match: bool,
    pub last_queue_is_ranked: Option<bool>,
}

impl PollerStateMachine {
    #[allow(clippy::too_many_arguments)]
    pub fn evaluate_transition(
        &mut self,
        prev_phase: &str,
        lcu_connected: bool,
        gameflow_phase: &str,
        has_champ_select: Option<&SanitizedChampSelectSession>,
        live_result: &LiveClientPollResult,
        next_misses: u8,
        rec_enabled: bool,
        rec_has_active_session: bool,
    ) -> PollerPhaseTransition {
        match live_result {
            LiveClientPollResult::Active(payload) => {
                self.post_game_latch_ticks = 0;
                let playable = is_playable_live_match(payload, lcu_connected, gameflow_phase);
                if !playable {
                    return PollerPhaseTransition {
                        phase: "spectating".to_string(),
                        live_client_connected: true,
                        clear_live_game: true,
                        miss_streak_reset: true,
                        clear_champ_select: false,
                        recording_action: PollerRecordingAction::Stop,
                    };
                }
                let game_time = payload
                    .pointer("/gameData/gameTime")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let recording_action = if !rec_enabled && rec_has_active_session {
                    PollerRecordingAction::Stop
                } else if rec_enabled && game_time >= 1.0 {
                    PollerRecordingAction::SyncOrStart(game_time)
                } else {
                    PollerRecordingAction::None
                };

                PollerPhaseTransition {
                    phase: "in_game".to_string(),
                    live_client_connected: true,
                    clear_live_game: false,
                    miss_streak_reset: true,
                    clear_champ_select: false,
                    recording_action,
                }
            }
            LiveClientPollResult::Loading => {
                if prev_phase == "in_game"
                    && next_misses < 3
                    && !is_terminal_post_game_flow(gameflow_phase)
                {
                    return PollerPhaseTransition {
                        phase: "in_game".to_string(),
                        live_client_connected: false,
                        clear_live_game: false,
                        miss_streak_reset: false,
                        clear_champ_select: false,
                        recording_action: PollerRecordingAction::None,
                    };
                }
                self.post_game_latch_ticks = 0;
                self.rec_attempted_for_match = false;
                PollerPhaseTransition {
                    phase: "loading".to_string(),
                    live_client_connected: true,
                    clear_live_game: true,
                    miss_streak_reset: true,
                    clear_champ_select: false,
                    recording_action: PollerRecordingAction::None,
                }
            }
            LiveClientPollResult::NotInGame => {
                let was_in_game = prev_phase == "in_game";
                let should_keep_in_game =
                    was_in_game && next_misses < 3 && !is_terminal_post_game_flow(gameflow_phase);

                if should_keep_in_game {
                    return PollerPhaseTransition {
                        phase: "in_game".to_string(),
                        live_client_connected: false,
                        clear_live_game: false,
                        miss_streak_reset: false,
                        clear_champ_select: false,
                        recording_action: PollerRecordingAction::None,
                    };
                }

                self.rec_attempted_for_match = false;
                if let Some(cs) = has_champ_select {
                    self.post_game_latch_ticks = 0;
                    self.last_queue_is_ranked = Some(cs.is_ranked_solo_duo);
                    PollerPhaseTransition {
                        phase: "champ_select".to_string(),
                        live_client_connected: false,
                        clear_live_game: true,
                        miss_streak_reset: false,
                        clear_champ_select: false,
                        recording_action: PollerRecordingAction::Stop,
                    }
                } else {
                    let phase = if was_in_game
                        || matches!(
                            gameflow_phase,
                            "EndOfGame" | "PreEndOfGame" | "WaitingForStats"
                        ) {
                        self.post_game_latch_ticks = 10;
                        "post_game".to_string()
                    } else if self.post_game_latch_ticks > 0 {
                        self.post_game_latch_ticks -= 1;
                        "post_game".to_string()
                    } else {
                        if matches!(
                            gameflow_phase,
                            "None" | "Lobby" | "EndOfGame" | "PreEndOfGame" | "WaitingForStats"
                        ) {
                            self.last_queue_is_ranked = None;
                        }
                        "idle".to_string()
                    };
                    PollerPhaseTransition {
                        phase,
                        live_client_connected: false,
                        clear_live_game: true,
                        miss_streak_reset: false,
                        clear_champ_select: true,
                        recording_action: PollerRecordingAction::Stop,
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debounces_transient_live_misses_and_latches_post_game() {
        let mut sm = PollerStateMachine::default();
        let tr_miss1 = sm.evaluate_transition(
            "in_game",
            true,
            "InProgress",
            None,
            &LiveClientPollResult::NotInGame,
            1,
            false,
            false,
        );
        assert_eq!(tr_miss1.phase, "in_game");
        assert!(!tr_miss1.clear_live_game);

        let tr_terminal = sm.evaluate_transition(
            "in_game",
            true,
            "EndOfGame",
            None,
            &LiveClientPollResult::NotInGame,
            1,
            false,
            false,
        );
        assert_eq!(tr_terminal.phase, "post_game");
        assert!(tr_terminal.clear_live_game);
        assert_eq!(sm.post_game_latch_ticks, 10);

        sm.rec_attempted_for_match = true;
        let tr_loading_glitch = sm.evaluate_transition(
            "in_game",
            true,
            "InProgress",
            None,
            &LiveClientPollResult::Loading,
            1,
            false,
            false,
        );
        assert_eq!(tr_loading_glitch.phase, "in_game");
        assert!(!tr_loading_glitch.clear_live_game);
        assert!(sm.rec_attempted_for_match);
    }
}
