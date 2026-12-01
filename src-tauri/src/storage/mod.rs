pub mod coaching;
pub mod keyring;
pub mod matches;
pub mod recordings;
pub mod schema;
pub mod settings;

pub use coaching::*;
pub use keyring::*;
pub use matches::*;
pub use recordings::*;
pub use schema::*;
pub use settings::*;

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};
    use std::collections::{HashMap, HashSet};

    #[test]
    fn migrations_reject_newer_schema_downgrade() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        conn.pragma_update(None, "user_version", MAX_KNOWN_SCHEMA_VERSION + 5)
            .expect("set future user_version");
        let err = run_migrations(&conn).expect_err("newer schema should error on downgrade");
        assert!(err.to_string().contains("newer than supported"));
    }

    #[test]
    fn migrations_are_idempotent_and_persist_settings() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("first migration");
        run_migrations(&conn).expect("second migration");

        let custom = UserSettings {
            riot_id: "Jungler#EUW".to_string(),
            region: "EUW1".to_string(),
            target_division: "DIAMOND IV".to_string(),
            ..Default::default()
        };
        save_settings(&conn, &custom).expect("save settings");

        let loaded = load_settings(&conn).expect("load settings");
        assert_eq!(loaded.riot_id, "Jungler#EUW");
        assert_eq!(loaded.target_division, "DIAMOND IV");
        assert_eq!(loaded.update_mode, "manual");
        assert_eq!(loaded.riot_api_proxy_url, "");
    }

    #[test]
    fn persists_climb_goals_and_meta_snapshots() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("migrations");

        let goal = ClimbGoalRecord {
            id: "goal-1".to_string(),
            role: "jungle".to_string(),
            target_division: "PLATINUM IV".to_string(),
            metric: "csPerMin".to_string(),
            title: "Hit 6.6 CS/min".to_string(),
            target_value: 6.6,
            current_value: 5.9,
            unit: "CS/m".to_string(),
            lower_is_better: false,
            status: "active".to_string(),
            source: "auto".to_string(),
            created_at: "2026-11-26T20:00:00Z".to_string(),
            is_focus_goal: false,
        };

        upsert_climb_goal(&conn, &goal).expect("upsert goal");
        let goals = list_climb_goals(&conn).expect("list goals");
        assert_eq!(goals.len(), 1);
        assert_eq!(goals[0].title, "Hit 6.6 CS/min");

        // Pre-v0.4.0 JSON rows without isFocusGoal must deserialize safely with default false
        conn.execute(
            "INSERT INTO climb_goals_v2 (id, payload, updated_at) VALUES (?1, ?2, ?3)",
            params![
                "legacy-goal",
                r#"{"id":"legacy-goal","targetDivision":"GOLD IV","metric":"csPerMin","title":"Legacy Goal","targetValue":6.0,"currentValue":5.5,"unit":"CS/m","lowerIsBetter":false,"status":"active","source":"custom","createdAt":"2026-11-26T10:00:00Z"}"#,
                "2026-11-26T10:00:00Z"
            ],
        )
        .expect("insert legacy goal");
        let with_legacy = list_climb_goals(&conn).expect("list with legacy");
        let legacy = with_legacy
            .iter()
            .find(|g| g.id == "legacy-goal")
            .expect("legacy goal present");
        assert!(!legacy.is_focus_goal);

        delete_climb_goal(&conn, "goal-1").expect("delete goal");
        delete_climb_goal(&conn, "legacy-goal").expect("delete legacy goal");
        assert!(list_climb_goals(&conn).expect("list empty").is_empty());

        let snap = serde_json::json!({ "patch": "16.1", "sampleMatches": 12 });
        save_meta_snapshot(&conn, "16.1.1", "EUW1", &snap).expect("save snapshot");
        let loaded_snap = load_meta_snapshot(&conn).expect("load snapshot").unwrap();
        assert_eq!(loaded_snap["sampleMatches"], 12);
        assert!(load_meta_snapshot_for(&conn, Some("16.1.2"), Some("euw1"))
            .expect("matching major.minor+region")
            .is_some());
        assert!(load_meta_snapshot_for(&conn, Some("16.2.1"), Some("EUW1"))
            .expect("stale patch filtered")
            .is_none());
        assert!(load_meta_snapshot_for(&conn, Some("16.1.1"), Some("KR"))
            .expect("other region filtered")
            .is_none());

        save_high_elo_match_samples(
            &conn,
            "EUW1",
            &[(
                "EUW1_1".to_string(),
                "16.1".to_string(),
                serde_json::json!({ "ok": true }),
            )],
        )
        .expect("save match sample");
        assert_eq!(
            load_high_elo_match_samples(&conn, "16.1.2", "EUW1")
                .expect("load match sample")
                .len(),
            1
        );
        save_high_elo_match_samples(
            &conn,
            "EUW1",
            &[(
                "EUW1_2".to_string(),
                "16.2".to_string(),
                serde_json::json!({ "ok": true }),
            )],
        )
        .expect("prune old patch");
        assert!(load_high_elo_match_samples(&conn, "16.1.1", "EUW1")
            .expect("old patch pruned")
            .is_empty());
        // Saving an older-patch sample later must NOT wipe newer stored patch samples
        save_high_elo_match_samples(
            &conn,
            "EUW1",
            &[(
                "EUW1_3".to_string(),
                "16.1".to_string(),
                serde_json::json!({ "ok": true }),
            )],
        )
        .expect("save older patch does not wipe newer");
        assert_eq!(
            load_high_elo_match_samples(&conn, "16.2.1", "EUW1")
                .expect("newer patch preserved")
                .len(),
            1
        );

        let lp = LpHistoryRecord {
            timestamp: "2026-11-26T20:00:00Z".to_string(),
            tier: "GOLD".to_string(),
            rank: "II".to_string(),
            league_points: 64,
            absolute_lp: tier_rank_to_absolute_lp("GOLD", "II", 64),
            win: Some(true),
            match_id: Some("EUW1_TEST".to_string()),
            total_games: Some(18),
        };
        assert_eq!(lp.absolute_lp, 1464);
        append_lp_snapshot(&conn, &lp).expect("append lp");
        let hist = list_lp_history(&conn, 10).expect("list lp");
        assert_eq!(hist.len(), 1);
        assert_eq!(tier_rank_to_absolute_lp("MASTER", "I", 180), 2980);
        assert_eq!(tier_rank_to_absolute_lp("DIAMOND", "I", 99), 2799);
    }

    #[test]
    fn user_version_migrates_fact_tables_backfills_and_sets_focus_atomically() {
        let mut conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("migrate v2");

        let user_ver: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .expect("read user_version");
        assert_eq!(user_ver, MAX_KNOWN_SCHEMA_VERSION);

        let sample_detail = serde_json::json!({
            "matchId": "EUW1_9001",
            "championId": 234,
            "championName": "Viego",
            "win": true,
            "durationSeconds": 1800,
            "mapSide": "blue",
            "playerParticipantId": 2,
            "kills": 7,
            "deaths": 2,
            "assists": 6,
            "cs": 204,
            "visionScore": 30,
            "controlWardsBought": 4,
            "teamKills": 22,
            "teamObjectives": 5,
            "enemyObjectives": 2,
            "frames": [
                { "minute": 4, "cs": 28, "totalGold": 1500, "xp": 1400, "enemyJunglerGold": 1300, "enemyJunglerXp": 1250 },
                { "minute": 10, "cs": 71, "totalGold": 4000, "xp": 4300, "enemyJunglerGold": 3500, "enemyJunglerXp": 3900 },
                { "minute": 15, "cs": 106, "totalGold": 6300, "xp": 7100, "enemyJunglerGold": 5400, "enemyJunglerXp": 6400 }
            ],
            "events": [
                { "type": "WARD_PLACED", "timestampSec": 80, "creatorId": 2, "wardType": "YELLOW_TRINKET", "position": { "x": 7000, "y": 7000 } },
                { "type": "CHAMPION_KILL", "timestampSec": 270, "killerId": 6, "victimId": 2 }
            ]
        });
        let summary_stub = serde_json::json!({ "matchId": "EUW1_9001" });
        cache_match_record(
            &conn,
            "EUW1_9001",
            "puuid-1",
            "2026-11-27T01:00:00Z",
            &summary_stub,
            &sample_detail,
        )
        .expect("cache match");
        let short_remake = serde_json::json!({
            "matchId": "EUW1_REMAKE",
            "championId": 32,
            "championName": "Amumu",
            "win": false,
            "durationSeconds": 195,
            "mapSide": "blue",
            "playerParticipantId": 2,
            "kills": 0,
            "deaths": 0,
            "assists": 0,
            "cs": 14,
            "visionScore": 2,
            "controlWardsBought": 0,
            "teamKills": 0,
            "teamObjectives": 0,
            "enemyObjectives": 0,
            "frames": [],
            "events": []
        });
        cache_match_record(
            &conn,
            "EUW1_REMAKE",
            "puuid-1",
            "2026-11-27T00:45:00Z",
            &serde_json::json!({ "matchId": "EUW1_REMAKE" }),
            &short_remake,
        )
        .expect("cache remake");
        // Insert a corrupt row to verify per-row list_cached_matches skips mismatched rows
        conn.execute(
            "INSERT INTO match_details_cache (match_id, puuid, played_at, summary_json, detail_json)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                "EUW1_CORRUPT",
                "puuid-1",
                "2026-11-27T00:30:00Z",
                "{valid:false",
                r#"{"matchId":"EUW1_CORRUPT"}"#
            ],
        )
        .expect("insert corrupt cache row");
        let (summaries, details) = list_cached_matches(&conn, Some("puuid-1"), 10).expect("list");
        assert_eq!(summaries.len(), 2);
        assert_eq!(details.len(), 2);

        let fact_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM matches_fact", [], |r| r.get(0))
            .expect("fact count");
        let cs4: Option<i64> = conn
            .query_row(
                "SELECT cs_at_4 FROM match_metrics WHERE match_id = 'EUW1_9001'",
                [],
                |r| r.get(0),
            )
            .expect("cs4");
        let remake_gd15: Option<i64> = conn
            .query_row(
                "SELECT gold_diff_at_15 FROM match_metrics WHERE match_id = 'EUW1_REMAKE'",
                [],
                |r| r.get(0),
            )
            .expect("remake gd15");
        let remake_obj: Option<i64> = conn
            .query_row(
                "SELECT objective_share_pct FROM match_metrics WHERE match_id = 'EUW1_REMAKE'",
                [],
                |r| r.get(0),
            )
            .expect("remake obj");
        let mistake_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mistake_hits WHERE match_id = 'EUW1_9001'",
                [],
                |r| r.get(0),
            )
            .expect("mistake_hits count");
        let baseline_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM baselines", [], |r| r.get(0))
            .expect("baselines count");
        assert_eq!(fact_count, 2);
        assert_eq!(cs4, Some(28));
        assert_eq!(remake_gd15, None);
        assert_eq!(remake_obj, None);
        assert_eq!(mistake_count, 1);
        assert_eq!(baseline_count, 7);

        let learning =
            load_personal_learning_summary_for_account(&conn, None).expect("load learning summary");
        assert_eq!(learning.jungle_match_count, 1);
        assert_eq!(learning.baselines.len(), 7);
        assert!(learning
            .mistake_signatures
            .iter()
            .any(|m| m.detector_id == "pre_obj_death" && m.hit_matches == 1));

        // Off-role (e.g., BOTTOM ADC) games persist role='BOTTOM' and stay excluded from jungle mistakes/baselines
        let adc_game = serde_json::json!({
            "matchId": "EUW1_ADC",
            "role": "BOTTOM",
            "championId": 222,
            "championName": "Jinx",
            "win": true,
            "durationSeconds": 1800,
            "mapSide": "blue",
            "playerParticipantId": 4,
            "kills": 9,
            "deaths": 3,
            "assists": 7,
            "cs": 260,
            "visionScore": 18,
            "controlWardsBought": 1,
            "teamKills": 24,
            "teamObjectives": 3,
            "enemyObjectives": 2,
            "frames": [],
            "events": [
                { "type": "CHAMPION_KILL", "timestampSec": 270, "killerId": 6, "victimId": 4 }
            ]
        });
        cache_match_record(
            &conn,
            "EUW1_ADC",
            "puuid-1",
            "2026-11-27T01:30:00Z",
            &serde_json::json!({ "matchId": "EUW1_ADC", "role": "BOTTOM" }),
            &adc_game,
        )
        .expect("cache off-role match");
        let stored_role: String = conn
            .query_row(
                "SELECT role FROM matches_fact WHERE match_id = 'EUW1_ADC'",
                [],
                |r| r.get(0),
            )
            .expect("stored role");
        let jg_mistakes_on_adc: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mistake_hits WHERE match_id = 'EUW1_ADC' AND detector_id NOT LIKE 'adc_%'",
                [],
                |r| r.get(0),
            )
            .expect("zero jungle mistakes on adc");
        let adc_mistakes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM mistake_hits WHERE match_id = 'EUW1_ADC' AND detector_id = 'adc_pre_obj_death'",
                [],
                |r| r.get(0),
            )
            .expect("adc mistakes");
        let baseline_n: i64 = conn
            .query_row(
                "SELECT sample_n FROM baselines WHERE key = 'cs_per_min'",
                [],
                |r| r.get(0),
            )
            .expect("baseline sample_n");
        assert_eq!(stored_role, "BOTTOM");
        assert_eq!(jg_mistakes_on_adc, 0);
        assert_eq!(adc_mistakes, 1);
        assert_eq!(baseline_n, 1);
        let jg_snap = load_personal_learning_summary_for_role(&conn, Some("puuid-1"), "JUNGLE")
            .expect("jungle isolated");
        let adc_snap = load_personal_learning_summary_for_role(&conn, Some("puuid-1"), "BOTTOM")
            .expect("adc isolated");
        assert_eq!(jg_snap.jungle_match_count, 1);
        assert_eq!(adc_snap.jungle_match_count, 1);
        assert!(jg_snap
            .mistake_signatures
            .iter()
            .all(|s| !s.detector_id.starts_with("adc_")));
        assert!(adc_snap
            .mistake_signatures
            .iter()
            .any(|s| s.detector_id == "adc_pre_obj_death"));

        // Clearing all jungle matches and keeping only off-role clears stale baselines (n == 0)
        let conn_offrole_only = Connection::open_in_memory().expect("in-memory sqlite offrole");
        run_migrations(&conn_offrole_only).expect("migrations offrole");
        upsert_match_facts(&conn_offrole_only, "EUW1_STALE", "p", "2026-11-27T01:00:00Z", &serde_json::json!({
            "matchId": "EUW1_STALE", "role": "JUNGLE", "championId": 32, "championName": "Amumu",
            "win": true, "durationSeconds": 1800, "mapSide": "blue", "playerParticipantId": 2,
            "kills": 2, "deaths": 1, "assists": 5, "cs": 180, "visionScore": 20, "controlWardsBought": 2,
            "teamKills": 10, "teamObjectives": 3, "enemyObjectives": 1, "frames": [], "events": []
        })).expect("seed stale jungle");
        assert!(
            conn_offrole_only
                .query_row("SELECT COUNT(*) FROM baselines", [], |r| r.get::<_, i64>(0))
                .expect("count seeded")
                >= 5
        );
        assert!(
            conn_offrole_only
                .query_row(
                    "SELECT COUNT(*) FROM baselines WHERE key = 'gold_diff_at_15'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .expect("gd15 omitted without m15 frame")
                == 0
        );
        conn_offrole_only
            .execute("DELETE FROM matches_fact", [])
            .expect("delete fact");
        upsert_match_facts(
            &conn_offrole_only,
            "EUW1_ONLY_ADC",
            "p",
            "2026-11-27T02:00:00Z",
            &adc_game,
        )
        .expect("insert adc only");
        assert_eq!(
            conn_offrole_only
                .query_row("SELECT COUNT(*) FROM baselines", [], |r| r.get::<_, i64>(0))
                .expect("cleared stale baselines"),
            0
        );

        // Unmigrated database returns empty summary cleanly; all 5 detectors + remake/off-role filtering work
        let uninit_conn = Connection::open_in_memory().expect("uninit sqlite");
        let empty_summary = load_personal_learning_summary_for_account(&uninit_conn, None)
            .expect("uninit returns empty ok");
        assert_eq!(empty_summary.jungle_match_count, 0);
        assert!(empty_summary.baselines.is_empty());
        assert!(empty_summary.mistake_signatures.is_empty());

        let m13_conn = Connection::open_in_memory().expect("m13 test sqlite");
        run_migrations(&m13_conn).expect("migrate m13");
        // 1) Jungle game triggering all 5 detectors with unsorted death events (520s before 210s)
        let bad_jg_detail = serde_json::json!({
            "matchId": "EUW1_ALL5",
            "role": "JUNGLE",
            "championId": 104,
            "championName": "Graves",
            "win": false,
            "durationSeconds": 1500,
            "mapSide": "blue",
            "playerParticipantId": 2,
            "kills": 1,
            "deaths": 5,
            "assists": 2,
            "cs": 110,
            "visionScore": 10,
            "controlWardsBought": 1,
            "teamKills": 10,
            "teamObjectives": 1,
            "enemyObjectives": 4,
            "frames": [
                { "minute": 15, "cs": 70, "totalGold": 4200, "enemyJunglerGold": 4850, "xp": 5100, "enemyJunglerXp": 5700 }
            ],
            "events": [
                { "type": "ELITE_MONSTER_KILL", "timestampSec": 560, "killerTeamId": 200 },
                { "type": "CHAMPION_KILL", "timestampSec": 520, "victimId": 2 },
                { "type": "CHAMPION_KILL", "timestampSec": 210, "victimId": 2 }
            ]
        });
        // 2) Remake jungle game (<300s) that must NOT count in baselines or detectors
        let remake_jg_detail = serde_json::json!({
            "matchId": "EUW1_REMAKE",
            "role": "JUNGLE",
            "championId": 64,
            "championName": "LeeSin",
            "win": false,
            "durationSeconds": 195,
            "mapSide": "blue",
            "playerParticipantId": 2,
            "kills": 0,
            "deaths": 2,
            "assists": 0,
            "cs": 12,
            "visionScore": 1,
            "controlWardsBought": 0,
            "teamKills": 0,
            "teamObjectives": 0,
            "enemyObjectives": 0,
            "frames": [],
            "events": [
                { "type": "CHAMPION_KILL", "timestampSec": 120, "victimId": 2 },
                { "type": "CHAMPION_KILL", "timestampSec": 170, "victimId": 2 }
            ]
        });
        upsert_match_facts(
            &m13_conn,
            "EUW1_ALL5",
            "p",
            "2026-11-27T04:00:00Z",
            &bad_jg_detail,
        )
        .expect("insert all5");
        upsert_match_facts(
            &m13_conn,
            "EUW1_REMAKE",
            "p",
            "2026-11-27T05:00:00Z",
            &remake_jg_detail,
        )
        .expect("insert remake");
        upsert_match_facts(
            &m13_conn,
            "EUW1_ADC_IGN",
            "p",
            "2026-11-27T06:00:00Z",
            &adc_game,
        )
        .expect("insert adc ignore");

        let m13_summary =
            load_personal_learning_summary_for_account(&m13_conn, None).expect("load m13 summary");
        assert_eq!(m13_summary.jungle_match_count, 1);
        assert_eq!(m13_summary.mistake_signatures.len(), 5);
        let early_sig = m13_summary
            .mistake_signatures
            .iter()
            .find(|s| s.detector_id == "early_death_before_10")
            .expect("early_death_before_10 detected");
        assert_eq!(early_sig.last_timestamp_sec, 520);
        let gd_row = m13_summary
            .baselines
            .iter()
            .find(|b| b.key == "gold_diff_at_15")
            .expect("gd15 row");
        assert_eq!(gd_row.sample_n, 1);
        assert!((gd_row.value - (-650.0)).abs() < 0.01);

        // Account scoping isolates alt accounts so other accounts' leaks never bleed over
        upsert_match_facts(
            &m13_conn,
            "EUW1_ALT_CLEAN",
            "alt-puuid",
            "2026-11-27T07:00:00Z",
            &serde_json::json!({
                "matchId": "EUW1_ALT_CLEAN",
                "role": "JUNGLE",
                "championId": 32,
                "championName": "Amumu",
                "win": true,
                "durationSeconds": 1800,
                "mapSide": "blue",
                "playerParticipantId": 2,
                "kills": 6,
                "deaths": 0,
                "assists": 10,
                "cs": 216,
                "visionScore": 30,
                "controlWardsBought": 4,
                "teamKills": 18,
                "teamObjectives": 4,
                "enemyObjectives": 1,
                "frames": [],
                "events": []
            }),
        )
        .expect("insert clean alt game");
        let alt_summary = load_personal_learning_summary_for_account(&m13_conn, Some("alt-puuid"))
            .expect("load alt summary");
        assert_eq!(alt_summary.jungle_match_count, 1);
        assert!(alt_summary.mistake_signatures.is_empty());
        let alt_cs = alt_summary
            .baselines
            .iter()
            .find(|b| b.key == "cs_per_min")
            .expect("alt cs");
        assert!((alt_cs.value - 7.2).abs() < 0.05);

        // Atomic focus toggle across multiple goals + error on unknown ID
        let g1 = ClimbGoalRecord {
            id: "g1".to_string(),
            role: "jungle".to_string(),
            target_division: "PLATINUM IV".to_string(),
            metric: "csPerMin".to_string(),
            title: "G1".to_string(),
            target_value: 6.6,
            current_value: 6.0,
            unit: "CS/m".to_string(),
            lower_is_better: false,
            status: "active".to_string(),
            source: "auto".to_string(),
            created_at: "2026-11-27T00:00:00Z".to_string(),
            is_focus_goal: true,
        };
        let g2 = ClimbGoalRecord {
            id: "g2".to_string(),
            title: "G2".to_string(),
            is_focus_goal: false,
            ..g1.clone()
        };
        upsert_climb_goal(&conn, &g1).expect("g1");
        upsert_climb_goal(&conn, &g2).expect("g2");

        assert!(set_focus_goal(&mut conn, "nonexistent-id").is_err());
        let goals_after_err = list_climb_goals(&conn).expect("goals intact");
        let g1_intact = goals_after_err.iter().find(|g| g.id == "g1").unwrap();
        assert!(g1_intact.is_focus_goal);

        let switched = set_focus_goal(&mut conn, "g2").expect("focus g2");
        let g1_switched = switched.iter().find(|g| g.id == "g1").unwrap();
        let g2_switched = switched.iter().find(|g| g.id == "g2").unwrap();
        assert!(!g1_switched.is_focus_goal);
        assert!(g2_switched.is_focus_goal);

        let cleared = set_focus_goal(&mut conn, "g2").expect("unfocus g2");
        assert!(cleared.iter().all(|g| !g.is_focus_goal));
    }

    #[test]
    fn v3_to_v4_migration_adds_role_clears_offrole_mistakes_and_recomputes_baselines() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite v3");
        conn.execute_batch(
            r#"
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE ddragon_cache (key TEXT PRIMARY KEY, patch_version TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE match_summaries (match_id TEXT PRIMARY KEY, puuid TEXT NOT NULL, champion_id INTEGER NOT NULL, win INTEGER NOT NULL, cs_per_min REAL NOT NULL, vision_per_min REAL NOT NULL, gd_at_15 INTEGER NOT NULL, played_at TEXT NOT NULL);
            CREATE TABLE match_details_cache (match_id TEXT PRIMARY KEY, puuid TEXT NOT NULL, played_at TEXT NOT NULL, summary_json TEXT NOT NULL, detail_json TEXT NOT NULL);
            CREATE TABLE climb_goals (id TEXT PRIMARY KEY, target_division TEXT NOT NULL, metric TEXT NOT NULL, title TEXT NOT NULL, target_value REAL NOT NULL, current_value REAL NOT NULL, unit TEXT NOT NULL, lower_is_better INTEGER NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, created_at TEXT NOT NULL);
            CREATE TABLE high_elo_meta (id INTEGER PRIMARY KEY AUTOINCREMENT, patch TEXT NOT NULL, region TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE lp_history (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, tier TEXT NOT NULL, rank TEXT NOT NULL, league_points INTEGER NOT NULL, absolute_lp INTEGER NOT NULL, win INTEGER, match_id TEXT);
            CREATE TABLE climb_goals_v2 (id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE matches_fact (match_id TEXT PRIMARY KEY, puuid TEXT NOT NULL, played_at TEXT NOT NULL, champion_id INTEGER NOT NULL, champion_name TEXT NOT NULL, win INTEGER NOT NULL, duration_sec INTEGER NOT NULL, map_side TEXT NOT NULL, kills INTEGER NOT NULL, deaths INTEGER NOT NULL, assists INTEGER NOT NULL);
            CREATE TABLE match_metrics (match_id TEXT PRIMARY KEY, cs_per_min REAL NOT NULL, cs_at_4 INTEGER, cs_at_5 INTEGER, cs_at_10 INTEGER, gold_diff_at_10 INTEGER, gold_diff_at_15 INTEGER, xp_diff_at_15 INTEGER, vision_per_min REAL NOT NULL, control_wards INTEGER NOT NULL, objective_share_pct INTEGER, kill_participation_pct INTEGER NOT NULL, early_deaths INTEGER NOT NULL, pre_obj_deaths INTEGER NOT NULL);
            CREATE TABLE match_events (id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, timestamp_sec INTEGER NOT NULL, event_type TEXT NOT NULL, killer_id INTEGER, victim_id INTEGER, x INTEGER, y INTEGER, monster_type TEXT, ward_type TEXT);
            CREATE TABLE mistake_hits (id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, detector_id TEXT NOT NULL, timestamp_sec INTEGER NOT NULL, severity TEXT NOT NULL, detail TEXT NOT NULL);
            CREATE TABLE baselines (key TEXT PRIMARY KEY, scope TEXT NOT NULL, value REAL NOT NULL, sample_n INTEGER NOT NULL, updated_at TEXT NOT NULL);
            PRAGMA user_version = 3;
            "#,
        )
        .expect("create v3 schema");

        let adc_detail = serde_json::json!({
            "matchId": "EUW1_V3_ADC",
            "role": "BOTTOM",
            "championId": 222,
            "championName": "Jinx",
            "win": true,
            "durationSeconds": 1800,
            "mapSide": "blue",
            "playerParticipantId": 4,
            "kills": 8,
            "deaths": 2,
            "assists": 6,
            "cs": 250,
            "visionScore": 15,
            "controlWardsBought": 1,
            "teamKills": 20,
            "teamObjectives": 3,
            "enemyObjectives": 2,
            "frames": [],
            "events": [
                { "type": "CHAMPION_KILL", "timestampSec": 270, "killerId": 6, "victimId": 4 }
            ]
        });
        conn.execute(
            "INSERT INTO match_details_cache (match_id, puuid, played_at, summary_json, detail_json)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                "EUW1_V3_ADC",
                "puuid-v3",
                "2026-11-27T01:00:00Z",
                r#"{"matchId":"EUW1_V3_ADC"}"#,
                adc_detail.to_string()
            ],
        )
        .expect("seed v3 cached match");
        conn.execute(
            "INSERT INTO mistake_hits (match_id, detector_id, timestamp_sec, severity, detail)
             VALUES ('EUW1_V3_ADC', 'pre_obj_death', 270, 'high', 'stale v3 mistake')",
            [],
        )
        .expect("seed stale mistake");
        conn.execute(
            "INSERT INTO baselines (key, scope, value, sample_n, updated_at)
             VALUES ('cs_per_min', 'global', 8.3, 1, '2026-11-27T01:00:00Z')",
            [],
        )
        .expect("seed stale baseline");

        run_migrations(&conn).expect("upgrade v3 to v10");
        let new_ver: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .expect("read new user_version");
        assert_eq!(new_ver, MAX_KNOWN_SCHEMA_VERSION);
        assert!(table_exists(&conn, "lesson_cards").expect("lesson_cards exists"));
        assert!(table_exists(&conn, "if_then_plans").expect("if_then_plans exists"));
        assert!(table_has_column(&conn, "matches_fact", "role").expect("check role col"));
        assert!(table_has_column(&conn, "match_metrics", "damage_share").expect("check dmg col"));
        let v4_role: String = conn
            .query_row(
                "SELECT role FROM matches_fact WHERE match_id = 'EUW1_V3_ADC'",
                [],
                |r| r.get(0),
            )
            .expect("migrated role");
        let v4_mistakes: i64 = conn
            .query_row("SELECT COUNT(*) FROM mistake_hits", [], |r| r.get(0))
            .expect("recomputed adc mistakes on v6");
        let v4_baselines: i64 = conn
            .query_row("SELECT COUNT(*) FROM baselines", [], |r| r.get(0))
            .expect("cleared jungle baselines");
        assert_eq!(v4_role, "BOTTOM");
        assert_eq!(v4_mistakes, 1); // adc_pre_obj_death detected for BOTTOM without contaminating Jungle
        assert_eq!(v4_baselines, 0);
        let jg_only = load_personal_learning_summary_for_role(&conn, None, "JUNGLE")
            .expect("jungle summary isolated");
        assert_eq!(jg_only.jungle_match_count, 0);
        let adc_only = load_personal_learning_summary_for_role(&conn, None, "BOTTOM")
            .expect("adc summary isolated");
        assert_eq!(adc_only.jungle_match_count, 1);
    }

    #[test]
    fn sanitizes_riot_api_keys_and_rejects_malformed_inputs() {
        let cleaned = sanitize_riot_api_key("\u{FEFF} RGAPI-ebfdd279-7797-492a-8aa5\u{200B}\n")
            .expect("valid key");
        assert_eq!(cleaned, "RGAPI-ebfdd279-7797-492a-8aa5");
        assert!(sanitize_riot_api_key("").is_err());
        assert!(sanitize_riot_api_key("not-a-riot-key").is_err());
        assert!(sanitize_riot_api_key("RGAPI-short").is_err());
    }

    #[test]
    fn recording_metadata_sync_offset_and_quota_evictions() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("migrate v3");

        let default_settings = load_settings(&conn).expect("default settings");
        assert!(!default_settings.recording.enabled);
        assert_eq!(default_settings.recording.preset, "720p30");
        assert_eq!(default_settings.recording.max_storage_gb, 5);

        let rec1 = RecordingRecord {
            id: "rec-1".to_string(),
            match_id: None,
            file_path: "C:\\tmp\\rec-1.mp4".to_string(),
            started_at: "2026-11-27T10:00:30Z".to_string(),
            ended_at: None,
            duration_sec: 0.0,
            size_bytes: 0,
            width: 1280,
            height: 720,
            fps: 30,
            preset: "720p30".to_string(),
            encoder_name: "NVIDIA H.264".to_string(),
            sync_offset_sec: 0.0,
            pinned: false,
            status: "recording".to_string(),
        };
        insert_recording_started(&conn, &rec1).expect("insert rec1");
        insert_recording_sync_point(&conn, "rec-1", 10.0, 22.0, "2026-11-27T10:00:22Z")
            .expect("pt1");
        insert_recording_sync_point(&conn, "rec-1", 120.0, 124.2, "2026-11-27T10:02:04Z")
            .expect("pt2");
        insert_recording_sync_point(&conn, "rec-1", 300.0, 304.0, "2026-11-27T10:05:04Z")
            .expect("pt3");

        let finalized = finalize_recording(
            &conn,
            "rec-1",
            "2026-11-27T10:35:30Z",
            2100.0,
            600_000_000,
            "ready",
        )
        .expect("finalize rec1")
        .expect("rec1 exists");
        assert!((finalized.sync_offset_sec - 4.2).abs() < 0.01);

        // Long 35m match whose gameCreation is 10:00:00Z must bind to rec1 via started_at
        let bound = bind_unlinked_recording_to_match(&conn, "EUW1_55555", "2026-11-27T10:00:00Z")
            .expect("bind rec1")
            .expect("bound row");
        assert_eq!(bound.match_id.as_deref(), Some("EUW1_55555"));

        let clip = RecordingClipRecord {
            id: "clip-1".to_string(),
            recording_id: "rec-1".to_string(),
            match_id: Some("EUW1_55555".to_string()),
            label: "Death before Dragon".to_string(),
            kind: "pre_obj_death".to_string(),
            game_time_sec: 310.0,
            start_sec: 298.0,
            end_sec: 316.0,
            pinned: true,
            created_at: "2026-11-27T10:36:00Z".to_string(),
            notes: "Overextended without mid prio".to_string(),
            tags: vec!["dragon".to_string(), "pathing".to_string()],
        };
        upsert_recording_clip(&conn, &clip).expect("upsert clip");
        let updated_clip = update_recording_clip(
            &conn,
            "clip-1",
            "River contest before Dragon",
            "Wait for bot push first",
            &["dragon".to_string(), "tempo".to_string()],
            Some(true),
        )
        .expect("update clip");
        assert_eq!(updated_clip.label, "River contest before Dragon");
        assert_eq!(updated_clip.notes, "Wait for bot push first");
        assert_eq!(updated_clip.tags, vec!["dragon", "tempo"]);
        let clips = list_recording_clips(&conn, "rec-1").expect("list clips");
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].label, "River contest before Dragon");
        assert_eq!(clips[0].notes, "Wait for bot push first");

        let mut protected = HashSet::new();
        protected.insert("rec-protected".to_string());

        let pinned_rec = RecordingRecord {
            id: "rec-pinned".to_string(),
            pinned: true,
            size_bytes: 900_000_000,
            started_at: "2026-11-27T08:00:00Z".to_string(),
            ..finalized.clone()
        };
        let protected_by_clip = RecordingRecord {
            id: "rec-protected".to_string(),
            pinned: false,
            size_bytes: 300_000_000,
            started_at: "2026-11-27T08:30:00Z".to_string(),
            ..finalized.clone()
        };
        let old_rec = RecordingRecord {
            id: "rec-old".to_string(),
            pinned: false,
            size_bytes: 400_000_000,
            started_at: "2026-11-27T09:00:00Z".to_string(),
            ..finalized.clone()
        };
        let new_rec = RecordingRecord {
            id: "rec-new".to_string(),
            pinned: false,
            size_bytes: 400_000_000,
            started_at: "2026-11-27T11:00:00Z".to_string(),
            ..finalized
        };
        let evictions = plan_quota_evictions(
            &[
                new_rec.clone(),
                pinned_rec.clone(),
                protected_by_clip.clone(),
                old_rec.clone(),
            ],
            &protected,
            1_650_000_000,
            5,
        );
        assert_eq!(evictions, vec!["rec-old".to_string()]);

        // Hard byte quota still evicts unpinned recordings first, then non-pinned clip-protected ones
        let hard_cap_evictions = plan_quota_evictions(
            &[new_rec, pinned_rec, protected_by_clip, old_rec],
            &protected,
            1_100_000_000,
            5,
        );
        assert_eq!(
            hard_cap_evictions,
            vec![
                "rec-old".to_string(),
                "rec-new".to_string(),
                "rec-protected".to_string()
            ]
        );

        // Crash recovery reconciles stuck 'recording' rows on startup
        let stuck = RecordingRecord {
            id: "rec-crashed".to_string(),
            match_id: None,
            file_path: "C:\\tmp\\nonexistent-crashed.mp4".to_string(),
            started_at: "2026-11-27T12:00:00Z".to_string(),
            ended_at: None,
            duration_sec: 0.0,
            size_bytes: 0,
            width: 1280,
            height: 720,
            fps: 30,
            preset: "720p30".to_string(),
            encoder_name: "NVIDIA".to_string(),
            sync_offset_sec: 0.0,
            pinned: false,
            status: "recording".to_string(),
        };
        insert_recording_started(&conn, &stuck).expect("insert stuck");
        let fixed = reconcile_interrupted_recordings(&conn).expect("reconcile stuck");
        assert_eq!(fixed, 1);
        let loaded_stuck = get_recording_by_id(&conn, "rec-crashed")
            .expect("get stuck")
            .expect("stuck row");
        assert_eq!(loaded_stuck.status, "interrupted");
    }

    #[test]
    fn hud_widgets_backward_compatible_and_clamped() {
        let legacy: UserSettings =
            serde_json::from_str(r#"{"riotId":"Old#EUW","hudOpacity":90}"#).expect("legacy json");
        assert_eq!(legacy.hud_widgets.len(), 6);
        assert!(legacy.hud_widgets["objectives"].enabled);
        assert!(legacy.hud_widgets["cs"].enabled);
        assert!(legacy.hud_widgets["skillOrder"].enabled);
        assert!(legacy.hud_widgets["gamePlan"].enabled);

        let mut custom = HashMap::new();
        custom.insert(
            "cs".to_string(),
            HudWidgetLayout {
                enabled: false,
                x_pct: 140.0,
                y_pct: -25.0,
            },
        );
        let sanitized = sanitize_hud_widgets(custom);
        assert!(!sanitized["cs"].enabled);
        assert_eq!(sanitized["cs"].x_pct, 92.0);
        assert_eq!(sanitized["cs"].y_pct, 0.0);
    }

    #[test]
    fn corrupt_settings_json_is_backed_up_before_falling_back_to_defaults() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("migrate v8");

        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('user_settings', '{corrupt-json')
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [],
        )
        .expect("insert corrupt json");

        let loaded = load_settings(&conn).expect("recover defaults");
        assert_eq!(loaded.region, "EUW1");
        assert_eq!(loaded.theme, "dark");

        let backup: String = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'user_settings_corrupt_backup'",
                [],
                |r| r.get(0),
            )
            .expect("backup saved");
        assert_eq!(backup, "{corrupt-json");
    }

    #[test]
    fn persists_ddragon_catalog_patch_pack_hwm_and_ai_feedback() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("migrate v8");

        let catalog = serde_json::json!({ "patch": "16.23.1", "champions": {} });
        save_ddragon_catalog(&conn, "16.23.1", &catalog).expect("save catalog");
        let loaded_catalog = load_ddragon_catalog(&conn)
            .expect("load catalog")
            .expect("catalog present");
        assert_eq!(loaded_catalog["patch"], "16.23.1");

        save_patch_pack_hwm(&conn, "2026-11-30T10:00:00Z").expect("save hwm");
        save_patch_pack_hwm(&conn, "2026-11-29T10:00:00Z").expect("ignore older hwm");
        assert_eq!(
            load_patch_pack_hwm(&conn).expect("load hwm").as_deref(),
            Some("2026-11-30T10:00:00Z")
        );

        insert_ai_feedback(&conn, "EUW1_9001", "gemini", "helpful", "Clear timings")
            .expect("insert ai feedback");
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM ai_feedback WHERE match_id = 'EUW1_9001' AND rating = 'helpful'",
                [],
                |r| r.get(0),
            )
            .expect("count ai feedback");
        assert_eq!(count, 1);
    }

    #[test]
    fn persists_v9_focus_checkins_matchup_notes_and_read_conn() {
        let dir = std::env::temp_dir().join(format!(
            "bj_v9_test_{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1)
        ));
        let db_path = dir.join("test.db");
        let writer = init_database(&db_path).expect("init wal writer");
        let reader = init_read_connection(&db_path).expect("open read connection");

        save_focus_checkin(
            &writer,
            &FocusCheckinRecord {
                match_id: "EUW1_V9".to_string(),
                role: "jungle".to_string(),
                focus_key: "cs_at_5".to_string(),
                followed: true,
                note: "Full clear + double scuttle".to_string(),
                created_at: String::new(),
            },
        )
        .expect("save checkin");

        let checkins = list_focus_checkins(&reader, Some("jungle"), 10).expect("read checkins");
        assert_eq!(checkins.len(), 1);
        assert!(checkins[0].followed);

        let saved_note = upsert_matchup_note(
            &writer,
            "jungle",
            "LeeSin",
            "Nidalee",
            "Tracker ward raptors at 1:15",
        )
        .expect("upsert matchup note");
        assert_eq!(saved_note.id, "jungle:leesin:nidalee");

        let notes =
            list_matchup_notes(&reader, Some("jungle"), Some("LeeSin")).expect("list notes");
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].enemy_champion, "nidalee");

        delete_matchup_note(&writer, &saved_note.id).expect("delete matchup note");
        assert!(list_matchup_notes(&reader, Some("jungle"), None)
            .expect("list empty")
            .is_empty());

        drop(reader);
        drop(writer);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persists_v10_coaching_tables_and_deletes_all_local_data() {
        let mut conn = Connection::open_in_memory().expect("in-memory v10");
        run_migrations(&conn).expect("migrate v10");

        let card = upsert_lesson_card(
            &conn,
            None,
            "jungle",
            "LeeSin",
            "Track enemy start",
            "Ward enemy raptors at 1:15",
            "matchup",
        )
        .expect("upsert lesson card");
        assert_eq!(card.box_num, 1);
        let reviewed = review_lesson_card(&conn, &card.id, true).expect("promote box");
        assert_eq!(reviewed.box_num, 2);
        assert_eq!(
            list_lesson_cards(&conn, Some("jungle"), 10)
                .expect("list cards")
                .len(),
            1
        );

        let readiness =
            save_readiness_checkin(&conn, "focused", "Well rested").expect("save readiness");
        assert_eq!(readiness.mood, "ready");
        assert_eq!(
            list_readiness_checkins(&conn, 5)
                .expect("list readiness")
                .len(),
            1
        );

        let attempt =
            save_puzzle_attempt(&conn, "EUW1_100", "m1", 1, true).expect("save puzzle attempt");
        assert!(attempt.correct);
        assert_eq!(
            list_puzzle_attempts(&conn, Some("EUW1_100"), 10)
                .expect("list puzzle attempts")
                .len(),
            1
        );

        let plan = upsert_if_then_plan(
            &conn,
            None,
            "jungle",
            "Enemy jungler shows top at 3:15",
            "Take bot Scuttle and check Dragon",
            true,
        )
        .expect("save if-then plan");
        assert!(plan.active);
        assert_eq!(
            list_if_then_plans(&conn, Some("jungle"))
                .expect("list plans")
                .len(),
            1
        );

        delete_all_local_data(&mut conn).expect("wipe all tables");
        assert!(list_lesson_cards(&conn, None, 10).unwrap().is_empty());
        assert!(list_if_then_plans(&conn, None).unwrap().is_empty());
        assert!(list_puzzle_attempts(&conn, None, 10).unwrap().is_empty());
        assert!(list_readiness_checkins(&conn, 10).unwrap().is_empty());
        let freelist: i64 = conn
            .pragma_query_value(None, "freelist_count", |r| r.get(0))
            .expect("freelist_count");
        assert_eq!(freelist, 0);
    }

    #[test]
    fn delete_all_local_data_rolls_back_cleanly_on_error() {
        let mut conn = Connection::open_in_memory().expect("in-memory sqlite");
        run_migrations(&conn).expect("migrate");
        upsert_if_then_plan(&conn, None, "jungle", "if", "then", true).expect("insert plan");
        conn.execute_batch("DROP TABLE if_then_plans;")
            .expect("drop one table to simulate failure");
        assert!(delete_all_local_data(&mut conn).is_err());
        assert!(
            conn.is_autocommit(),
            "failed wipe must not leave transaction open"
        );
    }

    #[test]
    #[ignore = "Requires Windows Credential Manager session"]
    fn windows_keyring_roundtrip_persists_secret() {
        save_riot_api_key("RGAPI-test-roundtrip").expect("store secret");
        assert_eq!(
            load_riot_api_key().expect("load secret"),
            "RGAPI-test-roundtrip"
        );
    }
}
