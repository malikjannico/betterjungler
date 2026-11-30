use reqwest::Client;
use serde_json::{json, Value};

use crate::lcu::assert_loopback_url;

const LIVE_CLIENT_URL: &str = "https://127.0.0.1:2999/liveclientdata/allgamedata";

#[derive(Debug, Clone)]
pub enum LiveClientPollResult {
    NotInGame,
    Loading,
    Active(Value),
}

pub fn is_completed_boot_item_id(id: i64) -> bool {
    matches!(
        id,
        3006 | 3008
            | 3009
            | 3010
            | 3013
            | 3020
            | 3047
            | 3111
            | 3117
            | 3158
            | 3168
            | 3170
            | 3171
            | 3172
            | 3173
            | 3174
            | 3175
            | 3176
    )
}

pub fn is_any_boot_item_id(id: i64) -> bool {
    matches!(id, 1001 | 2422) || is_completed_boot_item_id(id)
}

fn champion_base_movespeed(champion_name: &str, position: &str) -> f64 {
    let clean: String = champion_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    match clean.as_str() {
        "ashe" | "aphelios" | "caitlyn" | "corki" | "ezreal" | "jinx" | "missfortune"
        | "tristana" | "yunara" | "senna" => 325.0,
        "draven" | "jhin" | "kalista" | "kogmaw" | "smolder" | "twitch" | "varus" | "vayne"
        | "xayah" | "zeri" => 330.0,
        "kaisa" | "lucian" | "samira" | "sivir" => 335.0,
        "nilah" => 340.0,
        _ => {
            let pos = position.trim().to_ascii_uppercase();
            if pos == "BOTTOM" || pos == "BOT" || pos == "ADC" {
                330.0
            } else {
                345.0
            }
        }
    }
}

fn item_pct_ms_bonus(item_id: i64) -> f64 {
    match item_id {
        3046 => 0.10, // Phantom Dancer
        3086 | 6672 | 3087 | 3094 | 3085 | 6675 | 3142 | 6701 | 3100 | 3066 | 3181 => 0.04,
        _ => 0.0,
    }
}

fn item_flat_ms_bonus(item_id: i64) -> f64 {
    match item_id {
        3078 | 3142 => 20.0, // Trinity Force phage / Youmuu's out-of-combat passive
        _ => 0.0,
    }
}

fn resolve_self_player(payload: &Value) -> Option<&Value> {
    let active = payload.get("activePlayer")?;
    let all_players = payload.get("allPlayers")?.as_array()?;

    let active_riot_id = active
        .get("riotId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let g = active
                .get("riotIdGameName")
                .and_then(|v| v.as_str())?
                .trim();
            let t = active.get("riotIdTagLine").and_then(|v| v.as_str())?.trim();
            if !g.is_empty() && !t.is_empty() {
                Some(format!("{g}#{t}").to_ascii_lowercase())
            } else {
                None
            }
        });

    if let Some(ref target_id) = active_riot_id {
        if let Some(found) = all_players.iter().find(|p| {
            let p_riot_id = p
                .get("riotId")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let g = p.get("riotIdGameName").and_then(|v| v.as_str())?.trim();
                    let t = p.get("riotIdTagLine").and_then(|v| v.as_str())?.trim();
                    if !g.is_empty() && !t.is_empty() {
                        Some(format!("{g}#{t}").to_ascii_lowercase())
                    } else {
                        None
                    }
                });
            p_riot_id.as_deref() == Some(target_id.as_str())
        }) {
            return Some(found);
        }
    }

    let active_name = active
        .get("summonerName")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())?;

    all_players.iter().find(|p| {
        p.get("summonerName")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref()
            == Some(active_name.as_str())
    })
}

/// Tracks bought completed boots across Season 2026 Role Quest slot transitions.
///
/// Riot's Live Client Data API (`allgamedata`) only reports inventory slots `0..=6`; once the
/// Bot Lane Role Quest completes, League relocates boots into Slot 8 and omits them from `items[]`.
#[derive(Debug, Default, Clone)]
pub struct LiveBootTracker {
    seen_completed_boot: Option<(i64, String)>,
    sustained_ms_ticks: u8,
    inferred_by_ms: bool,
    last_game_time: f64,
}

impl LiveBootTracker {
    pub fn reset(&mut self) {
        self.seen_completed_boot = None;
        self.sustained_ms_ticks = 0;
        self.inferred_by_ms = false;
        self.last_game_time = 0.0;
    }

    pub fn observe_and_annotate(&mut self, payload: &mut Value) {
        let game_time = payload
            .pointer("/gameData/gameTime")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);

