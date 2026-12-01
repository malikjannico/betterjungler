use super::matches::backfill_match_facts;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OpenFlags};
use std::path::Path;

pub const MAX_KNOWN_SCHEMA_VERSION: i64 = 11;

pub fn init_database(db_path: &Path) -> AppResult<Connection> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::Storage(e.to_string()))?;
    }
    let conn = Connection::open(db_path).map_err(|e| AppError::Storage(e.to_string()))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 3000;
         PRAGMA foreign_keys = ON;",
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    run_migrations(&conn)?;
    Ok(conn)
}

pub fn init_read_connection(db_path: &Path) -> AppResult<Connection> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    conn.execute_batch(
        "PRAGMA busy_timeout = 3000;
         PRAGMA query_only = ON;",
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(conn)
}

pub(crate) fn table_exists(conn: &Connection, table: &str) -> AppResult<bool> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            params![table],
            |row| row.get(0),
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(exists > 0)
}

pub(crate) fn table_has_column(conn: &Connection, table: &str, col_name: &str) -> AppResult<bool> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| AppError::Storage(e.to_string()))?;
    for row in rows {
        let name = row.map_err(|e| AppError::Storage(e.to_string()))?;
        if name == col_name {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    conn.execute_batch("SAVEPOINT bj_migrations;")
        .map_err(|e| AppError::Storage(e.to_string()))?;
    match run_migrations_inner(conn) {
        Ok(()) => {
            conn.execute_batch("RELEASE SAVEPOINT bj_migrations;")
                .map_err(|e| AppError::Storage(e.to_string()))?;
            Ok(())
        }
        Err(err) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO SAVEPOINT bj_migrations; RELEASE SAVEPOINT bj_migrations;",
            );
            Err(err)
        }
    }
}

