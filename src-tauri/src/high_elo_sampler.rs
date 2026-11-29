use std::collections::{HashMap, HashSet};
use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::rate_limiter::RiotRateLimiter;
use crate::riot_api::{
    parse_platform, riot_get_json, urlencoding_segment, validate_match_id, RiotAuth,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighEloChampStat {
    pub champion_id: i64,
    pub games: usize,
    pub wins: usize,
    pub win_rate: f64,
    pub top_item_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_boot_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_keystone_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_secondary_style_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub top_spell_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighEloMetaSnapshot {
    pub patch: String,
    pub region: String,
    pub sample_matches: usize,
    pub updated_at: String,
    pub champions: Vec<HighEloChampStat>,
    #[serde(default)]
    pub bottom_champions: Vec<HighEloChampStat>,
}

#[derive(Deserialize)]
struct ChallengerEntry {
    puuid: Option<String>,
}

#[derive(Deserialize)]
struct ChallengerLeagueDto {
    entries: Vec<ChallengerEntry>,
}

#[derive(Default)]
struct ChampAgg {
    games: usize,
    wins: usize,
    item_counts: HashMap<i64, usize>,
    boot_counts: HashMap<i64, usize>,
    keystone_counts: HashMap<i64, usize>,
    secondary_style_counts: HashMap<i64, usize>,
    spell_pair_counts: HashMap<(i64, i64), usize>,
}

fn is_completed_boot_id(item_id: i64) -> bool {
    matches!(
        item_id,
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

fn is_excluded_non_core_item(item_id: i64) -> bool {
    // Exclude trinkets (3340/3363/3364), consumables/wards (2003..2140), starter items & jungle pets, tier-1 boots
    matches!(
        item_id,
        1001 | 1054
            | 1055
            | 1056
            | 1082
            | 1083
            | 1101
            | 1102
            | 1103
            | 2003
            | 2031
            | 2033
            | 2055
            | 2138
            | 2139
            | 2140
            | 3340
            | 3363
            | 3364
    )
}

pub fn patch_major_minor(patch: &str) -> Option<String> {
    let mut parts = patch.trim().split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    Some(format!("{major}.{minor}"))
}

/// Strips PUUIDs, Riot IDs, summoner names, and unrelated participant telemetry before SQLite storage.
pub fn minify_match_sample(match_json: &Value) -> Value {
    let game_version = match_json["info"]["gameVersion"]
        .as_str()
        .unwrap_or_default();
    let slim_participants: Vec<Value> = match_json["info"]["participants"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .map(|p| {
                    serde_json::json!({
                        "teamPosition": p["teamPosition"],
                        "championId": p["championId"],
                        "win": p["win"],
                        "item0": p["item0"],
                        "item1": p["item1"],
                        "item2": p["item2"],
                        "item3": p["item3"],
                        "item4": p["item4"],
                        "item5": p["item5"],
                        "summoner1Id": p["summoner1Id"],
                        "summoner2Id": p["summoner2Id"],
                        "perks": {
                            "styles": p["perks"]["styles"]
                        }
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    serde_json::json!({
        "info": {
            "gameVersion": game_version,
            "participants": slim_participants
        }
    })
}

fn top_key_by_count<K: Copy + Eq + std::hash::Hash + Ord>(counts: &HashMap<K, usize>) -> Option<K> {
    counts
        .iter()
        .max_by(|(k_a, c_a), (k_b, c_b)| c_a.cmp(c_b).then_with(|| k_b.cmp(k_a)))
        .map(|(&k, _)| k)
}

fn aggregate_role_list(filtered_matches: &[&Value], wanted_pos: &str) -> Vec<HighEloChampStat> {
    let mut agg: HashMap<i64, ChampAgg> = HashMap::new();

    for match_json in filtered_matches {
        if let Some(participants) = match_json["info"]["participants"].as_array() {
            for p in participants {
                if p["teamPosition"].as_str() != Some(wanted_pos) {
                    continue;
                }
                let champ_id = p["championId"].as_i64().unwrap_or(0);
                if champ_id <= 0 {
                    continue;
                }
                let win = p["win"].as_bool().unwrap_or(false);
                let entry = agg.entry(champ_id).or_default();
                entry.games += 1;
                if win {
                    entry.wins += 1;
                }
                for slot in 0..=5 {
                    let item_id = p[format!("item{slot}")].as_i64().unwrap_or(0);
                    if item_id <= 1000 || is_excluded_non_core_item(item_id) {
                        continue;
                    }
                    if is_completed_boot_id(item_id) {
                        *entry.boot_counts.entry(item_id).or_insert(0) += 1;
                    } else {
                        *entry.item_counts.entry(item_id).or_insert(0) += 1;
                    }
                }
                if let Some(keystone_id) = p["perks"]["styles"][0]["selections"][0]["perk"].as_i64()
                {
                    if keystone_id > 0 {
                        *entry.keystone_counts.entry(keystone_id).or_insert(0) += 1;
                    }
                }
                if let Some(secondary_style_id) = p["perks"]["styles"][1]["style"].as_i64() {
                    if secondary_style_id > 0 {
                        *entry
                            .secondary_style_counts
                            .entry(secondary_style_id)
                            .or_insert(0) += 1;
                    }
                }
                let s1 = p["summoner1Id"].as_i64().unwrap_or(0);
                let s2 = p["summoner2Id"].as_i64().unwrap_or(0);
                if s1 > 0 && s2 > 0 {
                    let pair = if s1 <= s2 { (s1, s2) } else { (s2, s1) };
                    *entry.spell_pair_counts.entry(pair).or_insert(0) += 1;
                }
            }
        }
    }

    let mut champions: Vec<HighEloChampStat> = agg
        .into_iter()
        .map(|(champion_id, data)| {
            let mut items: Vec<(i64, usize)> = data.item_counts.into_iter().collect();
            items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            let top_item_ids = items.into_iter().take(4).map(|(id, _)| id).collect();
            let top_boot_id = top_key_by_count(&data.boot_counts);
            let top_keystone_id = top_key_by_count(&data.keystone_counts);
            let top_secondary_style_id = top_key_by_count(&data.secondary_style_counts);
            let top_spell_ids = top_key_by_count(&data.spell_pair_counts)
                .map(|(a, b)| vec![a, b])
                .unwrap_or_default();
            let win_rate = ((data.wins as f64 / data.games as f64) * 1000.0).round() / 10.0;
            HighEloChampStat {
                champion_id,
                games: data.games,
                wins: data.wins,
                win_rate,
                top_item_ids,
                top_boot_id,
                top_keystone_id,
                top_secondary_style_id,
                top_spell_ids,
            }
        })
        .collect();

    champions.sort_by(|a, b| {
        b.games
            .cmp(&a.games)
            .then_with(|| b.win_rate.total_cmp(&a.win_rate))
    });

    champions
}

fn filter_matches_for_patch<'a>(match_payloads: &'a [Value], patch: &str) -> Vec<&'a Value> {
    let target_prefix = patch_major_minor(patch);
    match_payloads
        .iter()
        .filter(
            |m| match (&target_prefix, m["info"]["gameVersion"].as_str()) {
                (Some(target), Some(ver)) => {
                    patch_major_minor(ver).as_deref() == Some(target.as_str())
                }
                _ => true,
            },
        )
        .collect()
}

pub fn aggregate_dual_role_samples(
    match_payloads: &[Value],
    patch: &str,
    region: &str,
) -> HighEloMetaSnapshot {
    let filtered_matches = filter_matches_for_patch(match_payloads, patch);
    let champions = aggregate_role_list(&filtered_matches, "JUNGLE");
    let bottom_champions = aggregate_role_list(&filtered_matches, "BOTTOM");

    HighEloMetaSnapshot {
        patch: patch.to_string(),
        region: region.to_uppercase(),
        sample_matches: filtered_matches.len(),
        updated_at: chrono::Utc::now().to_rfc3339(),
        champions,
        bottom_champions,
    }
}

#[cfg(test)]
pub fn aggregate_jungle_samples(
    match_payloads: &[Value],
    patch: &str,
    region: &str,
) -> HighEloMetaSnapshot {
    aggregate_dual_role_samples(match_payloads, patch, region)
}

/// Rate-limit-safe Challenger ladder sampler using official Riot League-V4 (puuid) + Match-V5.
/// Accumulates with previously fetched matches for the same patch/region so samples grow safely over time.
pub async fn sample_high_elo_meta_incremental(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    region: &str,
    patch: &str,
    max_new_matches: usize,
    existing_samples: Vec<(String, Value)>,
) -> AppResult<(HighEloMetaSnapshot, Vec<(String, String, Value)>)> {
    let existing_match_ids: HashSet<String> =
        existing_samples.iter().map(|(id, _)| id.clone()).collect();
    let mut all_payloads: Vec<Value> = existing_samples.into_iter().map(|(_, v)| v).collect();
    let platform = parse_platform(region)?;
    let host = platform.as_host();
    let regional = platform.match_regional_route();
    let target_new = max_new_matches.clamp(5, 25);

    let league_url = format!(
        "https://{host}.api.riotgames.com/lol/league/v4/challengerleagues/by-queue/RANKED_SOLO_5x5"
    );
    let league: ChallengerLeagueDto =
        riot_get_json(client, limiter, "league-v4-challenger", &league_url, auth).await?;

    let puuids: Vec<String> = league
        .entries
        .into_iter()
        .filter_map(|e| e.puuid)
        .filter(|p| !p.trim().is_empty())
        .take(12)
        .collect();

    let mut candidate_ids: Vec<String> = Vec::new();
    for puuid in puuids {
        if candidate_ids.len() >= target_new {
            break;
        }
        let encoded = urlencoding_segment(&puuid);
        let ids_url = format!(
            "https://{regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/{encoded}/ids?queue=420&start=0&count=5"
        );
        match riot_get_json::<Vec<String>>(client, limiter, "match-v5-ids", &ids_url, auth).await {
            Ok(ids) => {
                for id in ids {
                    if !existing_match_ids.contains(&id) && !candidate_ids.contains(&id) {
                        candidate_ids.push(id);
                    }
                }
            }
            Err(AppError::RateLimited { .. }) => break,
            Err(_) => continue,
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }

    let fallback_mm = patch_major_minor(patch).unwrap_or_else(|| patch.trim().to_string());
    let mut new_samples: Vec<(String, String, Value)> = Vec::new();
    for match_id in candidate_ids.into_iter().take(target_new) {
        let Ok(safe_id) = validate_match_id(&match_id) else {
            continue;
        };
        let url = format!("https://{regional}.api.riotgames.com/lol/match/v5/matches/{safe_id}");
        match riot_get_json::<Value>(client, limiter, "match-v5-detail", &url, auth).await {
            Ok(val) => {
                let slim = minify_match_sample(&val);
                let sample_mm = val["info"]["gameVersion"]
                    .as_str()
                    .and_then(patch_major_minor)
                    .unwrap_or_else(|| fallback_mm.clone());
                all_payloads.push(slim.clone());
                new_samples.push((safe_id.to_string(), sample_mm, slim));
            }
            Err(AppError::RateLimited { .. }) => break,
            Err(_) => continue,
        }
    }

    let snapshot = aggregate_dual_role_samples(&all_payloads, patch, platform.as_code());
    Ok((snapshot, new_samples))
}

#[allow(dead_code)]
pub async fn sample_high_elo_jungle_meta(
    client: &Client,
    limiter: &RiotRateLimiter,
    auth: &RiotAuth,
    region: &str,
    patch: &str,
    max_matches: usize,
) -> AppResult<HighEloMetaSnapshot> {
    let (snap, _) = sample_high_elo_meta_incremental(
        client,
        limiter,
        auth,
        region,
        patch,
        max_matches,
        Vec::new(),
    )
    .await?;
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn aggregates_jungle_samples_into_meta_snapshot_and_filters_patch() {
        let m1 = json!({
            "info": {
                "gameVersion": "16.23.450.1",
                "participants": [
                    {
                        "teamPosition": "JUNGLE",
                        "championId": 234,
                        "win": true,
                        "item0": 6672,
                        "item1": 6610,
                        "item2": 3047,
                        "item3": 2055,
                        "item4": 3364,
                        "summoner1Id": 11,
                        "summoner2Id": 4,
                        "perks": {
                            "styles": [
                                { "style": 8000, "selections": [{ "perk": 8010 }] },
                                { "style": 8300 }
                            ]
                        }
                    },
                    { "teamPosition": "JUNGLE", "championId": 59, "win": false, "item0": 6692, "item1": 6610 },
                    { "teamPosition": "TOP", "championId": 266, "win": true, "item0": 6692 }
                ]
            }
        });
        let m2_old_patch = json!({
            "info": {
                "gameVersion": "16.22.100.1",
                "participants": [
                    { "teamPosition": "JUNGLE", "championId": 32, "win": false, "item0": 6653 }
                ]
            }
        });

        let snap = aggregate_jungle_samples(&[m1, m2_old_patch], "16.23.1", "EUW1");
        assert_eq!(snap.sample_matches, 1);
        assert!(snap.champions.iter().all(|c| c.champion_id != 32));
        let viego = snap
            .champions
            .iter()
            .find(|c| c.champion_id == 234)
            .unwrap();
        assert_eq!(viego.games, 1);
        assert_eq!(viego.wins, 1);
        assert_eq!(viego.win_rate, 100.0);
        assert!(viego.top_item_ids.contains(&6672));
        assert!(!viego.top_item_ids.contains(&3047));
        assert!(!viego.top_item_ids.contains(&2055));
        assert!(!viego.top_item_ids.contains(&3364));
        assert_eq!(viego.top_boot_id, Some(3047));
        assert_eq!(viego.top_keystone_id, Some(8010));
        assert_eq!(viego.top_secondary_style_id, Some(8300));
        assert_eq!(viego.top_spell_ids, vec![4, 11]);
    }

    #[test]
    fn aggregates_bottom_adc_samples_separately_from_jungle() {
        let m1 = json!({
            "info": {
                "gameVersion": "16.23.450.1",
                "participants": [
                    {
                        "teamPosition": "BOTTOM",
                        "championId": 222,
                        "win": true,
                        "item0": 3032,
                        "item1": 3031,
                        "item2": 3006,
                        "item3": 2003,
                        "summoner1Id": 4,
                        "summoner2Id": 21,
                        "perks": {
                            "styles": [
                                { "style": 8000, "selections": [{ "perk": 8008 }] },
                                { "style": 8200 }
                            ]
                        }
                    },
                    { "teamPosition": "BOTTOM", "championId": 145, "win": false, "item0": 6672, "item1": 3124 },
                    { "teamPosition": "JUNGLE", "championId": 234, "win": true, "item0": 6672 }
                ]
            }
        });
        let snap = aggregate_dual_role_samples(&[m1], "16.23.1", "EUW1");
        assert_eq!(snap.sample_matches, 1);
        assert_eq!(snap.champions.len(), 1);
        assert_eq!(snap.bottom_champions.len(), 2);
        assert!(snap.bottom_champions.iter().all(|c| c.champion_id != 234));
        let jinx = snap
            .bottom_champions
            .iter()
            .find(|c| c.champion_id == 222)
            .unwrap();
        assert_eq!(jinx.wins, 1);
        assert!(jinx.top_item_ids.contains(&3032));
        assert!(!jinx.top_item_ids.contains(&2003));
        assert_eq!(jinx.top_boot_id, Some(3006));
        assert_eq!(jinx.top_keystone_id, Some(8008));
        assert_eq!(jinx.top_spell_ids, vec![4, 21]);
    }

    #[test]
    fn minify_match_sample_strips_puuids_and_riot_ids() {
        let raw = json!({
            "metadata": { "matchId": "EUW1_1", "participants": ["secret-puuid"] },
            "info": {
                "gameVersion": "16.24.100.1",
                "participants": [
                    {
                        "puuid": "secret-puuid",
                        "riotIdGameName": "SomePlayer",
                        "riotIdTagline": "EUW",
                        "summonerName": "LegacyName",
                        "teamPosition": "JUNGLE",
                        "championId": 234,
                        "win": true,
                        "item0": 6672,
                        "summoner1Id": 11,
                        "summoner2Id": 4,
                        "perks": { "styles": [] }
                    }
                ]
            }
        });
        let slim = minify_match_sample(&raw);
        let serialized = serde_json::to_string(&slim).unwrap();
        assert!(!serialized.contains("secret-puuid"));
        assert!(!serialized.contains("SomePlayer"));
        assert!(!serialized.contains("LegacyName"));
        assert_eq!(slim["info"]["gameVersion"], "16.24.100.1");
        assert_eq!(slim["info"]["participants"][0]["championId"], 234);
    }
}