        // New match started (clock rewound significantly) -> clear prior latch
        if self.last_game_time > 0.0 && game_time + 15.0 < self.last_game_time {
            self.reset();
        }
        self.last_game_time = game_time;

        let Some(self_player) = resolve_self_player(payload) else {
            return;
        };
        let items = self_player
            .get("items")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        // Layer A: Directly visible completed boot in any returned slot -> latch for this match
        if let Some(boot) = items.iter().find(|item| {
            item.get("itemID")
                .and_then(|v| v.as_i64())
                .is_some_and(is_completed_boot_item_id)
        }) {
            let id = boot.get("itemID").and_then(|v| v.as_i64()).unwrap_or(3006);
            let name = boot
                .get("displayName")
                .and_then(|v| v.as_str())
                .unwrap_or("Completed Boots")
                .to_string();
            self.seen_completed_boot = Some((id, name));
            self.sustained_ms_ticks = 0;
            self.inferred_by_ms = false;
            return;
        }

        // Layer B: Sustained MoveSpeed inference when boots were bought post-quest (direct to Slot 8)
        let has_any_boot = items.iter().any(|item| {
            item.get("itemID")
                .and_then(|v| v.as_i64())
                .is_some_and(is_any_boot_item_id)
        });
        let champ_name = self_player
            .get("championName")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let position = self_player
            .get("position")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let current_hp = payload
            .pointer("/activePlayer/championStats/currentHealth")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let move_speed = payload
            .pointer("/activePlayer/championStats/moveSpeed")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);

        if self.seen_completed_boot.is_none()
            && !self.inferred_by_ms
            && !has_any_boot
            && game_time >= 120.0
            && current_hp > 0.0
            && !champ_name.eq_ignore_ascii_case("Cassiopeia")
        {
            let base_ms = champion_base_movespeed(champ_name, position);
            let mut flat_bonus = if champ_name.to_ascii_lowercase().contains("miss fortune") {
                95.0 // Strut passive OOC cushion
            } else {
                0.0
            };
            let mut pct_ms = 0.0;
            for item in &items {
                let id = item.get("itemID").and_then(|v| v.as_i64()).unwrap_or(0);
                flat_bonus += item_flat_ms_bonus(id);
                pct_ms += item_pct_ms_bonus(id);
            }
            let expected_no_boots_ms = (base_ms + flat_bonus) * (1.0 + pct_ms + 0.02);
            if move_speed >= expected_no_boots_ms + 32.0 {
                self.sustained_ms_ticks = self.sustained_ms_ticks.saturating_add(1);
                if self.sustained_ms_ticks >= 6 {
                    self.inferred_by_ms = true;
                }
            } else if move_speed < expected_no_boots_ms + 20.0 {
                self.sustained_ms_ticks = 0;
            }
        }

        if let Some((id, ref name)) = self.seen_completed_boot {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert(
                    "inferredOwnedBoot".to_string(),
                    json!({
                        "itemID": id,
                        "displayName": name,
                        "slot": 8,
                        "source": "latched"
                    }),
                );
            }
        } else if self.inferred_by_ms {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert(
                    "inferredOwnedBoot".to_string(),
                    json!({
                        "itemID": 3006,
                        "displayName": "Role Quest Boots",
                        "slot": 8,
                        "source": "moveSpeed"
                    }),
                );
            }
        }
    }
}

