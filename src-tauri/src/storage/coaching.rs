use super::settings::normalize_coached_role;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusCheckinRecord {
    pub match_id: String,
    pub role: String,
    pub focus_key: String,
    pub followed: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchupNoteRecord {
    pub id: String,
    pub role: String,
    pub my_champion: String,
    pub enemy_champion: String,
    pub note: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonCardRecord {
    pub id: String,
    pub role: String,
    #[serde(default)]
    pub champion: String,
    pub title: String,
    pub content: String,
    pub source: String,
    pub box_num: i64,
    pub next_review_at: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadinessCheckinRecord {
    pub id: String,
    pub mood: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PuzzleAttemptRecord {
    pub id: String,
    pub match_id: String,
    pub moment_key: String,
    pub chosen_index: i64,
    pub correct: bool,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IfThenPlanRecord {
    pub id: String,
    pub role: String,
    pub trigger_text: String,
    pub action_text: String,
    pub active: bool,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

pub fn insert_ai_feedback(
    conn: &Connection,
    match_id: &str,
    provider: &str,
    rating: &str,
    note: &str,
) -> AppResult<()> {
    let norm_rating = match rating.trim().to_ascii_lowercase().as_str() {
        "helpful" | "up" | "positive" => "helpful",
        "inaccurate" | "down" | "negative" => "inaccurate",
        other => {
            return Err(AppError::Storage(format!(
                "Invalid AI feedback rating '{other}'"
            )));
        }
    };
    let created_at = chrono::Utc::now().to_rfc3339();
    let id = format!("{}:{}:{}", match_id.trim(), provider.trim(), created_at);
    conn.execute(
        "INSERT INTO ai_feedback (id, match_id, provider, rating, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            match_id.trim(),
            provider.trim(),
            norm_rating,
            note.trim(),
            created_at
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn save_focus_checkin(conn: &Connection, checkin: &FocusCheckinRecord) -> AppResult<()> {
    let match_id = checkin.match_id.trim();
    if match_id.is_empty() || checkin.focus_key.trim().is_empty() {
        return Err(AppError::Storage(
            "Focus check-in requires non-empty matchId and focusKey".to_string(),
        ));
    }
    let role = normalize_coached_role(&checkin.role, "jungle");
    let created_at = if checkin.created_at.trim().is_empty() {
        chrono::Utc::now().to_rfc3339()
    } else {
        checkin.created_at.trim().to_string()
    };
    let clean_note: String = checkin.note.trim().chars().take(400).collect();
    conn.execute(
        "INSERT INTO focus_checkins (match_id, role, focus_key, followed, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(match_id) DO UPDATE SET
            role = excluded.role,
            focus_key = excluded.focus_key,
            followed = excluded.followed,
            note = excluded.note,
            created_at = excluded.created_at",
        params![
            match_id,
            role,
            checkin.focus_key.trim(),
            i64::from(checkin.followed),
            clean_note,
            created_at
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn list_focus_checkins(
    conn: &Connection,
    role: Option<&str>,
    limit: usize,
) -> AppResult<Vec<FocusCheckinRecord>> {
    let lim = limit.clamp(1, 100) as i64;
    let role_filter = role
        .map(|r| normalize_coached_role(r, "jungle"))
        .filter(|r| !r.is_empty());

    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<FocusCheckinRecord> {
        Ok(FocusCheckinRecord {
            match_id: row.get(0)?,
            role: row.get(1)?,
            focus_key: row.get(2)?,
            followed: row.get::<_, i64>(3)? != 0,
            note: row.get(4)?,
            created_at: row.get(5)?,
        })
    };

    if let Some(rf) = role_filter {
        let mut stmt = conn
            .prepare(
                "SELECT match_id, role, focus_key, followed, note, created_at
                 FROM focus_checkins
                 WHERE role = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![rf, lim], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
        Ok(out)
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT match_id, role, focus_key, followed, note, created_at
                 FROM focus_checkins
                 ORDER BY created_at DESC
                 LIMIT ?1",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![lim], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
        Ok(out)
    }
}

pub fn upsert_matchup_note(
    conn: &Connection,
    role: &str,
    my_champion: &str,
    enemy_champion: &str,
    note: &str,
) -> AppResult<MatchupNoteRecord> {
    let clean_role = normalize_coached_role(role, "jungle");
    let clean_my = my_champion.trim().to_ascii_lowercase();
    let clean_enemy = enemy_champion.trim().to_ascii_lowercase();
    let clean_note: String = note.trim().chars().take(600).collect();
    if clean_my.is_empty() || clean_enemy.is_empty() || clean_note.is_empty() {
        return Err(AppError::Storage(
            "Matchup note requires myChampion, enemyChampion, and note".to_string(),
        ));
    }
    let id = format!("{clean_role}:{clean_my}:{clean_enemy}");
    let updated_at = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO matchup_notes (id, role, my_champion, enemy_champion, note, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(role, my_champion, enemy_champion) DO UPDATE SET
            note = excluded.note,
            updated_at = excluded.updated_at",
        params![
            id,
            clean_role,
            clean_my,
            clean_enemy,
            clean_note,
            updated_at
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(MatchupNoteRecord {
        id,
        role: clean_role,
        my_champion: clean_my,
        enemy_champion: clean_enemy,
        note: clean_note,
        updated_at,
    })
}

pub fn list_matchup_notes(
    conn: &Connection,
    role: Option<&str>,
    my_champion: Option<&str>,
) -> AppResult<Vec<MatchupNoteRecord>> {
    let role_filter = role.map(|r| normalize_coached_role(r, "jungle"));
    let my_filter = my_champion
        .map(|c| c.trim().to_ascii_lowercase())
        .filter(|c| !c.is_empty());

    let mut stmt = conn
        .prepare(
            "SELECT id, role, my_champion, enemy_champion, note, updated_at
             FROM matchup_notes
             ORDER BY updated_at DESC
             LIMIT 200",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(MatchupNoteRecord {
                id: row.get(0)?,
                role: row.get(1)?,
                my_champion: row.get(2)?,
                enemy_champion: row.get(3)?,
                note: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;

    let mut out = Vec::new();
    for r in rows {
        let item = r.map_err(|e| AppError::Storage(e.to_string()))?;
        if let Some(ref rf) = role_filter {
            if item.role != *rf {
                continue;
            }
        }
        if let Some(ref mf) = my_filter {
            if item.my_champion != *mf {
                continue;
            }
        }
        out.push(item);
    }
    Ok(out)
}

pub fn delete_matchup_note(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM matchup_notes WHERE id = ?1",
        params![id.trim()],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn upsert_lesson_card(
    conn: &Connection,
    id: Option<&str>,
    role: &str,
    champion: &str,
    title: &str,
    content: &str,
    source: &str,
) -> AppResult<LessonCardRecord> {
    let clean_role = normalize_coached_role(role, "jungle");
    let clean_champ = champion.trim().to_ascii_lowercase();
    let clean_title: String = title.trim().chars().take(120).collect();
    let clean_content: String = content.trim().chars().take(600).collect();
    let clean_source: String = source.trim().chars().take(32).collect();
    if clean_title.is_empty() || clean_content.is_empty() {
        return Err(AppError::Storage(
            "Lesson card requires non-empty title and content".to_string(),
        ));
    }
    let now = chrono::Utc::now();
    let now_str = now.to_rfc3339();
    let next_review = (now + chrono::Duration::days(1)).to_rfc3339();
    let card_id = id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("lesson-{}", now.timestamp_millis()));

    conn.execute(
        "INSERT INTO lesson_cards (
            id, role, champion, title, content, source, box_num, next_review_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?8)
         ON CONFLICT(id) DO UPDATE SET
            role = excluded.role,
            champion = excluded.champion,
            title = excluded.title,
            content = excluded.content,
            source = excluded.source,
            updated_at = excluded.updated_at",
        params![
            card_id,
            clean_role,
            clean_champ,
            clean_title,
            clean_content,
            clean_source,
            next_review,
            now_str
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;

    conn.query_row(
        "SELECT id, role, champion, title, content, source, box_num, next_review_at, created_at, updated_at
         FROM lesson_cards WHERE id = ?1",
        params![card_id],
        |row| {
            Ok(LessonCardRecord {
                id: row.get(0)?,
                role: row.get(1)?,
                champion: row.get(2)?,
                title: row.get(3)?,
                content: row.get(4)?,
                source: row.get(5)?,
                box_num: row.get(6)?,
                next_review_at: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        },
    )
    .map_err(|e| AppError::Storage(e.to_string()))
}

pub fn list_lesson_cards(
    conn: &Connection,
    role: Option<&str>,
    limit: usize,
) -> AppResult<Vec<LessonCardRecord>> {
    let lim = limit.clamp(1, 200) as i64;
    let role_filter = role.map(|r| normalize_coached_role(r, "jungle"));
    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<LessonCardRecord> {
        Ok(LessonCardRecord {
            id: row.get(0)?,
            role: row.get(1)?,
            champion: row.get(2)?,
            title: row.get(3)?,
            content: row.get(4)?,
            source: row.get(5)?,
            box_num: row.get(6)?,
            next_review_at: row.get(7)?,
            created_at: row.get(8)?,
            updated_at: row.get(9)?,
        })
    };
    let mut out = Vec::new();
    if let Some(rf) = role_filter {
        let mut stmt = conn
            .prepare(
                "SELECT id, role, champion, title, content, source, box_num, next_review_at, created_at, updated_at
                 FROM lesson_cards WHERE role = ?1 ORDER BY next_review_at ASC LIMIT ?2",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![rf, lim], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, role, champion, title, content, source, box_num, next_review_at, created_at, updated_at
                 FROM lesson_cards ORDER BY next_review_at ASC LIMIT ?1",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![lim], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    }
    Ok(out)
}

pub fn review_lesson_card(
    conn: &Connection,
    id: &str,
    remembered: bool,
) -> AppResult<LessonCardRecord> {
    let current_box: i64 = conn
        .query_row(
            "SELECT box_num FROM lesson_cards WHERE id = ?1",
            params![id.trim()],
            |row| row.get(0),
        )
        .map_err(|e| AppError::Storage(format!("Lesson card not found: {e}")))?;
    let next_box = if remembered {
        (current_box + 1).clamp(1, 5)
    } else {
        1
    };
    let days = match next_box {
        1 => 1,
        2 => 3,
        3 => 7,
        4 => 14,
        _ => 30,
    };
    let now = chrono::Utc::now();
    let next_review = (now + chrono::Duration::days(days)).to_rfc3339();
    let updated_at = now.to_rfc3339();
    conn.execute(
        "UPDATE lesson_cards SET box_num = ?2, next_review_at = ?3, updated_at = ?4 WHERE id = ?1",
        params![id.trim(), next_box, next_review, updated_at],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    conn.query_row(
        "SELECT id, role, champion, title, content, source, box_num, next_review_at, created_at, updated_at
         FROM lesson_cards WHERE id = ?1",
        params![id.trim()],
        |row| {
            Ok(LessonCardRecord {
                id: row.get(0)?,
                role: row.get(1)?,
                champion: row.get(2)?,
                title: row.get(3)?,
                content: row.get(4)?,
                source: row.get(5)?,
                box_num: row.get(6)?,
                next_review_at: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        },
    )
    .map_err(|e| AppError::Storage(e.to_string()))
}

pub fn delete_lesson_card(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM lesson_cards WHERE id = ?1", params![id.trim()])
        .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}

pub fn save_readiness_checkin(
    conn: &Connection,
    mood: &str,
    note: &str,
) -> AppResult<ReadinessCheckinRecord> {
    let clean_mood = match mood.trim().to_ascii_lowercase().as_str() {
        "focused" | "ready" => "ready",
        "tired" | "fatigued" => "fatigued",
        _ => "neutral",
    }
    .to_string();
    let clean_note: String = note.trim().chars().take(300).collect();
    let now = chrono::Utc::now();
    let id = format!("ready-{}", now.timestamp_millis());
    let created_at = now.to_rfc3339();
    conn.execute(
        "INSERT INTO readiness_checkins (id, mood, note, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, clean_mood, clean_note, created_at],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(ReadinessCheckinRecord {
        id,
        mood: clean_mood,
        note: clean_note,
        created_at,
    })
}

pub fn list_readiness_checkins(
    conn: &Connection,
    limit: usize,
) -> AppResult<Vec<ReadinessCheckinRecord>> {
    let lim = limit.clamp(1, 50) as i64;
    let mut stmt = conn
        .prepare(
            "SELECT id, mood, note, created_at FROM readiness_checkins ORDER BY created_at DESC LIMIT ?1",
        )
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let rows = stmt
        .query_map(params![lim], |row| {
            Ok(ReadinessCheckinRecord {
                id: row.get(0)?,
                mood: row.get(1)?,
                note: row.get(2)?,
                created_at: row.get(3)?,
            })
        })
        .map_err(|e| AppError::Storage(e.to_string()))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
    }
    Ok(out)
}

pub fn save_puzzle_attempt(
    conn: &Connection,
    match_id: &str,
    moment_key: &str,
    chosen_index: i64,
    correct: bool,
) -> AppResult<PuzzleAttemptRecord> {
    let mid = match_id.trim();
    let mkey = moment_key.trim();
    if mid.is_empty() || mkey.is_empty() {
        return Err(AppError::Storage(
            "Puzzle attempt requires non-empty matchId and momentKey".to_string(),
        ));
    }
    let id = format!("{mid}:{mkey}");
    let created_at = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO puzzle_attempts (id, match_id, moment_key, chosen_index, correct, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(match_id, moment_key) DO UPDATE SET
            chosen_index = excluded.chosen_index,
            correct = excluded.correct,
            created_at = excluded.created_at",
        params![id, mid, mkey, chosen_index, i64::from(correct), created_at],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(PuzzleAttemptRecord {
        id,
        match_id: mid.to_string(),
        moment_key: mkey.to_string(),
        chosen_index,
        correct,
        created_at,
    })
}

pub fn list_puzzle_attempts(
    conn: &Connection,
    match_id: Option<&str>,
    limit: usize,
) -> AppResult<Vec<PuzzleAttemptRecord>> {
    let lim = limit.clamp(1, 200) as i64;
    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<PuzzleAttemptRecord> {
        Ok(PuzzleAttemptRecord {
            id: row.get(0)?,
            match_id: row.get(1)?,
            moment_key: row.get(2)?,
            chosen_index: row.get(3)?,
            correct: row.get::<_, i64>(4)? != 0,
            created_at: row.get(5)?,
        })
    };
    let mut out = Vec::new();
    if let Some(mid) = match_id.map(str::trim).filter(|s| !s.is_empty()) {
        let mut stmt = conn
            .prepare(
                "SELECT id, match_id, moment_key, chosen_index, correct, created_at
                 FROM puzzle_attempts WHERE match_id = ?1 ORDER BY created_at DESC LIMIT ?2",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![mid, lim], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, match_id, moment_key, chosen_index, correct, created_at
                 FROM puzzle_attempts ORDER BY created_at DESC LIMIT ?1",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![lim], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    }
    Ok(out)
}

pub fn upsert_if_then_plan(
    conn: &Connection,
    id: Option<&str>,
    role: &str,
    trigger_text: &str,
    action_text: &str,
    active: bool,
) -> AppResult<IfThenPlanRecord> {
    let clean_role = normalize_coached_role(role, "jungle");
    let clean_trigger: String = trigger_text.trim().chars().take(200).collect();
    let clean_action: String = action_text.trim().chars().take(200).collect();
    if clean_trigger.is_empty() || clean_action.is_empty() {
        return Err(AppError::Storage(
            "If-Then plan requires both trigger and action text".to_string(),
        ));
    }
    let now = chrono::Utc::now();
    let now_str = now.to_rfc3339();
    let plan_id = id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("ifthen-{}", now.timestamp_millis()));
    conn.execute(
        "INSERT INTO if_then_plans (id, role, trigger_text, action_text, active, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET
            role = excluded.role,
            trigger_text = excluded.trigger_text,
            action_text = excluded.action_text,
            active = excluded.active,
            updated_at = excluded.updated_at",
        params![
            plan_id,
            clean_role,
            clean_trigger,
            clean_action,
            i64::from(active),
            now_str
        ],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    conn.query_row(
        "SELECT id, role, trigger_text, action_text, active, created_at, updated_at
         FROM if_then_plans WHERE id = ?1",
        params![plan_id],
        |row| {
            Ok(IfThenPlanRecord {
                id: row.get(0)?,
                role: row.get(1)?,
                trigger_text: row.get(2)?,
                action_text: row.get(3)?,
                active: row.get::<_, i64>(4)? != 0,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        },
    )
    .map_err(|e| AppError::Storage(e.to_string()))
}

pub fn list_if_then_plans(
    conn: &Connection,
    role: Option<&str>,
) -> AppResult<Vec<IfThenPlanRecord>> {
    let role_filter = role.map(|r| normalize_coached_role(r, "jungle"));
    let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<IfThenPlanRecord> {
        Ok(IfThenPlanRecord {
            id: row.get(0)?,
            role: row.get(1)?,
            trigger_text: row.get(2)?,
            action_text: row.get(3)?,
            active: row.get::<_, i64>(4)? != 0,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        })
    };
    let mut out = Vec::new();
    if let Some(rf) = role_filter {
        let mut stmt = conn
            .prepare(
                "SELECT id, role, trigger_text, action_text, active, created_at, updated_at
                 FROM if_then_plans WHERE role = ?1 ORDER BY updated_at DESC LIMIT 30",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map(params![rf], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT id, role, trigger_text, action_text, active, created_at, updated_at
                 FROM if_then_plans ORDER BY updated_at DESC LIMIT 50",
            )
            .map_err(|e| AppError::Storage(e.to_string()))?;
        let rows = stmt
            .query_map([], map_row)
            .map_err(|e| AppError::Storage(e.to_string()))?;
        for r in rows {
            out.push(r.map_err(|e| AppError::Storage(e.to_string()))?);
        }
    }
    Ok(out)
}

pub fn delete_if_then_plan(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM if_then_plans WHERE id = ?1",
        params![id.trim()],
    )
    .map_err(|e| AppError::Storage(e.to_string()))?;
    Ok(())
}