fn run_migrations_inner(conn: &Connection) -> AppResult<()> {
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|e| AppError::Storage(e.to_string()))?;

    if version > MAX_KNOWN_SCHEMA_VERSION {
        return Err(AppError::Storage(format!(
            "Database schema v{version} is newer than supported v{MAX_KNOWN_SCHEMA_VERSION}. Please update BetterJungler."
        )));
    }

    if version < 1 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ddragon_cache (
                key TEXT PRIMARY KEY,
                patch_version TEXT NOT NULL,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS match_summaries (
                match_id TEXT PRIMARY KEY,
                puuid TEXT NOT NULL,
                champion_id INTEGER NOT NULL,
                win INTEGER NOT NULL,
                cs_per_min REAL NOT NULL,
                vision_per_min REAL NOT NULL,
                gd_at_15 INTEGER NOT NULL,
                played_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS match_details_cache (
                match_id TEXT PRIMARY KEY,
                puuid TEXT NOT NULL,
                played_at TEXT NOT NULL,
                summary_json TEXT NOT NULL,
                detail_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS climb_goals (
                id TEXT PRIMARY KEY,
                target_division TEXT NOT NULL,
                metric TEXT NOT NULL,
                target_value REAL NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS climb_goals_v2 (
                id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS meta_snapshots (
                id TEXT PRIMARY KEY,
                patch_version TEXT NOT NULL,
                region TEXT NOT NULL,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS lp_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                tier TEXT NOT NULL,
                rank TEXT NOT NULL,
                league_points INTEGER NOT NULL,
                absolute_lp INTEGER NOT NULL,
                win INTEGER,
                match_id TEXT
            );
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

        if !table_has_column(conn, "lp_history", "match_id")? {
            conn.execute("ALTER TABLE lp_history ADD COLUMN match_id TEXT", [])
                .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        conn.pragma_update(None, "user_version", 1_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 2 {
        if !table_has_column(conn, "lp_history", "total_games")? {
            conn.execute("ALTER TABLE lp_history ADD COLUMN total_games INTEGER", [])
                .map_err(|e| AppError::Storage(e.to_string()))?;
        }

        conn.execute_batch(
            r#"
            DELETE FROM lp_history
            WHERE match_id IS NOT NULL
              AND id NOT IN (
                SELECT MIN(id) FROM lp_history WHERE match_id IS NOT NULL GROUP BY match_id
              );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_lp_history_match_id
              ON lp_history(match_id) WHERE match_id IS NOT NULL;

            CREATE TABLE IF NOT EXISTS matches_fact (
                match_id TEXT PRIMARY KEY,
                puuid TEXT NOT NULL,
                played_at TEXT NOT NULL,
                champion_id INTEGER NOT NULL,
                champion_name TEXT NOT NULL,
                win INTEGER NOT NULL,
                duration_sec INTEGER NOT NULL,
                map_side TEXT NOT NULL,
                kills INTEGER NOT NULL,
                deaths INTEGER NOT NULL,
                assists INTEGER NOT NULL,
                role TEXT NOT NULL DEFAULT 'JUNGLE'
            );

            CREATE TABLE IF NOT EXISTS match_metrics (
                match_id TEXT PRIMARY KEY,
                cs_per_min REAL NOT NULL,
                cs_at_4 INTEGER,
                cs_at_5 INTEGER,
                cs_at_10 INTEGER,
                gold_diff_at_10 INTEGER,
                gold_diff_at_15 INTEGER,
                xp_diff_at_15 INTEGER,
                vision_per_min REAL NOT NULL,
                control_wards INTEGER NOT NULL,
                objective_share_pct INTEGER,
                kill_participation_pct INTEGER NOT NULL,
                early_deaths INTEGER NOT NULL,
                pre_obj_deaths INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS match_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                match_id TEXT NOT NULL,
                timestamp_sec INTEGER NOT NULL,
                event_type TEXT NOT NULL,
                killer_id INTEGER,
                victim_id INTEGER,
                x INTEGER,
                y INTEGER,
                monster_type TEXT,
                ward_type TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_match_events_match_ts
              ON match_events(match_id, timestamp_sec);

            CREATE TABLE IF NOT EXISTS mistake_hits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                match_id TEXT NOT NULL,
                detector_id TEXT NOT NULL,
                timestamp_sec INTEGER NOT NULL,
                severity TEXT NOT NULL,
                detail TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_mistake_hits_detector_match
              ON mistake_hits(detector_id, match_id);

            CREATE TABLE IF NOT EXISTS baselines (
                key TEXT PRIMARY KEY,
                scope TEXT NOT NULL,
                value REAL NOT NULL,
                sample_n INTEGER NOT NULL,
                updated_at TEXT NOT NULL
            );
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

        conn.pragma_update(None, "user_version", 2_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 3 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS recordings (
                id TEXT PRIMARY KEY,
                match_id TEXT,
                file_path TEXT NOT NULL,
                started_at TEXT NOT NULL,
                ended_at TEXT,
                duration_sec REAL NOT NULL DEFAULT 0,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                width INTEGER NOT NULL DEFAULT 1280,
                height INTEGER NOT NULL DEFAULT 720,
                fps INTEGER NOT NULL DEFAULT 30,
                preset TEXT NOT NULL DEFAULT '720p30',
                encoder_name TEXT NOT NULL DEFAULT '',
                sync_offset_sec REAL NOT NULL DEFAULT 0,
                pinned INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'recording'
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_recordings_match_id
              ON recordings(match_id) WHERE match_id IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_recordings_started_at
              ON recordings(started_at DESC);

            CREATE TABLE IF NOT EXISTS recording_sync_points (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recording_id TEXT NOT NULL,
                game_time_sec REAL NOT NULL,
                video_elapsed_sec REAL NOT NULL,
                recorded_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_recording_sync_points_rec
              ON recording_sync_points(recording_id);

            CREATE TABLE IF NOT EXISTS recording_clips (
                id TEXT PRIMARY KEY,
                recording_id TEXT NOT NULL,
                match_id TEXT,
                label TEXT NOT NULL,
                kind TEXT NOT NULL,
                game_time_sec REAL NOT NULL,
                start_sec REAL NOT NULL,
                end_sec REAL NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_recording_clips_rec
              ON recording_clips(recording_id);
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;

        conn.pragma_update(None, "user_version", 3_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 4 {
        if !table_has_column(conn, "matches_fact", "role")? {
            conn.execute_batch(
                "ALTER TABLE matches_fact ADD COLUMN role TEXT NOT NULL DEFAULT 'JUNGLE';",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        }
        conn.execute(
            "DELETE FROM mistake_hits
             WHERE match_id IN (SELECT match_id FROM matches_fact WHERE role != 'JUNGLE')",
            [],
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        conn.pragma_update(None, "user_version", 4_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 5 {
        ensure_v6_columns(conn)?;
        if version == 4 {
            backfill_match_facts(conn)?;
        }
        conn.pragma_update(None, "user_version", 5_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 6 {
        ensure_v6_columns(conn)?;
        backfill_match_facts(conn)?;
        conn.pragma_update(None, "user_version", 6_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 7 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS high_elo_match_samples (
                match_id TEXT PRIMARY KEY,
                patch_major_minor TEXT NOT NULL,
                region TEXT NOT NULL,
                payload TEXT NOT NULL,
                sampled_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_high_elo_samples_patch_region
                ON high_elo_match_samples(patch_major_minor, region, sampled_at DESC);
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        conn.pragma_update(None, "user_version", 7_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 8 {
        if table_exists(conn, "recording_clips")? {
            if !table_has_column(conn, "recording_clips", "notes")? {
                conn.execute_batch(
                    "ALTER TABLE recording_clips ADD COLUMN notes TEXT NOT NULL DEFAULT '';",
                )
                .map_err(|e| AppError::Storage(e.to_string()))?;
            }
            if !table_has_column(conn, "recording_clips", "tags")? {
                conn.execute_batch(
                    "ALTER TABLE recording_clips ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';",
                )
                .map_err(|e| AppError::Storage(e.to_string()))?;
            }
        }
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS ai_feedback (
                id TEXT PRIMARY KEY,
                match_id TEXT NOT NULL,
                provider TEXT NOT NULL,
                rating TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_feedback_match
                ON ai_feedback(match_id, created_at DESC);
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        conn.pragma_update(None, "user_version", 8_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 9 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS focus_checkins (
                match_id TEXT PRIMARY KEY,
                role TEXT NOT NULL,
                focus_key TEXT NOT NULL,
                followed INTEGER NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_focus_checkins_created
                ON focus_checkins(created_at DESC);
            CREATE TABLE IF NOT EXISTS matchup_notes (
                id TEXT PRIMARY KEY,
                role TEXT NOT NULL,
                my_champion TEXT NOT NULL,
                enemy_champion TEXT NOT NULL,
                note TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(role, my_champion, enemy_champion)
            );
            CREATE INDEX IF NOT EXISTS idx_matchup_notes_lookup
                ON matchup_notes(role, my_champion);
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        conn.pragma_update(None, "user_version", 9_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 10 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS lesson_cards (
                id TEXT PRIMARY KEY,
                role TEXT NOT NULL,
                champion TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                source TEXT NOT NULL,
                box_num INTEGER NOT NULL DEFAULT 1,
                next_review_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_lesson_cards_due
                ON lesson_cards(role, next_review_at ASC);
            CREATE TABLE IF NOT EXISTS readiness_checkins (
                id TEXT PRIMARY KEY,
                mood TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_readiness_checkins_created
                ON readiness_checkins(created_at DESC);
            CREATE TABLE IF NOT EXISTS puzzle_attempts (
                id TEXT PRIMARY KEY,
                match_id TEXT NOT NULL,
                moment_key TEXT NOT NULL,
                chosen_index INTEGER NOT NULL,
                correct INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(match_id, moment_key)
            );
            CREATE INDEX IF NOT EXISTS idx_puzzle_attempts_match
                ON puzzle_attempts(match_id, created_at DESC);
            CREATE TABLE IF NOT EXISTS if_then_plans (
                id TEXT PRIMARY KEY,
                role TEXT NOT NULL,
                trigger_text TEXT NOT NULL,
                action_text TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_if_then_plans_role
                ON if_then_plans(role, active, updated_at DESC);
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        conn.pragma_update(None, "user_version", 10_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    if version < 11 {
        conn.execute_batch(
            r#"
            CREATE INDEX IF NOT EXISTS idx_matches_fact_puuid_role_played
                ON matches_fact(puuid, role, played_at DESC);
            CREATE INDEX IF NOT EXISTS idx_match_details_cache_puuid_played
                ON match_details_cache(puuid, played_at DESC);
            "#,
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
        conn.pragma_update(None, "user_version", 11_i64)
            .map_err(|e| AppError::Storage(e.to_string()))?;
    }

    Ok(())
}

pub(crate) fn ensure_v6_columns(conn: &Connection) -> AppResult<()> {
    if !table_has_column(conn, "climb_goals", "role")? {
        conn.execute_batch(
            "ALTER TABLE climb_goals ADD COLUMN role TEXT NOT NULL DEFAULT 'jungle';",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    }
    for (col, ddl) in [
        (
            "damage_share",
            "ALTER TABLE match_metrics ADD COLUMN damage_share REAL NOT NULL DEFAULT 0;",
        ),
        (
            "turret_plates",
            "ALTER TABLE match_metrics ADD COLUMN turret_plates INTEGER NOT NULL DEFAULT 0;",
        ),
        (
            "deaths_pre_14",
            "ALTER TABLE match_metrics ADD COLUMN deaths_pre_14 INTEGER NOT NULL DEFAULT 0;",
        ),
        (
            "gd_at_15_lane",
            "ALTER TABLE match_metrics ADD COLUMN gd_at_15_lane INTEGER;",
        ),
    ] {
        if !table_has_column(conn, "match_metrics", col)? {
            conn.execute_batch(ddl)
                .map_err(|e| AppError::Storage(e.to_string()))?;
        }
    }
    Ok(())
}
