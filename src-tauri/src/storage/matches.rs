use super::schema::table_exists;
use super::settings::default_jungle_role;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalBaselineRow {
    pub key: String,
    pub value: f64,
    pub sample_n: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MistakeSignatureRow {
    pub detector_id: String,
    pub hit_matches: i64,
    pub total_hits: i64,
    pub last_timestamp_sec: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalLearningSummary {
    pub jungle_match_count: i64,
    pub baselines: Vec<PersonalBaselineRow>,
    pub mistake_signatures: Vec<MistakeSignatureRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LpHistoryRecord {
    pub timestamp: String,
    pub tier: String,
    pub rank: String,
    pub league_points: i32,
    pub absolute_lp: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub match_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_games: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClimbGoalRecord {
    pub id: String,
    #[serde(default = "default_jungle_role")]
    pub role: String,
    pub target_division: String,
    pub metric: String,
    pub title: String,
    pub target_value: f64,
    pub current_value: f64,
    pub unit: String,
    pub lower_is_better: bool,
    pub status: String,
    pub source: String,
    pub created_at: String,
    #[serde(default)]
    pub is_focus_goal: bool,
}

pub(crate) fn find_frame_by_minute(frames: &[Value], minute: i64) -> Option<&Value> {
    frames.iter().find(|f| f["minute"].as_i64() == Some(minute))
}

pub(crate) fn with_savepoint<F>(conn: &Connection, name: &str, f: F) -> AppResult<()>
where
    F: FnOnce() -> AppResult<()>,
{
    conn.execute_batch(&format!("SAVEPOINT {name};"))
        .map_err(|e| AppError::Storage(e.to_string()))?;
    match f() {
        Ok(()) => {
            conn.execute_batch(&format!("RELEASE SAVEPOINT {name};"))
                .map_err(|e| AppError::Storage(e.to_string()))?;
            Ok(())
        }
        Err(err) => {
            let _ = conn.execute_batch(&format!("ROLLBACK TO {name}; RELEASE SAVEPOINT {name};"));
            Err(err)
        }
    }
}

#[cfg(test)]
pub(crate) fn upsert_match_facts(
    conn: &Connection,
    match_id: &str,
    puuid: &str,
    played_at: &str,
    detail: &Value,
) -> AppResult<()> {
    with_savepoint(conn, "sp_upsert_match_facts", || {
        upsert_match_facts_inner(conn, match_id, puuid, played_at, detail, true, None)
    })
}

fn upsert_match_facts_inner(
    conn: &Connection,
    match_id: &str,
    puuid: &str,
    played_at: &str,
    detail: &Value,
    recompute_baselines: bool,
    timings: Option<&crate::patch_pack::ObjectiveTimingsConfig>,
) -> AppResult<()> {
    let champion_id = detail["championId"].as_i64().unwrap_or(0);
    let champion_name = detail["championName"].as_str().unwrap_or("Unknown");
    let win = if detail["win"].as_bool().unwrap_or(false) {
        1_i64
    } else {
        0_i64
    };
    let duration_sec = detail["durationSeconds"].as_i64().unwrap_or(0);
    let map_side = detail["mapSide"].as_str().unwrap_or("blue");
    let kills = detail["kills"].as_i64().unwrap_or(0);
    let deaths = detail["deaths"].as_i64().unwrap_or(0);
    let assists = detail["assists"].as_i64().unwrap_or(0);
    let role = detail["role"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(crate::riot_api::normalize_participant_role)
        .unwrap_or("JUNGLE");

    conn.execute(
        "INSERT INTO matches_fact (
            match_id, puuid, played_at, champion_id, champion_name,
            win, duration_sec, map_side, kills, deaths, assists, role
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(match_id) DO UPDATE SET
            puuid = excluded.puuid,
            played_at = excluded.played_at,
            champion_id = excluded.champion_id,
            champion_name = excluded.champion_name,
            win = excluded.win,
            duration_sec = excluded.duration_sec,
            map_side = excluded.map_side,
            kills = excluded.kills,
            deaths = excluded.deaths,
            assists = excluded.assists,
            role = excluded.role",
        params![
            match_id,
            puuid,
            played_at,
            champion_id,
            champion_name,
            win,
            duration_sec,
            map_side,
            kills,
            deaths,
            assists,
            role
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;

    let duration_mins = (duration_sec as f64 / 60.0).max(1.0);
    let cs = detail["cs"].as_f64().unwrap_or(0.0);
    let cs_per_min = (cs / duration_mins * 10.0).round() / 10.0;
    let vision = detail["visionScore"].as_f64().unwrap_or(0.0);
    let vision_per_min = (vision / duration_mins * 100.0).round() / 100.0;
    let control_wards = detail["controlWardsBought"].as_i64().unwrap_or(0);

    let empty_values: &[Value] = &[];
    let frames = match detail["frames"].as_array() {
        Some(arr) => arr.as_slice(),
        None => empty_values,
    };
    let frame4 = find_frame_by_minute(frames, 4);
    let frame5 = find_frame_by_minute(frames, 5);
    let frame6 = find_frame_by_minute(frames, 6);
    let frame10 = find_frame_by_minute(frames, 10);
    let frame11 = find_frame_by_minute(frames, 11);
    let frame15 = find_frame_by_minute(frames, 15);

    let cs_at_4 = if duration_sec >= 240 {
        frame4.and_then(|f| f["cs"].as_i64())
    } else {
        None
    };
    let cs_at_5 = if duration_sec >= 300 {
        frame5.and_then(|f| f["cs"].as_i64()).or_else(|| {
            let a = frame4.and_then(|f| f["cs"].as_i64())?;
            let b = frame6.and_then(|f| f["cs"].as_i64())?;
            Some((a + b + 1) / 2)
        })
    } else {
        None
    };
    let cs_at_10 = if duration_sec >= 600 {
        frame10.or(frame11).and_then(|f| f["cs"].as_i64())
    } else {
        None
    };
    let gd_10 = frame10.map(|f| {
        f["totalGold"].as_i64().unwrap_or(0) - f["enemyJunglerGold"].as_i64().unwrap_or(0)
    });
    let gd_15 = if duration_sec >= 900 {
        frame15.map(|f| {
            f["totalGold"].as_i64().unwrap_or(0) - f["enemyJunglerGold"].as_i64().unwrap_or(0)
        })
    } else {
        None
    };
    let gd_15_lane = if duration_sec >= 900 {
        frame15.map(|f| {
            let opp_gold = f["laneOpponentGold"]
                .as_i64()
                .unwrap_or_else(|| f["enemyJunglerGold"].as_i64().unwrap_or(0));
            f["totalGold"].as_i64().unwrap_or(0) - opp_gold
        })
    } else {
        None
    };
    let xp_15 = if duration_sec >= 900 {
        frame15.map(|f| f["xp"].as_i64().unwrap_or(0) - f["enemyJunglerXp"].as_i64().unwrap_or(0))
    } else {
        None
    };
    let dmg_self = detail["damageDealtToChampions"].as_f64().unwrap_or(0.0);
    let dmg_team = detail["teamTotalDamage"].as_f64().unwrap_or(0.0);
    let damage_share = if dmg_team > 0.0 {
        ((dmg_self / dmg_team) * 1000.0).round() / 10.0
    } else {
        0.0
    };
    let turret_plates = detail["turretPlatesTaken"].as_i64().unwrap_or(0);

    let team_obj = detail["teamObjectives"].as_i64().unwrap_or(0);
    let enemy_obj = detail["enemyObjectives"].as_i64().unwrap_or(0);
    let total_obj = team_obj + enemy_obj;
    let obj_share = if total_obj > 0 {
        Some(((team_obj as f64 / total_obj as f64) * 100.0).round() as i64)
    } else {
        None
    };
    let team_kills = detail["teamKills"].as_i64().unwrap_or(0);
    let kp_pct = if team_kills > 0 {
        (((kills + assists) as f64 / team_kills as f64) * 100.0)
            .round()
            .min(100.0) as i64
    } else {
        0
    };

    let player_pid = detail["playerParticipantId"].as_i64().unwrap_or(0);
    let my_team_id = if map_side == "red" { 200_i64 } else { 100_i64 };
    let events = match detail["events"].as_array() {
        Some(arr) => arr.as_slice(),
        None => empty_values,
    };

    let mut enemy_monster_ts = Vec::new();
    let mut player_death_ts = Vec::new();
    for ev in events {
        let ev_type = ev["type"].as_str().unwrap_or("");
        let ts = ev["timestampSec"].as_i64().unwrap_or(0);
        if ev_type == "ELITE_MONSTER_KILL"
            && ev["killerTeamId"].as_i64().is_some_and(|t| t != my_team_id)
        {
            enemy_monster_ts.push(ts);
        } else if ev_type == "CHAMPION_KILL" && ev["victimId"].as_i64() == Some(player_pid) {
            player_death_ts.push(ts);
        }
    }
    player_death_ts.sort_unstable();
    let early_deaths = player_death_ts.iter().filter(|&&ts| ts < 600).count() as i64;
    let deaths_pre_14 = player_death_ts.iter().filter(|&&ts| ts < 840).count() as i64;
    let mut spawn_windows = match timings {
        Some(cfg) => vec![
            cfg.scuttle_initial_sec,
            cfg.dragon_first_spawn_sec,
            cfg.voidgrubs_spawn_sec,
            cfg.herald_spawn_sec,
            cfg.baron_spawn_sec,
        ],
        None => vec![175_i64, 300, 480, 900, 1200],
    };
    if let Some(atakhan) = timings.and_then(|cfg| cfg.atakhan_spawn_sec) {
        if atakhan > 0 {
            spawn_windows.push(atakhan);
        }
    }
    let pre_obj_ts: Vec<i64> = player_death_ts
        .iter()
        .copied()
        .filter(|&d_ts| {
            enemy_monster_ts
                .iter()
                .any(|&o_ts| d_ts <= o_ts && o_ts - d_ts <= 55)
                || spawn_windows
                    .iter()
                    .any(|&sp| d_ts <= sp && sp - d_ts <= 45)
        })
        .collect();
    let pre_obj_deaths = pre_obj_ts.len() as i64;

    conn.execute(
        "INSERT INTO match_metrics (
            match_id, cs_per_min, cs_at_4, cs_at_5, cs_at_10,
            gold_diff_at_10, gold_diff_at_15, xp_diff_at_15, vision_per_min,
            control_wards, objective_share_pct, kill_participation_pct,
            early_deaths, pre_obj_deaths, damage_share, turret_plates,
            deaths_pre_14, gd_at_15_lane
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
         ON CONFLICT(match_id) DO UPDATE SET
            cs_per_min = excluded.cs_per_min,
            cs_at_4 = excluded.cs_at_4,
            cs_at_5 = excluded.cs_at_5,
            cs_at_10 = excluded.cs_at_10,
            gold_diff_at_10 = excluded.gold_diff_at_10,
            gold_diff_at_15 = excluded.gold_diff_at_15,
            xp_diff_at_15 = excluded.xp_diff_at_15,
            vision_per_min = excluded.vision_per_min,
            control_wards = excluded.control_wards,
            objective_share_pct = excluded.objective_share_pct,
            kill_participation_pct = excluded.kill_participation_pct,
            early_deaths = excluded.early_deaths,
            pre_obj_deaths = excluded.pre_obj_deaths,
            damage_share = excluded.damage_share,
            turret_plates = excluded.turret_plates,
            deaths_pre_14 = excluded.deaths_pre_14,
            gd_at_15_lane = excluded.gd_at_15_lane",
        params![
            match_id,
            cs_per_min,
            cs_at_4,
            cs_at_5,
            cs_at_10,
            gd_10,
            gd_15,
            xp_15,
            vision_per_min,
            control_wards,
            obj_share,
            kp_pct,
            early_deaths,
            pre_obj_deaths,
            damage_share,
            turret_plates,
            deaths_pre_14,
            gd_15_lane
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;

    let has_events: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM match_events WHERE match_id = ?1",
            params![match_id],
            |row| row.get(0),
        )
        .unwrap_or(0);
    if has_events == 0 {
        for ev in events {
            let ev_type = ev["type"].as_str().unwrap_or("");
            if ev_type.is_empty() {
                continue;
            }
            let ts = ev["timestampSec"].as_i64().unwrap_or(0);
            let killer_id = ev["killerId"].as_i64();
            let victim_id = ev["victimId"].as_i64();
            let pos = ev.get("position");
            let x = pos.and_then(|p| p["x"].as_i64());
            let y = pos.and_then(|p| p["y"].as_i64());
            let monster_type = ev["monsterType"].as_str();
            let ward_type = ev["wardType"].as_str();
            conn.execute(
                "INSERT INTO match_events (
                    match_id, timestamp_sec, event_type, killer_id, victim_id,
                    x, y, monster_type, ward_type
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    match_id,
                    ts,
                    ev_type,
                    killer_id,
                    victim_id,
                    x,
                    y,
                    monster_type,
                    ward_type
                ],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
    }

    conn.execute(
        "DELETE FROM mistake_hits WHERE match_id = ?1",
        params![match_id],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;

    if role == "JUNGLE" && duration_sec >= 300 {
        for d_ts in &pre_obj_ts {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'pre_obj_death', ?2, 'high', 'Died before major objective spawn/take')",
                params![match_id, d_ts],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if early_deaths >= 2 {
            let second_early_ts = player_death_ts
                .iter()
                .copied()
                .filter(|&ts| ts < 600)
                .nth(1)
                .unwrap_or(540);
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'early_death_before_10', ?2, 'medium', '2+ deaths before 10:00 surrendered early tempo')",
                params![match_id, second_early_ts],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if duration_sec >= 900 && cs_per_min < 5.7 {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'midgame_farm_drop', 900, 'medium', 'Low camp cycling kept CS/min below 5.7')",
                params![match_id],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if duration_sec >= 720 && (control_wards <= 1 || vision_per_min < 0.70) {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'blind_river_vision', 720, 'medium', 'Low Control Ward and vision/min setup around neutral pits')",
                params![match_id],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if duration_sec >= 900 && gd_15.is_some_and(|gd| gd <= -400) {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'early_gold_deficit_15', 900, 'medium', 'Fell 400g+ behind enemy jungler by 15:00')",
                params![match_id],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
    } else if role == "BOTTOM" && duration_sec >= 300 {
        for d_ts in &pre_obj_ts {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'adc_pre_obj_death', ?2, 'high', 'Caught before neutral objective setup')",
                params![match_id, d_ts],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if duration_sec >= 600 && cs_at_10.is_some_and(|c| c < 64) {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'adc_cs_deficit_10', 600, 'medium', 'Missed laning waves kept CS@10 below 64')",
                params![match_id],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if deaths_pre_14 >= 2 {
            let second_ts = player_death_ts
                .iter()
                .copied()
                .filter(|&ts| ts < 840)
                .nth(1)
                .unwrap_or(600);
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'adc_lane_death_pre_14', ?2, 'medium', '2+ bot-lane deaths before 14:00 plate drop')",
                params![match_id, second_ts],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        if duration_sec >= 900 && dmg_team > 0.0 && damage_share < 23.0 {
            conn.execute(
                "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
                 VALUES (?1, 'adc_low_damage_share', 900, 'medium', 'Team champion damage share dropped below 23%')",
                params![match_id],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
    }

    if recompute_baselines {
        recompute_jungle_baselines(conn)?;
    }

    Ok(())
}

fn compute_ewma(values_newest_first: &[f64]) -> Option<f64> {
    if values_newest_first.is_empty() {
        return None;
    }
    let mut num = 0.0_f64;
    let mut den = 0.0_f64;
    for (idx, val) in values_newest_first.iter().enumerate() {
        if !val.is_finite() {
            continue;
        }
        let weight = 0.5_f64.powf(idx as f64 / 8.0);
        num += val * weight;
        den += weight;
    }
    if den > 0.0 {
        Some(num / den)
    } else {
        None
    }
}

fn compute_jungle_baseline_rows(
    conn: &Connection,
    puuid: Option<&str>,
) -> AppResult<(i64, Vec<PersonalBaselineRow>)> {
    let mut stmt = conn
        .prepare(
            "SELECT m.cs_per_min, m.gold_diff_at_15, m.objective_share_pct,
                    m.pre_obj_deaths, m.early_deaths, m.vision_per_min, m.kill_participation_pct
             FROM match_metrics m
             INNER JOIN matches_fact f ON f.match_id = m.match_id
             WHERE f.role = 'JUNGLE'
               AND f.duration_sec >= 300
               AND (?1 IS NULL OR f.puuid = ?1)
             ORDER BY f.played_at DESC, f.match_id DESC",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let rows = stmt
        .query_map(params![puuid], |row| {
            Ok((
                row.get::<_, f64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, f64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut cs_vals = Vec::new();
    let mut gd15_vals = Vec::new();
    let mut obj_vals = Vec::new();
    let mut pre_vals = Vec::new();
    let mut early_vals = Vec::new();
    let mut vis_vals = Vec::new();
    let mut kp_vals = Vec::new();
    let mut n = 0_i64;

    for row in rows {
        let (cs, gd15, obj, pre, early, vis, kp) =
            row.map_err(|e| AppError::Storage(e.to_string()))?;
        n += 1;
        cs_vals.push(cs);
        if let Some(g) = gd15 {
            gd15_vals.push(g as f64);
        }
        if let Some(o) = obj {
            obj_vals.push(o as f64);
        }
        pre_vals.push(pre as f64);
        early_vals.push(early as f64);
        vis_vals.push(vis);
        kp_vals.push(kp as f64);
    }

    if n == 0 {
        return Ok((0, Vec::new()));
    }

    let now_iso = chrono::Utc::now().to_rfc3339();
    let mut out = Vec::new();
    for (b_key, vals) in [
        ("cs_per_min", &cs_vals),
        ("early_deaths", &early_vals),
        ("gold_diff_at_15", &gd15_vals),
        ("kill_participation_pct", &kp_vals),
        ("objective_share_pct", &obj_vals),
        ("pre_obj_deaths", &pre_vals),
        ("vision_per_min", &vis_vals),
    ] {
        if let Some(b_val) = compute_ewma(vals) {
            out.push(PersonalBaselineRow {
                key: b_key.to_string(),
                value: b_val,
                sample_n: vals.len() as i64,
                updated_at: now_iso.clone(),
            });
        }
    }

    Ok((n, out))
}

pub fn recompute_jungle_baselines(conn: &Connection) -> AppResult<()> {
    recompute_jungle_baselines_for_puuid(conn, None)
}

pub fn recompute_jungle_baselines_for_puuid(
    conn: &Connection,
    puuid: Option<&str>,
) -> AppResult<()> {
    let scoped = puuid.map(str::trim).filter(|p| !p.is_empty());
    let (n, computed_rows) = compute_jungle_baseline_rows(conn, scoped)?;
    let scope_label = scoped.unwrap_or("global");

    if n == 0 {
        if scoped.is_none() {
            conn.execute("DELETE FROM baselines", [])
                .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        return Ok(());
    }

    let mut present_keys = Vec::new();
    for row in &computed_rows {
        present_keys.push(row.key.as_str());
        conn.execute(
            "INSERT INTO baselines (key, scope, value, sample_n, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(key) DO UPDATE SET
                scope = excluded.scope,
                value = excluded.value,
                sample_n = excluded.sample_n,
                updated_at = excluded.updated_at",
            params![
                row.key,
                scope_label,
                row.value,
                row.sample_n,
                row.updated_at
            ],
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    for key in [
        "cs_per_min",
        "gold_diff_at_15",
        "objective_share_pct",
        "pre_obj_deaths",
        "early_deaths",
        "vision_per_min",
        "kill_participation_pct",
    ] {
        if !present_keys.contains(&key) {
            conn.execute("DELETE FROM baselines WHERE key = ?1", params![key])
                .map_err(|e| AppError::Storage(e.to_string()))?;
        }
    }

    Ok(())
}

pub fn load_personal_learning_summary_for_role(
    conn: &Connection,
    puuid: Option<&str>,
    role: &str,
) -> AppResult<PersonalLearningSummary> {
    let db_role = match role.trim().to_ascii_uppercase().as_str() {
        "BOTTOM" | "BOT" | "ADC" => "BOTTOM",
        _ => "JUNGLE",
    };
    if db_role == "JUNGLE" {
        return load_personal_learning_summary_for_account(conn, puuid);
    }
    if !(table_exists(conn, "matches_fact")?
        && table_exists(conn, "match_metrics")?
        && table_exists(conn, "mistake_hits")?)
    {
        return Ok(PersonalLearningSummary {
            jungle_match_count: 0,
            baselines: Vec::new(),
            mistake_signatures: Vec::new(),
        });
    }

    let scoped_puuid = puuid.map(str::trim).filter(|p| !p.is_empty());
    let mut stmt = conn
        .prepare(
            "SELECT m.cs_at_10, m.cs_per_min, COALESCE(m.gd_at_15_lane, m.gold_diff_at_15),
                    m.damage_share, m.deaths_pre_14, m.turret_plates, m.kill_participation_pct
             FROM match_metrics m
             INNER JOIN matches_fact f ON f.match_id = m.match_id
             WHERE f.role = 'BOTTOM'
               AND f.duration_sec >= 300
               AND (?1 IS NULL OR f.puuid = ?1)
             ORDER BY f.played_at DESC, f.match_id DESC",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let rows = stmt
        .query_map(params![scoped_puuid], |row| {
            Ok((
                row.get::<_, Option<i64>>(0)?,
                row.get::<_, f64>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, f64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut cs10_vals = Vec::new();
    let mut cs_vals = Vec::new();
    let mut gd15_vals = Vec::new();
    let mut dmg_vals = Vec::new();
    let mut d14_vals = Vec::new();
    let mut plate_vals = Vec::new();
    let mut kp_vals = Vec::new();
    let mut n = 0_i64;
    for row in rows {
        let (cs10, cs, gd15, dmg, d14, plates, kp) =
            row.map_err(|e| AppError::Storage(e.to_string()))?;
        n += 1;
        if let Some(c) = cs10 {
            cs10_vals.push(c as f64);
        }
        cs_vals.push(cs);
        if let Some(g) = gd15 {
            gd15_vals.push(g as f64);
        }
        dmg_vals.push(dmg);
        d14_vals.push(d14 as f64);
        plate_vals.push(plates as f64);
        kp_vals.push(kp as f64);
    }

    let now_iso = chrono::Utc::now().to_rfc3339();
    let mut baselines = Vec::new();
    for (b_key, vals) in [
        ("cs_at_10", &cs10_vals),
        ("cs_per_min", &cs_vals),
        ("gold_diff_at_15", &gd15_vals),
        ("damage_share_pct", &dmg_vals),
        ("deaths_pre_14", &d14_vals),
        ("turret_plates", &plate_vals),
        ("kill_participation_pct", &kp_vals),
    ] {
        if let Some(b_val) = compute_ewma(vals) {
            baselines.push(PersonalBaselineRow {
                key: b_key.to_string(),
                value: b_val,
                sample_n: vals.len() as i64,
                updated_at: now_iso.clone(),
            });
        }
    }

    let mut m_stmt = conn
        .prepare(
            "SELECT h.detector_id,
                    COUNT(DISTINCT h.match_id),
                    COUNT(*),
                    COALESCE((
                        SELECT h2.timestamp_sec
                        FROM mistake_hits h2
                        INNER JOIN matches_fact f2 ON f2.match_id = h2.match_id
                        WHERE h2.detector_id = h.detector_id
                          AND f2.role = 'BOTTOM'
                          AND f2.duration_sec >= 300
                          AND (?1 IS NULL OR f2.puuid = ?1)
                        ORDER BY f2.played_at DESC, h2.timestamp_sec DESC
                        LIMIT 1
                    ), 0)
             FROM mistake_hits h
             INNER JOIN matches_fact f ON f.match_id = h.match_id
             WHERE f.role = 'BOTTOM'
               AND f.duration_sec >= 300
               AND (?1 IS NULL OR f.puuid = ?1)
             GROUP BY h.detector_id
             ORDER BY COUNT(DISTINCT h.match_id) DESC, h.detector_id ASC",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let m_rows = m_stmt
        .query_map(params![scoped_puuid], |row| {
            Ok(MistakeSignatureRow {
                detector_id: row.get(0)?,
                hit_matches: row.get(1)?,
                total_hits: row.get(2)?,
                last_timestamp_sec: row.get(3)?,
            })
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut mistake_signatures = Vec::new();
    for row in m_rows {
        mistake_signatures.push(row.map_err(|e| AppError::Storage(e.to_string()))?);
    }

    Ok(PersonalLearningSummary {
        jungle_match_count: n,
        baselines,
        mistake_signatures,
    })
}

pub fn load_personal_learning_summary_for_account(
    conn: &Connection,
    puuid: Option<&str>,
) -> AppResult<PersonalLearningSummary> {
    if !(table_exists(conn, "matches_fact")?
        && table_exists(conn, "baselines")?
        && table_exists(conn, "mistake_hits")?)
    {
        return Ok(PersonalLearningSummary {
            jungle_match_count: 0,
            baselines: Vec::new(),
            mistake_signatures: Vec::new(),
        });
    }

    let scoped_puuid = puuid.map(str::trim).filter(|p| !p.is_empty());
    let (jungle_match_count, baselines) = if let Some(p) = scoped_puuid {
        compute_jungle_baseline_rows(conn, Some(p))?
    } else {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM matches_fact WHERE role = 'JUNGLE' AND duration_sec >= 300",
                [],
                |r| r.get(0),
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let mut b_stmt = conn
            .prepare("SELECT key, value, sample_n, updated_at FROM baselines ORDER BY key ASC")
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let b_rows = b_stmt
            .query_map([], |row| {
                Ok(PersonalBaselineRow {
                    key: row.get(0)?,
                    value: row.get(1)?,
                    sample_n: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            })
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for row in b_rows {
            out.push(row.map_err(|e| AppError::Storage(e.to_string()))?);
        }
        (count, out)
    };

    let mut m_stmt = conn
        .prepare(
            "SELECT h.detector_id,
                    COUNT(DISTINCT h.match_id),
                    COUNT(*),
                    COALESCE((
                        SELECT h2.timestamp_sec
                        FROM mistake_hits h2
                        INNER JOIN matches_fact f2 ON f2.match_id = h2.match_id
                        WHERE h2.detector_id = h.detector_id
                          AND f2.role = 'JUNGLE'
                          AND f2.duration_sec >= 300
                          AND (?1 IS NULL OR f2.puuid = ?1)
                        ORDER BY f2.played_at DESC, h2.timestamp_sec DESC
                        LIMIT 1
                    ), 0)
             FROM mistake_hits h
             INNER JOIN matches_fact f ON f.match_id = h.match_id
             WHERE f.role = 'JUNGLE'
               AND f.duration_sec >= 300
               AND (?1 IS NULL OR f.puuid = ?1)
             GROUP BY h.detector_id
             ORDER BY COUNT(DISTINCT h.match_id) DESC, h.detector_id ASC",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let m_rows = m_stmt
        .query_map(params![scoped_puuid], |row| {
            Ok(MistakeSignatureRow {
                detector_id: row.get(0)?,
                hit_matches: row.get(1)?,
                total_hits: row.get(2)?,
                last_timestamp_sec: row.get(3)?,
            })
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut mistake_signatures = Vec::new();
    for row in m_rows {
        mistake_signatures.push(row.map_err(|e| AppError::Storage(e.to_string()))?);
    }

    Ok(PersonalLearningSummary {
        jungle_match_count,
        baselines,
        mistake_signatures,
    })
}

pub fn backfill_match_facts(conn: &Connection) -> AppResult<()> {
    with_savepoint(conn, "sp_backfill_match_facts", || {
        let mut stmt = conn
            .prepare("SELECT match_id, puuid, played_at, detail_json FROM match_details_cache")
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| AppError::Storage(e.to_string()))?;

        let mut cached = Vec::new();
        for r in rows {
            cached.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }

        for (match_id, puuid, played_at, detail_json) in cached {
            if let Ok(detail) = serde_json::from_str::<Value>(&detail_json) {
                upsert_match_facts_inner(
                    conn, &match_id, &puuid, &played_at, &detail, false, None,
                )?;
            }
        }
        recompute_jungle_baselines(conn)?;
        Ok(())
    })
}

#[cfg(test)]
pub fn cache_match_record(
    conn: &Connection,
    match_id: &str,
    puuid: &str,
    played_at: &str,
    summary: &Value,
    detail: &Value,
) -> AppResult<()> {
    cache_match_record_with_options(
        conn, match_id, puuid, played_at, summary, detail, None, true,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn cache_match_record_with_options(
    conn: &Connection,
    match_id: &str,
    puuid: &str,
    played_at: &str,
    summary: &Value,
    detail: &Value,
    timings: Option<&crate::patch_pack::ObjectiveTimingsConfig>,
    recompute_baselines: bool,
) -> AppResult<()> {
    let summary_json =
        serde_json::to_string(summary).map_err(|e| AppError::Storage(e.to_string()))?;
    let detail_json =
        serde_json::to_string(detail).map_err(|e| AppError::Storage(e.to_string()))?;
    conn.execute(
        "INSERT INTO match_details_cache (match_id, puuid, played_at, summary_json, detail_json)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(match_id) DO UPDATE SET puuid = excluded.puuid, summary_json = excluded.summary_json, detail_json = excluded.detail_json",
        params![match_id, puuid, played_at, summary_json, detail_json],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    with_savepoint(conn, "sp_upsert_match_facts", || {
        upsert_match_facts_inner(
            conn,
            match_id,
            puuid,
            played_at,
            detail,
            recompute_baselines,
            timings,
        )
    })?;
    Ok(())
}

pub fn list_cached_matches(
    conn: &Connection,
    puuid_filter: Option<&str>,
    limit: usize,
) -> AppResult<(Vec<Value>, Vec<Value>)> {
    let filter_puuid = puuid_filter.map(str::trim).filter(|s| !s.is_empty());
    let (sql, bound_puuid): (&str, Option<&str>) = if let Some(p) = filter_puuid {
        (
            "SELECT summary_json, detail_json FROM match_details_cache WHERE puuid = ?1 ORDER BY played_at DESC LIMIT ?2",
            Some(p),
        )
    } else {
        (
            "SELECT summary_json, detail_json FROM match_details_cache ORDER BY played_at DESC LIMIT ?1",
            None,
        )
    };

    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut rows_out: Vec<(String, String)> = Vec::new();
    if let Some(p) = bound_puuid {
        let rows = stmt
            .query_map(params![p, limit as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            rows_out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    } else {
        let rows = stmt
            .query_map(params![limit as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            rows_out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    }

    let mut summaries = Vec::new();
    let mut details = Vec::new();
    for (s, d) in rows_out {
        if let (Ok(sv), Ok(dv)) = (
            serde_json::from_str::<Value>(&s),
            serde_json::from_str::<Value>(&d),
        ) {
            summaries.push(sv);
            details.push(dv);
        }
    }
    Ok((summaries, details))
}

pub fn get_cached_match_detail(
    conn: &Connection,
    match_id: &str,
    puuid: &str,
) -> AppResult<Option<Value>> {
    let mut stmt = conn
        .prepare("SELECT detail_json FROM match_details_cache WHERE match_id = ?1 AND puuid = ?2")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut rows = stmt
        .query(params![match_id, puuid])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    if let Some(row) = rows.next().map_err(|e| AppError::Storage(e.to_string()))? {
        let json: String = row.get(0).map_err(|e| AppError::Storage(e.to_string()))?;
        Ok(serde_json::from_str::<Value>(&json).ok())
    } else {
        Ok(None)
    }
}

pub fn list_climb_goals(conn: &Connection) -> AppResult<Vec<ClimbGoalRecord>> {
    let mut stmt = conn
        .prepare("SELECT payload FROM climb_goals_v2 ORDER BY updated_at DESC")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut out = Vec::new();
    for row in rows {
        let raw = row.map_err(|e| AppError::Storage(e.to_string()))?;
        if let Ok(goal) = serde_json::from_str::<ClimbGoalRecord>(&raw) {
            out.push(goal);
        }
    }
    Ok(out)
}

pub fn upsert_climb_goal(conn: &Connection, goal: &ClimbGoalRecord) -> AppResult<()> {
    let payload = serde_json::to_string(goal).map_err(|e| AppError::Storage(e.to_string()))?;
    let updated_at = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO climb_goals_v2 (id, payload, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
        params![goal.id, payload, updated_at],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn delete_climb_goal(conn: &Connection, goal_id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM climb_goals_v2 WHERE id = ?1", params![goal_id])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

/// Atomically toggles a single Match Focus goal inside one SQLite transaction.
pub fn set_focus_goal(conn: &mut Connection, goal_id: &str) -> AppResult<Vec<ClimbGoalRecord>> {
    let tx = conn
        .transaction()
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut goals = list_climb_goals(&tx)?;
    if !goals.iter().any(|g| g.id == goal_id) {
        return Err(AppError::Storage(format!(
            "Climb goal not found: {goal_id}"
        )));
    }
    let target_was_focused = goals
        .iter()
        .find(|g| g.id == goal_id)
        .is_some_and(|g| g.is_focus_goal);
    let updated_at = chrono::Utc::now().to_rfc3339();

    for goal in &mut goals {
        let next_focus = if target_was_focused {
            false
        } else {
            goal.id == goal_id
        };
        if goal.is_focus_goal != next_focus {
            goal.is_focus_goal = next_focus;
            let payload =
                serde_json::to_string(goal).map_err(|e| AppError::Storage(e.to_string()))?;
            tx.execute(
                "UPDATE climb_goals_v2 SET payload = ?1, updated_at = ?2 WHERE id = ?3",
                params![payload, updated_at, goal.id],
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
    }
    tx.commit().map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(goals)
}

pub fn save_meta_snapshot(
    conn: &Connection,
    patch: &str,
    region: &str,
    snapshot: &Value,
) -> AppResult<()> {
    let payload = serde_json::to_string(snapshot).map_err(|e| AppError::Storage(e.to_string()))?;
    let updated_at = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO meta_snapshots (id, patch_version, region, payload, updated_at)
         VALUES ('latest_high_elo', ?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET patch_version = excluded.patch_version, region = excluded.region, payload = excluded.payload, updated_at = excluded.updated_at",
        params![patch, region.to_uppercase(), payload, updated_at],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

fn normalize_major_minor(patch: &str) -> String {
    let mut parts = patch.trim().split('.');
    match (parts.next(), parts.next()) {
        (Some(maj), Some(min)) if !maj.is_empty() && !min.is_empty() => format!("{maj}.{min}"),
        _ => patch.trim().to_string(),
    }
}

pub fn load_meta_snapshot_for(
    conn: &Connection,
    expected_patch: Option<&str>,
    expected_region: Option<&str>,
) -> AppResult<Option<Value>> {
    let mut stmt = conn
        .prepare("SELECT patch_version, region, payload FROM meta_snapshots WHERE id = 'latest_high_elo'")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    if let Some(row) = rows.next().map_err(|e| AppError::Storage(e.to_string()))? {
        let saved_patch: String = row.get(0).map_err(|e| AppError::Storage(e.to_string()))?;
        let saved_region: String = row.get(1).map_err(|e| AppError::Storage(e.to_string()))?;
        let json: String = row.get(2).map_err(|e| AppError::Storage(e.to_string()))?;
        if let Some(req_patch) = expected_patch.map(str::trim).filter(|s| !s.is_empty()) {
            if normalize_major_minor(&saved_patch) != normalize_major_minor(req_patch) {
                return Ok(None);
            }
        }
        if let Some(req_region) = expected_region.map(str::trim).filter(|s| !s.is_empty()) {
            if !saved_region.eq_ignore_ascii_case(req_region) {
                return Ok(None);
            }
        }
        Ok(serde_json::from_str::<Value>(&json).ok())
    } else {
        Ok(None)
    }
}

#[cfg(test)]
pub fn load_meta_snapshot(conn: &Connection) -> AppResult<Option<Value>> {
    load_meta_snapshot_for(conn, None, None)
}

pub fn load_high_elo_match_samples(
    conn: &Connection,
    patch: &str,
    region: &str,
) -> AppResult<Vec<(String, Value)>> {
    let mm = normalize_major_minor(patch);
    let reg = region.trim().to_uppercase();
    let mut stmt = conn
        .prepare(
            "SELECT match_id, payload FROM high_elo_match_samples
             WHERE patch_major_minor = ?1 AND region = ?2
             ORDER BY sampled_at DESC
             LIMIT 120",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut rows = stmt
        .query(params![mm, reg])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| AppError::Storage(e.to_string()))? {
        let match_id: String = row.get(0).map_err(|e| AppError::Storage(e.to_string()))?;
        let raw: String = row.get(1).map_err(|e| AppError::Storage(e.to_string()))?;
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            out.push((match_id, val));
        }
    }
    Ok(out)
}

fn parse_major_minor_pair(patch: &str) -> Option<(u32, u32)> {
    let mut parts = patch.trim().split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    Some((major, minor))
}

pub fn save_high_elo_match_samples(
    conn: &Connection,
    region: &str,
    samples: &[(String, String, Value)],
) -> AppResult<()> {
    let reg = region.trim().to_uppercase();
    let now = chrono::Utc::now().to_rfc3339();
    let mut touched_patches: Vec<String> = Vec::new();
    for (match_id, patch_str, val) in samples {
        let mm = normalize_major_minor(patch_str);
        if mm.is_empty() {
            continue;
        }
        if !touched_patches.contains(&mm) {
            touched_patches.push(mm.clone());
        }
        let payload = serde_json::to_string(val).map_err(|e| AppError::Storage(e.to_string()))?;
        conn.execute(
            "INSERT INTO high_elo_match_samples (match_id, patch_major_minor, region, payload, sampled_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(match_id) DO UPDATE SET
                patch_major_minor = excluded.patch_major_minor,
                region = excluded.region,
                payload = excluded.payload,
                sampled_at = excluded.sampled_at",
            params![match_id, mm, reg, payload, now],
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    // Prune only patches strictly older than the newest stored major.minor (never wipe newer real-patch rows).
    let mut stmt = conn
        .prepare("SELECT DISTINCT patch_major_minor FROM high_elo_match_samples")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let stored_patches: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| AppError::Storage(e.to_string()))?
        .filter_map(Result::ok)
        .collect();
    if let Some(max_ver) = stored_patches
        .iter()
        .filter_map(|p| parse_major_minor_pair(p))
        .max()
    {
        for p in stored_patches {
            if let Some(pair) = parse_major_minor_pair(&p) {
                if pair < max_ver {
                    conn.execute(
                        "DELETE FROM high_elo_match_samples WHERE patch_major_minor = ?1",
                        params![p],
                    )
                    .map_err(|e| AppError::Storage(e.to_string()))?;
                }
            }
        }
    }

    for mm in touched_patches {
        conn.execute(
            "DELETE FROM high_elo_match_samples
             WHERE patch_major_minor = ?1 AND region = ?2
               AND match_id NOT IN (
                 SELECT match_id FROM high_elo_match_samples
                 WHERE patch_major_minor = ?1 AND region = ?2
                 ORDER BY sampled_at DESC
                 LIMIT 120
               )",
            params![mm, reg],
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    }
    Ok(())
}

pub fn tier_rank_to_absolute_lp(tier: &str, rank: &str, lp: i32) -> i32 {
    let normalized = tier.trim().to_uppercase();
    let is_apex = matches!(normalized.as_str(), "MASTER" | "GRANDMASTER" | "CHALLENGER");
    let tier_base = match normalized.as_str() {
        "IRON" => 0,
        "BRONZE" => 400,
        "SILVER" => 800,
        "GOLD" => 1200,
        "PLATINUM" => 1600,
        "EMERALD" => 2000,
        "DIAMOND" => 2400,
        "MASTER" | "GRANDMASTER" | "CHALLENGER" => 2800,
        _ => 1200,
    };
    let div_offset = if is_apex {
        0
    } else {
        match rank.trim().to_uppercase().as_str() {
            "IV" => 0,
            "III" => 100,
            "II" => 200,
            "I" => 300,
            _ => 0,
        }
    };
    tier_base + div_offset + lp
}

pub fn has_lp_snapshot_for_match(conn: &Connection, match_id: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM lp_history WHERE match_id = ?1)",
        params![match_id],
        |row| row.get::<_, i64>(0),
    )
    .map(|v| v != 0)
    .unwrap_or(false)
}

pub fn get_latest_lp_snapshot(conn: &Connection) -> AppResult<Option<LpHistoryRecord>> {
    let mut stmt = conn
        .prepare(
            "SELECT timestamp, tier, rank, league_points, absolute_lp, win, match_id, total_games
             FROM lp_history ORDER BY id DESC LIMIT 1",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut rows = stmt
        .query_map([], |row| {
            Ok(LpHistoryRecord {
                timestamp: row.get(0)?,
                tier: row.get(1)?,
                rank: row.get(2)?,
                league_points: row.get(3)?,
                absolute_lp: row.get(4)?,
                win: row.get::<_, Option<i64>>(5)?.map(|v| v != 0),
                match_id: row.get(6)?,
                total_games: row.get(7)?,
            })
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;
    if let Some(first) = rows.next() {
        Ok(Some(first.map_err(|e| AppError::Storage(e.to_string()))?))
    } else {
        Ok(None)
    }
}

pub fn append_lp_snapshot(conn: &Connection, rec: &LpHistoryRecord) -> AppResult<()> {
    let win_int = rec.win.map(|w| if w { 1_i64 } else { 0_i64 });
    conn.execute(
        "INSERT OR IGNORE INTO lp_history (
            timestamp, tier, rank, league_points, absolute_lp, win, match_id, total_games
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            rec.timestamp,
            rec.tier,
            rec.rank,
            rec.league_points,
            rec.absolute_lp,
            win_int,
            rec.match_id,
            rec.total_games
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn list_lp_history(conn: &Connection, limit: usize) -> AppResult<Vec<LpHistoryRecord>> {
    let mut stmt = conn
        .prepare(
            "SELECT timestamp, tier, rank, league_points, absolute_lp, win, match_id, total_games
             FROM lp_history ORDER BY id DESC LIMIT ?1",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let rows = stmt
        .query_map(params![limit as i64], |row| {
            Ok(LpHistoryRecord {
                timestamp: row.get(0)?,
                tier: row.get(1)?,
                rank: row.get(2)?,
                league_points: row.get(3)?,
                absolute_lp: row.get(4)?,
                win: row.get::<_, Option<i64>>(5)?.map(|v| v != 0),
                match_id: row.get(6)?,
                total_games: row.get(7)?,
            })
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| AppError::Storage(e.to_string()))?);
    }
    out.reverse();
    Ok(out)
}