/// Polls Riot's official local Live Client Data API over loopback HTTPS.
/// Handles connection-refused and loading-screen states gracefully as a state machine.
pub async fn poll_live_client(client: &Client) -> LiveClientPollResult {
    let Ok(url) = assert_loopback_url(LIVE_CLIENT_URL) else {
        return LiveClientPollResult::NotInGame;
    };

    match client.get(url).send().await {
        Ok(res) if res.status().is_success() => {
            match crate::lcu::read_bounded_json::<Value>(res, crate::lcu::MAX_LOOPBACK_JSON_BYTES)
                .await
            {
                Ok(payload) => {
                    let game_time = payload
                        .pointer("/gameData/gameTime")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    if game_time <= 0.5 && payload.get("activePlayer").is_none() {
                        LiveClientPollResult::Loading
                    } else {
                        LiveClientPollResult::Active(payload)
                    }
                }
                Err(_) => LiveClientPollResult::Loading,
            }
        }
        Ok(res) if res.status().as_u16() == 404 => LiveClientPollResult::Loading,
        _ => LiveClientPollResult::NotInGame,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_payload(
        champ: &str,
        pos: &str,
        game_time: f64,
        move_speed: f64,
        items: Value,
    ) -> Value {
        json!({
            "activePlayer": {
                "summonerName": "PlayerOne#EUW",
                "riotId": "PlayerOne#EUW",
                "level": 13,
                "currentGold": 500.0,
                "championStats": {
                    "attackDamage": 180.0,
                    "abilityPower": 50.0,
                    "armor": 60.0,
                    "magicResist": 45.0,
                    "currentHealth": 1400.0,
                    "maxHealth": 1400.0,
                    "moveSpeed": move_speed
                }
            },
            "allPlayers": [
                {
                    "summonerName": "PlayerOne#EUW",
                    "riotId": "PlayerOne#EUW",
                    "championName": champ,
                    "position": pos,
                    "team": "ORDER",
                    "items": items
                }
            ],
            "gameData": {
                "gameMode": "CLASSIC",
                "gameTime": game_time
            }
        })
    }

    #[test]
    fn latches_completed_boots_when_role_quest_moves_them_to_slot_8() {
        let mut tracker = LiveBootTracker::default();
        let mut with_boots = sample_payload(
            "Kai'Sa",
            "BOTTOM",
            620.0,
            395.0,
            json!([
                { "itemID": 6672, "displayName": "Kraken Slayer", "slot": 0 },
                { "itemID": 3006, "displayName": "Berserker's Greaves", "slot": 1 }
            ]),
        );
        tracker.observe_and_annotate(&mut with_boots);
        assert!(with_boots.get("inferredOwnedBoot").is_none());

        // Role Quest completes -> slot 8 omitted by Riot Live Client API
        let mut post_quest = sample_payload(
            "Kai'Sa",
            "BOTTOM",
            1466.0,
            395.0,
            json!([
                { "itemID": 3124, "displayName": "Guinsoo's Rageblade", "slot": 0 },
                { "itemID": 6672, "displayName": "Kraken Slayer", "slot": 1 },
                { "itemID": 3302, "displayName": "Terminus", "slot": 2 }
            ]),
        );
        tracker.observe_and_annotate(&mut post_quest);
        assert_eq!(post_quest["inferredOwnedBoot"]["itemID"], 3006);
        assert_eq!(post_quest["inferredOwnedBoot"]["source"], "latched");

        // Next game rewinds clock -> latch resets cleanly
        let mut next_game = sample_payload("Jinx", "BOTTOM", 120.0, 325.0, json!([]));
        tracker.observe_and_annotate(&mut next_game);
        assert!(next_game.get("inferredOwnedBoot").is_none());
    }

    #[test]
    fn infers_slot8_boots_via_sustained_movespeed_without_false_positive_on_mf_or_burst() {
        let mut tracker = LiveBootTracker::default();
        let kaisa_items = json!([
            { "itemID": 3124, "slot": 0 },
            { "itemID": 6672, "slot": 1 }
        ]);

        // 3 ticks of high MS (temporary Homeguard / E) must NOT trigger inference
        for i in 0..3 {
            let mut p = sample_payload(
                "Kai'Sa",
                "BOTTOM",
                900.0 + f64::from(i) * 2.0,
                410.0,
                kaisa_items.clone(),
            );
            tracker.observe_and_annotate(&mut p);
            assert!(p.get("inferredOwnedBoot").is_none());
        }
        // Speed drops back to no-boots MS (348) -> counter resets
        let mut cooled = sample_payload("Kai'Sa", "BOTTOM", 908.0, 348.0, kaisa_items.clone());
        tracker.observe_and_annotate(&mut cooled);
        assert!(cooled.get("inferredOwnedBoot").is_none());

        // 6 sustained ticks at 395 MS (Kai'Sa with Kraken + Berserker's in hidden Slot 8) -> infers!
        for i in 0..6 {
            let mut p = sample_payload(
                "Kai'Sa",
                "BOTTOM",
                920.0 + f64::from(i) * 2.0,
                395.0,
                kaisa_items.clone(),
            );
            tracker.observe_and_annotate(&mut p);
            if i < 5 {
                assert!(p.get("inferredOwnedBoot").is_none());
            } else {
                assert_eq!(p["inferredOwnedBoot"]["source"], "moveSpeed");
            }
        }

        // Miss Fortune Strut out-of-combat (420 MS) without boots must NOT false-trigger
        let mut mf_tracker = LiveBootTracker::default();
        for i in 0..8 {
            let mut mf = sample_payload(
                "Miss Fortune",
                "BOTTOM",
                900.0 + f64::from(i) * 2.0,
                420.0,
                json!([{ "itemID": 3032, "slot": 0 }]),
            );
            mf_tracker.observe_and_annotate(&mut mf);
            assert!(mf.get("inferredOwnedBoot").is_none());
        }
    }
}
