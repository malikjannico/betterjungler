use std::collections::HashSet;
use std::time::Duration;

use reqwest::Client;
use serde_json::{json, Value};
use url::Url;

use crate::error::{AppError, AppResult};
use crate::storage::AiCoachConfig;

fn normalize_comma_thousands(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\u{2212}' {
            out.push('-');
            i += 1;
            continue;
        }
        if chars[i] == ','
            && i > 0
            && chars[i - 1].is_ascii_digit()
            && i + 3 < chars.len()
            && chars[i + 1].is_ascii_digit()
            && chars[i + 2].is_ascii_digit()
            && chars[i + 3].is_ascii_digit()
            && (i + 4 == chars.len() || !chars[i + 4].is_ascii_digit())
        {
            i += 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

#[derive(Default)]
struct GroundedFacts {
    structured_json: bool,
    exact_tokens: HashSet<String>,
    all_floats: Vec<f64>,
    gold_floats: Vec<f64>,
    percent_floats: Vec<f64>,
    cs_floats: Vec<f64>,
    combat_floats: Vec<f64>,
    ward_floats: Vec<f64>,
    time_sec: HashSet<i64>,
    time_min: HashSet<i64>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum UnitKind {
    None,
    Percent,
    Thousand,
    Gold,
    Minutes,
    Seconds,
    Cs,
    CombatCount,
    Ward,
}

fn is_gold_key(key_lower: &str) -> bool {
    key_lower.contains("gold") || key_lower.contains("bounty")
}

fn is_percent_key(key_lower: &str) -> bool {
    key_lower.contains("pct")
        || key_lower.contains("percent")
        || key_lower.contains("share")
        || key_lower.contains("winrate")
}

fn is_cs_key(key_lower: &str) -> bool {
    !is_percent_key(key_lower) && (key_lower.contains("cs") || key_lower.contains("creep"))
}

fn is_combat_key(key_lower: &str) -> bool {
    !is_percent_key(key_lower)
        && (key_lower.contains("kill")
            || key_lower.contains("death")
            || key_lower.contains("assist")
            || key_lower.contains("kda"))
}

fn is_ward_key(key_lower: &str) -> bool {
    !is_percent_key(key_lower) && (key_lower.contains("ward") || key_lower.contains("vision"))
}

fn is_time_sec_key(key_lower: &str) -> bool {
    key_lower.contains("sec") || key_lower.contains("duration") || key_lower.contains("spawn")
}

fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

fn js_round_i64(x: f64) -> i64 {
    js_round(x) as i64
}

fn extract_key_minutes(key_lower: &str, facts: &mut GroundedFacts) {
    let bytes = key_lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let prefix_len = if i + 2 < bytes.len()
            && bytes[i] == b'a'
            && bytes[i + 1] == b't'
            && bytes[i + 2].is_ascii_digit()
        {
            2
        } else if i + 3 < bytes.len()
            && bytes[i] == b'p'
            && bytes[i + 1] == b'r'
            && bytes[i + 2] == b'e'
            && bytes[i + 3].is_ascii_digit()
        {
            3
        } else {
            0
        };
        if prefix_len > 0 {
            let start = i + prefix_len;
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_digit() && end - start < 2 {
                end += 1;
            }
            if end == bytes.len() || !bytes[end].is_ascii_digit() {
                if let Ok(m) = key_lower[start..end].parse::<i64>() {
                    facts.time_min.insert(m);
                }
            }
            i = end;
        } else {
            i += 1;
        }
    }
}

fn parse_hms_seconds(token: &str) -> Option<i64> {
    let parts: Vec<&str> = token.split(':').collect();
    match parts.as_slice() {
        [m_str, s_str] => {
            let m = m_str.parse::<i64>().ok()?;
            let s = s_str.parse::<i64>().ok()?;
            if m < 0 || !(0..=59).contains(&s) {
                return None;
            }
            m.checked_mul(60)?.checked_add(s)
        }
        [h_str, m_str, s_str] => {
            let h = h_str.parse::<i64>().ok()?;
            let m = m_str.parse::<i64>().ok()?;
            let s = s_str.parse::<i64>().ok()?;
            if h < 0 || !(0..=59).contains(&m) || !(0..=59).contains(&s) {
                return None;
            }
            h.checked_mul(3600)?
                .checked_add(m.checked_mul(60)?)?
                .checked_add(s)
        }
        _ => None,
    }
}

fn classify_unit_word(lower: &str, allow_single_letter: bool) -> UnitKind {
    if allow_single_letter {
        match lower {
            "k" => return UnitKind::Thousand,
            "g" => return UnitKind::Gold,
            "m" => return UnitKind::Minutes,
            "s" => return UnitKind::Seconds,
            _ => {}
        }
    }
    match lower {
        "gold" => UnitKind::Gold,
        "min" | "mins" | "minute" | "minutes" => UnitKind::Minutes,
        "sec" | "secs" | "second" | "seconds" => UnitKind::Seconds,
        "cs" => UnitKind::Cs,
        "kill" | "kills" | "death" | "deaths" | "assist" | "assists" => UnitKind::CombatCount,
        "ward" | "wards" => UnitKind::Ward,
        _ => UnitKind::None,
    }
}

fn classify_unit_at(bytes: &[u8], after_num: usize) -> (UnitKind, String) {
    if after_num < bytes.len() && bytes[after_num] == b'%' {
        return (UnitKind::Percent, "%".to_string());
    }
    let mut w1_end = after_num;
    while w1_end < bytes.len() && bytes[w1_end].is_ascii_alphabetic() {
        w1_end += 1;
    }
    if w1_end > after_num {
        let w1 = std::str::from_utf8(&bytes[after_num..w1_end]).unwrap_or("");
        let kind = classify_unit_word(&w1.to_ascii_lowercase(), true);
        let label = if kind == UnitKind::None {
            String::new()
        } else {
            w1.to_string()
        };
        return (kind, label);
    }

    let mut sp = after_num;
    while sp < bytes.len() && bytes[sp] == b' ' {
        sp += 1;
    }
    if sp > after_num && sp < bytes.len() {
        let mut w2_end = sp;
        while w2_end < bytes.len() && bytes[w2_end].is_ascii_alphabetic() {
            w2_end += 1;
        }
        if w2_end > sp {
            let w2 = std::str::from_utf8(&bytes[sp..w2_end]).unwrap_or("");
            let kind = classify_unit_word(&w2.to_ascii_lowercase(), false);
            if kind != UnitKind::None {
                return (kind, format!(" {w2}"));
            }
        }
    }
    (UnitKind::None, String::new())
}

fn collect_numbers_from_str(text: &str, key_lower: &str, facts: &mut GroundedFacts) {
    let normalized = normalize_comma_thousands(text);
    let bytes = normalized.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        let prev_non_numeric_boundary = i == 0
            || (!bytes[i - 1].is_ascii_alphanumeric()
                && !matches!(bytes[i - 1], b'.' | b':' | b'_'));
        let is_signed_digit =
            matches!(b, b'+' | b'-') && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit();
        if prev_non_numeric_boundary && (b.is_ascii_digit() || is_signed_digit) {
            let start = i;
            if is_signed_digit {
                i += 1;
            }
            while i < bytes.len()
                && (bytes[i].is_ascii_digit() || bytes[i] == b'.' || bytes[i] == b':')
            {
                i += 1;
            }
            let raw = &normalized[start..i];
            let cleaned = raw.trim_end_matches(['.', ':']);
            let unit_offset = start + cleaned.len();
            let (unit_kind, _) = classify_unit_at(bytes, unit_offset);

            if cleaned.contains(':') {
                if let Some(total) = parse_hms_seconds(cleaned) {
                    facts.exact_tokens.insert(cleaned.to_string());
                    facts.exact_tokens.insert(total.to_string());
                    facts.all_floats.push(total as f64);
                    facts.time_sec.insert(total);
                    facts.time_min.insert(total.div_euclid(60));
                    facts.time_min.insert(js_round_i64(total as f64 / 60.0));
                }
            } else {
                let unsigned = cleaned.trim_start_matches('+');
                facts.exact_tokens.insert(unsigned.to_string());
                if let Ok(val) = unsigned.parse::<f64>() {
                    facts.all_floats.push(val);
                    facts.exact_tokens.insert(format!("{:.1}", val));
                    facts.exact_tokens.insert(format!("{:.2}", val));
                    if is_gold_key(key_lower) || unit_kind == UnitKind::Gold {
                        facts.gold_floats.push(val);
                    } else if unit_kind == UnitKind::Thousand {
                        facts.gold_floats.push(val * 1000.0);
                    }
                    if is_percent_key(key_lower) || unit_kind == UnitKind::Percent {
                        facts.percent_floats.push(val);
                    }
                    if is_cs_key(key_lower) || unit_kind == UnitKind::Cs {
                        facts.cs_floats.push(val);
                    }
                    if is_combat_key(key_lower) || unit_kind == UnitKind::CombatCount {
                        facts.combat_floats.push(val);
                    }
                    if is_ward_key(key_lower) || unit_kind == UnitKind::Ward {
                        facts.ward_floats.push(val);
                    }
                    if unit_kind == UnitKind::Minutes {
                        facts.time_min.insert(js_round_i64(val));
                    }
                    if unit_kind == UnitKind::Seconds {
                        let sec = js_round_i64(val);
                        facts.time_sec.insert(sec);
                        facts.time_min.insert(sec.div_euclid(60));
                    }
                }
            }
        } else {
            i += 1;
        }
    }
}

fn collect_json_grounded_tokens(val: &Value, key_lower: &str, facts: &mut GroundedFacts) {
    match val {
        Value::Number(num) => {
            if let Some(i) = num.as_i64() {
                facts.exact_tokens.insert(i.to_string());
                facts.all_floats.push(i as f64);
                if is_gold_key(key_lower) {
                    facts.gold_floats.push(i as f64);
                }
                if is_percent_key(key_lower) {
                    facts.percent_floats.push(i as f64);
                }
                if is_cs_key(key_lower) {
                    facts.cs_floats.push(i as f64);
                }
                if is_combat_key(key_lower) {
                    facts.combat_floats.push(i as f64);
                }
                if is_ward_key(key_lower) {
                    facts.ward_floats.push(i as f64);
                }
                if is_time_sec_key(key_lower) {
                    facts.time_sec.insert(i);
                    facts.time_min.insert(i.div_euclid(60));
                    facts.time_min.insert(js_round_i64(i as f64 / 60.0));
                    if i >= 60 {
                        facts
                            .exact_tokens
                            .insert(format!("{}:{:02}", i / 60, i % 60));
                    }
                } else if i >= 60 {
                    facts
                        .exact_tokens
                        .insert(format!("{}:{:02}", i / 60, i % 60));
                }
            } else if let Some(f) = num.as_f64() {
                facts.all_floats.push(f);
                facts.exact_tokens.insert(format!("{f}"));
                facts.exact_tokens.insert(format!("{:.1}", f));
                facts.exact_tokens.insert(format!("{:.2}", f));
                if is_gold_key(key_lower) {
                    facts.gold_floats.push(f);
                }
                if is_percent_key(key_lower) {
                    facts.percent_floats.push(f);
                }
                if is_cs_key(key_lower) {
                    facts.cs_floats.push(f);
                }
                if is_combat_key(key_lower) {
                    facts.combat_floats.push(f);
                }
                if is_ward_key(key_lower) {
                    facts.ward_floats.push(f);
                }
            }
        }
        Value::String(s) => {
            collect_numbers_from_str(s, key_lower, facts);
        }
        Value::Array(arr) => {
            for item in arr {
                collect_json_grounded_tokens(item, key_lower, facts);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                let child_lower = k.to_ascii_lowercase();
                extract_key_minutes(&child_lower, facts);
                collect_numbers_from_str(k, &child_lower, facts);
                let combined_hint = if is_gold_key(&child_lower)
                    || is_percent_key(&child_lower)
                    || is_cs_key(&child_lower)
                    || is_combat_key(&child_lower)
                    || is_ward_key(&child_lower)
                    || is_time_sec_key(&child_lower)
                    || key_lower.is_empty()
                {
                    child_lower
                } else {
                    format!("{key_lower} {child_lower}")
                };
                collect_json_grounded_tokens(v, &combined_hint, facts);
            }
        }
        _ => {}
    }
}

fn same_sign_or_zero(a: f64, b: f64) -> bool {
    a == 0.0 || b == 0.0 || a.is_sign_positive() == b.is_sign_positive()
}

fn matches_value(g: f64, f: f64, explicit_sign: bool, tol: f64) -> bool {
    if (g - f).abs() <= tol && same_sign_or_zero(g, f) {
        return true;
    }
    !explicit_sign && g < 0.0 && (g.abs() - f).abs() <= tol
}

fn trim_start_ascii_ws(s: &str) -> &str {
    s.trim_start_matches([' ', '\t'])
}

fn is_wrapper_byte(b: u8) -> bool {
    matches!(b, b'*' | b'_' | b'`')
}

fn strip_list_prefix(line: &str) -> &str {
    let mut s = trim_start_ascii_ws(line);
    for _ in 0..4 {
        let mut changed = false;
        // Strip markdown heading markers `#{1,6} `
        let b = s.as_bytes();
        let mut h = 0;
        while h < b.len() && h < 6 && b[h] == b'#' {
            h += 1;
        }
        if h > 0 && h < b.len() && matches!(b[h], b' ' | b'\t') {
            s = trim_start_ascii_ws(&s[h..]);
            changed = true;
        }
        // Strip blockquote `> `
        if let Some(rest) = s.strip_prefix('>') {
            s = trim_start_ascii_ws(rest);
            changed = true;
        }
        // Strip unordered bullet `- `, `* `, `+ ` ONLY when followed by ASCII space/tab (never `-320g` or `*10.*`)
        let b = s.as_bytes();
        if b.len() >= 2 && matches!(b[0], b'-' | b'*' | b'+') && matches!(b[1], b' ' | b'\t') {
            s = trim_start_ascii_ws(&s[2..]);
            changed = true;
        }
        if !changed {
            break;
        }
    }

    // Strip at most ONE numbered list marker (1..=10 with '.' or ')'): [*_`]*\d{1,2}[.)][*_`]*(?=[ \t]|$)
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && is_wrapper_byte(bytes[i]) {
        i += 1;
    }
    let digit_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() && i - digit_start < 2 {
        i += 1;
    }
    if i == digit_start || i >= bytes.len() || !matches!(bytes[i], b'.' | b')') {
        return s;
    }
    let marker_num = std::str::from_utf8(&bytes[digit_start..i])
        .ok()
        .and_then(|d| d.parse::<u8>().ok())
        .unwrap_or(0);
    if !(1..=10).contains(&marker_num) {
        return s;
    }
    i += 1;
    while i < bytes.len() && is_wrapper_byte(bytes[i]) {
        i += 1;
    }
    if i == bytes.len() || matches!(bytes[i], b' ' | b'\t') {
        trim_start_ascii_ws(&s[i..])
    } else {
        s
    }
}

fn is_counting_noun_up_to_10(lower: &str) -> bool {
    matches!(
        lower,
        "bullet"
            | "bullets"
            | "tip"
            | "tips"
            | "step"
            | "steps"
            | "takeaway"
            | "takeaways"
            | "priority"
            | "priorities"
            | "habit"
            | "habits"
    )
}

fn is_counting_noun_up_to_5(lower: &str) -> bool {
    matches!(lower, "area" | "areas")
}

fn is_exempt_plain_integer(bytes: &[u8], num_start: usize, after_num: usize, n: i64) -> bool {
    if n < 1 {
        return false;
    }
    if n <= 3 {
        return true;
    }

    // 1. Previous ASCII word (skipping ASCII spaces/tabs and markdown wrappers)
    let mut p = num_start;
    while p > 0 && (matches!(bytes[p - 1], b' ' | b'\t') || is_wrapper_byte(bytes[p - 1])) {
        p -= 1;
    }
    let word_end = p;
    while p > 0 && bytes[p - 1].is_ascii_alphabetic() {
        p -= 1;
    }
    if p < word_end && (p == 0 || !bytes[p - 1].is_ascii_alphanumeric()) {
        if let Ok(raw_word) = std::str::from_utf8(&bytes[p..word_end]) {
            let prev = raw_word.to_ascii_lowercase();
            if (prev == "level" || prev == "lvl") && n <= 18 {
                return true;
            }
            if prev == "tier" && n <= 3 {
                return true;
            }
            if prev == "season" && (2000..=2099).contains(&n) {
                return true;
            }
            if matches!(
                prev.as_str(),
                "step" | "point" | "phase" | "priority" | "tip" | "rule"
            ) && n <= 10
            {
                return true;
            }
        }
    }

    // 2. Immediate suffix: NvM (1-5 v 1-5) or ordinals (4th..10th)
    if n <= 5
        && after_num + 1 < bytes.len()
        && matches!(bytes[after_num], b'v' | b'V')
        && (b'1'..=b'5').contains(&bytes[after_num + 1])
        && (after_num + 2 == bytes.len() || !bytes[after_num + 2].is_ascii_alphanumeric())
    {
        return true;
    }

    if n <= 10 && after_num + 2 <= bytes.len() {
        if let Ok(raw_suf) = std::str::from_utf8(&bytes[after_num..after_num + 2]) {
            let suf = raw_suf.to_ascii_lowercase();
            if matches!(suf.as_str(), "st" | "nd" | "rd" | "th")
                && (after_num + 2 == bytes.len() || !bytes[after_num + 2].is_ascii_alphanumeric())
            {
                return true;
            }
        }
    }

    // 3. Next 1-2 ASCII words for unambiguous prose list counting
    if n <= 10 {
        let mut cur = after_num;
        for _ in 0..2 {
            while cur < bytes.len()
                && (matches!(bytes[cur], b' ' | b'\t') || is_wrapper_byte(bytes[cur]))
            {
                cur += 1;
            }
            if cur >= bytes.len() {
                break;
            }
            let w_start = cur;
            while cur < bytes.len() && bytes[cur].is_ascii_alphabetic() {
                cur += 1;
            }
            if cur == w_start {
                break;
            }
            if cur < bytes.len() && bytes[cur].is_ascii_alphanumeric() {
                break;
            }
            if let Ok(raw_word) = std::str::from_utf8(&bytes[w_start..cur]) {
                let lower = raw_word.to_ascii_lowercase();
                if is_counting_noun_up_to_10(&lower) || (n <= 5 && is_counting_noun_up_to_5(&lower))
                {
                    return true;
                }
            }
        }
    }

    false
}

const ADC_FORBIDDEN_PHRASES: &[&str] = &[
    "smite damage",
    "primal smite",
    "unleashed smite",
    "companion treats",
    "companion treat",
    "camp cycling",
    "opening clear",
    "jungle clear",
];

const JUNGLE_FORBIDDEN_PHRASES: &[&str] = &[
    "support synergy",
    "level-2 wave crash",
    "level 2 wave crash",
    "doran's blade reset",
    "doran\u{2019}s blade reset",
];

const REMOVED_SEASON_16_PHRASES: &[&str] = &["atakhan", "feats of strength"];

fn find_role_phrase_matches(text: &str, phrases: &[&str]) -> Vec<String> {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut hits = Vec::new();
    let mut cursor = 0usize;
    while cursor < lower.len() {
        let mut best: Option<(usize, usize)> = None;
        for &phrase in phrases {
            let mut p_cursor = cursor;
            while p_cursor < lower.len() {
                let Some(rel) = lower[p_cursor..].find(phrase) else {
                    break;
                };
                let idx = p_cursor + rel;
                let end = idx + phrase.len();
                let before_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
                let after_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
                if before_ok && after_ok {
                    if best.is_none_or(|(best_idx, _)| idx < best_idx) {
                        best = Some((idx, phrase.len()));
                    }
                    break;
                }
                let mut next = idx + 1;
                while next < lower.len() && !lower.is_char_boundary(next) {
                    next += 1;
                }
                p_cursor = next;
            }
        }
        let Some((best_idx, best_len)) = best else {
            break;
        };
        if let Some(slice) = text.get(best_idx..best_idx + best_len) {
            hits.push(slice.to_string());
        }
        cursor = best_idx + best_len;
    }
    hits
}

/// Validates that an LLM response does not hallucinate metrics, timestamps,
/// percentages, or gold deltas absent from the grounded JSON telemetry context.
pub fn validate_grounded_ai_response(context: &str, response: &str) -> Result<(), Vec<String>> {
    let mut facts = GroundedFacts::default();
    let mut parsed_context_role: Option<String> = None;
    if let Ok(parsed) = serde_json::from_str::<Value>(context) {
        facts.structured_json = true;
        collect_json_grounded_tokens(&parsed, "", &mut facts);
        if let Some(role) = parsed.get("role").and_then(|v| v.as_str()) {
            parsed_context_role = Some(role.trim().to_ascii_lowercase());
        }
    } else {
        collect_numbers_from_str(context, "", &mut facts);
    }

    let mut ungrounded = Vec::new();
    let mut seen_ungrounded = HashSet::new();
    let mut push_ungrounded = |tok: String| {
        if seen_ungrounded.insert(tok.clone()) {
            ungrounded.push(tok);
        }
    };

    if matches!(
        parsed_context_role.as_deref(),
        Some("bottom" | "bot" | "adc")
    ) {
        for m in find_role_phrase_matches(response, ADC_FORBIDDEN_PHRASES) {
            push_ungrounded(format!("wrong-role:{m}"));
        }
    } else if matches!(parsed_context_role.as_deref(), Some("jungle")) {
        for m in find_role_phrase_matches(response, JUNGLE_FORBIDDEN_PHRASES) {
            push_ungrounded(format!("wrong-role:{m}"));
        }
    }
    let lower_ctx = context.to_ascii_lowercase();
    for m in find_role_phrase_matches(response, REMOVED_SEASON_16_PHRASES) {
        if !lower_ctx.contains(&m.to_ascii_lowercase()) {
            push_ungrounded(format!("obsolete-patch:{m}"));
        }
    }

    for line in response.lines() {
        let stripped = strip_list_prefix(line);
        let normalized_line = normalize_comma_thousands(stripped);
        let bytes = normalized_line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            let prev_non_numeric_boundary = i == 0
                || (!bytes[i - 1].is_ascii_alphanumeric()
                    && !matches!(bytes[i - 1], b'.' | b':' | b'_'));
            let is_signed_digit =
                matches!(b, b'+' | b'-') && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit();
            if prev_non_numeric_boundary && (b.is_ascii_digit() || is_signed_digit) {
                let start = i;
                if is_signed_digit {
                    i += 1;
                }
                while i < bytes.len()
                    && (bytes[i].is_ascii_digit() || bytes[i] == b'.' || bytes[i] == b':')
                {
                    i += 1;
                }
                let raw = &normalized_line[start..i];
                let token = raw.trim_end_matches(['.', ':']);
                if token.is_empty() {
                    continue;
                }
                let after_num = start + token.len();
                let (unit_kind, unit_label) = classify_unit_at(bytes, after_num);
                if !token.contains(':')
                    && !token.contains('.')
                    && !token.starts_with('+')
                    && !token.starts_with('-')
                    && unit_kind == UnitKind::None
                {
                    if let Ok(n) = token.parse::<i64>() {
                        if is_exempt_plain_integer(bytes, start, after_num, n) {
                            continue;
                        }
                    }
                }

                let explicit_sign = token.starts_with('+') || token.starts_with('-');
                let lookup = token.trim_start_matches('+');
                let is_grounded = if lookup.contains(':') {
                    if let Some(sec) = parse_hms_seconds(lookup) {
                        facts.exact_tokens.contains(lookup)
                            || facts.time_sec.contains(&sec)
                            || sec
                                .checked_sub(1)
                                .is_some_and(|v| facts.time_sec.contains(&v))
                            || sec
                                .checked_add(1)
                                .is_some_and(|v| facts.time_sec.contains(&v))
                            || (!facts.structured_json
                                && (facts.exact_tokens.contains(&sec.to_string())
                                    || sec.checked_sub(1).is_some_and(|v| {
                                        facts.exact_tokens.contains(&v.to_string())
                                    })
                                    || sec.checked_add(1).is_some_and(|v| {
                                        facts.exact_tokens.contains(&v.to_string())
                                    })))
                    } else {
                        false
                    }
                } else if let Ok(f) = lookup.parse::<f64>() {
                    match unit_kind {
                        UnitKind::Thousand => {
                            let pool = if facts.structured_json {
                                &facts.gold_floats
                            } else {
                                &facts.all_floats
                            };
                            let scaled = f * 1000.0;
                            if token.contains('.') {
                                pool.iter()
                                    .any(|&g| matches_value(g, scaled, explicit_sign, 55.0))
                            } else {
                                pool.iter().any(|&g| {
                                    g.abs() >= 500.0
                                        && js_round(g.abs() / 1000.0) == f.abs()
                                        && (if explicit_sign {
                                            same_sign_or_zero(g, scaled)
                                        } else {
                                            g <= 0.0 || same_sign_or_zero(g, scaled)
                                        })
                                })
                            }
                        }
                        UnitKind::Gold => {
                            let pool = if facts.structured_json {
                                &facts.gold_floats
                            } else {
                                &facts.all_floats
                            };
                            pool.iter()
                                .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                        }
                        UnitKind::Percent => {
                            let pool = if facts.structured_json {
                                &facts.percent_floats
                            } else {
                                &facts.all_floats
                            };
                            if token.contains('.') {
                                pool.iter()
                                    .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                            } else {
                                pool.iter().any(|&g| {
                                    (js_round(g) == f
                                        || (!explicit_sign && g < 0.0 && js_round(g.abs()) == f))
                                        && if explicit_sign {
                                            same_sign_or_zero(g, f)
                                        } else {
                                            same_sign_or_zero(g, f) || g < 0.0
                                        }
                                })
                            }
                        }
                        UnitKind::Minutes => {
                            if !explicit_sign
                                && (f - js_round(f)).abs() <= 0.05
                                && facts.time_min.contains(&js_round_i64(f))
                            {
                                true
                            } else if !facts.structured_json {
                                facts
                                    .all_floats
                                    .iter()
                                    .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                            } else {
                                false
                            }
                        }
                        UnitKind::Seconds => {
                            let sec = js_round_i64(f);
                            if !explicit_sign
                                && (f - js_round(f)).abs() <= 0.05
                                && (facts.time_sec.contains(&sec)
                                    || sec
                                        .checked_sub(1)
                                        .is_some_and(|v| facts.time_sec.contains(&v))
                                    || sec
                                        .checked_add(1)
                                        .is_some_and(|v| facts.time_sec.contains(&v)))
                            {
                                true
                            } else if !facts.structured_json {
                                facts
                                    .all_floats
                                    .iter()
                                    .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                            } else {
                                false
                            }
                        }
                        UnitKind::Cs => {
                            let pool = if facts.structured_json {
                                &facts.cs_floats
                            } else {
                                &facts.all_floats
                            };
                            pool.iter()
                                .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                        }
                        UnitKind::CombatCount => {
                            let pool = if facts.structured_json {
                                &facts.combat_floats
                            } else {
                                &facts.all_floats
                            };
                            pool.iter()
                                .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                        }
                        UnitKind::Ward => {
                            let pool = if facts.structured_json {
                                &facts.ward_floats
                            } else {
                                &facts.all_floats
                            };
                            pool.iter()
                                .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                        }
                        UnitKind::None => {
                            let before = &normalized_line[..start];
                            if (lookup == "0" && before.trim_end().ends_with("\"timestampSec\":"))
                                || (!explicit_sign
                                    && !token.contains('.')
                                    && facts.exact_tokens.contains(lookup))
                            {
                                true
                            } else {
                                facts
                                    .all_floats
                                    .iter()
                                    .any(|&g| matches_value(g, f, explicit_sign, 0.05))
                            }
                        }
                    }
                } else {
                    false
                };

                if !is_grounded {
                    push_ungrounded(format!("{token}{unit_label}"));
                }
            } else {
                i += 1;
            }
        }
    }

    if ungrounded.is_empty() {
        Ok(())
    } else {
        Err(ungrounded)
    }
}

/// Dedicated HTTP client with 90s timeout for external AI APIs & local Ollama inference.
pub fn build_ai_client() -> AppResult<Client> {
    Client::builder()
        .use_rustls_tls()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| AppError::AiCoach(e.to_string()))
}

const MAX_AI_CONTEXT_BYTES: usize = 64 * 1024;
const MAX_AI_RESPONSE_BYTES: usize = 128 * 1024;
const MAX_AI_MODELS_RESPONSE_BYTES: usize = 512 * 1024;
const ANTHROPIC_API_VERSION: &str = "2023-06-01";

pub fn validate_ollama_endpoint(endpoint: &str) -> AppResult<Url> {
    let parsed = Url::parse(endpoint.trim())
        .map_err(|e| AppError::SecurityPolicy(format!("Invalid Ollama endpoint URL: {e}")))?;
    if parsed.scheme() != "http" {
        return Err(AppError::SecurityPolicy(
            "Local Ollama endpoint must use http:// loopback".to_string(),
        ));
    }
    let host = parsed.host_str().unwrap_or("");
    if host != "127.0.0.1" && host != "[::1]" && host != "::1" {
        return Err(AppError::SecurityPolicy(
            "Local Ollama endpoint must target 127.0.0.1 or [::1]".to_string(),
        ));
    }
    let port = parsed.port_or_known_default().unwrap_or(0);
    if !(11434..=11440).contains(&port) {
        return Err(AppError::SecurityPolicy(
            "Local Ollama endpoint port must be between 11434 and 11440".to_string(),
        ));
    }
    Ok(parsed)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProviderErrorDiagnostic {
    message: String,
    retryable: bool,
    retry_after_ms: Option<u64>,
}

fn sanitize_provider_error_detail(body_text: &str) -> String {
    let extracted = serde_json::from_str::<Value>(body_text)
        .ok()
        .and_then(|v| {
            v["error"]["message"]
                .as_str()
                .or_else(|| v["error"].as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| body_text.to_string());
    let cleaned: String = extracted
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    cleaned.chars().take(220).collect()
}

fn parse_retry_after_ms(header: Option<&str>) -> Option<u64> {
    header
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(|secs| secs.saturating_mul(1000).clamp(250, 5_000))
}

fn parse_body_retry_delay_ms(body_text: &str) -> Option<u64> {
    let lower = body_text.to_ascii_lowercase();
    for needle in ["\"retrydelay\"", "retry in "] {
        if let Some(idx) = lower.find(needle) {
            let rest = &lower[idx + needle.len()..];
            let trimmed = rest.trim_start_matches([':', '"', ' ']);
            let num_str: String = trimmed
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.')
                .collect();
            if let Ok(secs) = num_str.parse::<f64>() {
                if secs.is_finite() && secs >= 0.0 {
                    return Some(((secs * 1000.0).round() as u64).clamp(250, 5_000));
                }
            }
        }
    }
    None
}

fn classify_provider_http_error(
    provider: &str,
    model: &str,
    status: reqwest::StatusCode,
    retry_after_header: Option<&str>,
    body_text: &str,
) -> ProviderErrorDiagnostic {
    let code = status.as_u16();
    let detail = sanitize_provider_error_detail(body_text);
    let lower_all = format!("{body_text} {detail}").to_ascii_lowercase();
    let suffix = if detail.is_empty() {
        String::new()
    } else {
        format!(" ({detail})")
    };

    if code == 402
        || ((code == 429 || code == 403)
            && (lower_all.contains("prepayment")
                || lower_all.contains("prepaid")
                || lower_all.contains("insufficient balance")
                || lower_all.contains("credit balance")
                || lower_all.contains("billing balance")
                || lower_all.contains("balance greater than")))
    {
        let msg = if provider == "gemini" {
            format!(
                "Google AI Studio requires a positive prepaid balance (>$0, e.g. small minimum top-up) to activate Paid-Tier & GCP/Developer credits, or switch to a Free-Tier model (gemini-4-hydrogen, gemini-3.8-flash, gemini-3.5-flash-lite) in Settings.{suffix}"
            )
        } else if provider == "openai" {
            format!(
                "OpenAI API requires active billing credits (HTTP {code}). Check your OpenAI Platform balance or switch to Google Gemini Free Tier / Local Ollama.{suffix}"
            )
        } else {
            format!("{provider} API returned HTTP {status}.{suffix}")
        };
        return ProviderErrorDiagnostic {
            message: msg,
            retryable: false,
            retry_after_ms: None,
        };
    }

    if code == 429 {
        if lower_all.contains("limit: 0")
            || lower_all.contains("limit:0")
            || lower_all.contains("insufficient_quota")
            || lower_all.contains("prepayment")
            || lower_all.contains("prepaid")
            || lower_all.contains("billing account")
            || lower_all.contains("enable billing")
        {
            let msg = if provider == "gemini" {
                format!(
                    "Gemini model '{model}' has 0 free-tier quota or requires active AI Studio billing (>$0 prepay balance). Switch to a Free-Tier model (gemini-4-hydrogen, gemini-3.8-flash, gemini-3.5-flash-lite) or link/top up billing in AI Studio.{suffix}"
                )
            } else {
                format!(
                    "{provider} API quota or billing credits exhausted (HTTP 429). Check billing and usage limits for your account.{suffix}"
                )
            };
            return ProviderErrorDiagnostic {
                message: msg,
                retryable: false,
                retry_after_ms: None,
            };
        }

        let retry_ms = parse_retry_after_ms(retry_after_header)
            .or_else(|| parse_body_retry_delay_ms(body_text))
            .unwrap_or(1_500);
        return ProviderErrorDiagnostic {
            message: format!(
                "{provider} rate limit reached for '{model}' (HTTP 429 Too Many Requests). Wait briefly or switch to gemini-3.5-flash-lite for higher free-tier headroom.{suffix}"
            ),
            retryable: true,
            retry_after_ms: Some(retry_ms),
        };
    }

    if code == 401 || code == 403 {
        return ProviderErrorDiagnostic {
            message: format!(
                "API key rejected (HTTP {code}). Verify your saved {provider} key in Settings.{suffix}"
            ),
            retryable: false,
            retry_after_ms: None,
        };
    }

    if code == 404 {
        return ProviderErrorDiagnostic {
            message: format!(
                "Model '{model}' was not found on {provider} (HTTP 404). Select a curated preset in Settings -> AI Coach.{suffix}"
            ),
            retryable: false,
            retry_after_ms: None,
        };
    }

    ProviderErrorDiagnostic {
        message: format!("{provider} API returned HTTP {status}.{suffix}"),
        retryable: false,
        retry_after_ms: None,
    }
}

async fn read_capped_error_body(mut res: reqwest::Response) -> String {
    const MAX_BYTES: usize = 8_192;
    let mut buf = Vec::with_capacity(1024);
    while buf.len() < MAX_BYTES {
        match res.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = MAX_BYTES - buf.len();
                let take = chunk.len().min(remaining);
                buf.extend_from_slice(&chunk[..take]);
                if take < chunk.len() {
                    break;
                }
            }
            Ok(None) | Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).to_string()
}

async fn read_capped_json_body_with_limit(
    mut res: reqwest::Response,
    provider: &str,
    max_bytes: usize,
) -> AppResult<Value> {
    if let Some(len) = res.content_length() {
        if len > max_bytes as u64 {
            return Err(AppError::AiCoach(format!(
                "{provider} response exceeded the {} KB safety limit.",
                max_bytes / 1024
            )));
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| AppError::AiCoach(format!("Failed reading {provider} response: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AppError::AiCoach(format!(
                "{provider} response exceeded the {} KB safety limit.",
                max_bytes / 1024
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf).map_err(|e| AppError::AiCoach(e.to_string()))
}

async fn read_capped_json_body(res: reqwest::Response, provider: &str) -> AppResult<Value> {
    read_capped_json_body_with_limit(res, provider, MAX_AI_RESPONSE_BYTES).await
}

fn parse_anthropic_message_text(body: &Value) -> Option<String> {
    let blocks = body.get("content")?.as_array()?;
    let parts: Vec<&str> = blocks
        .iter()
        .filter_map(|b| {
            let kind = b.get("type").and_then(|v| v.as_str());
            if kind.is_none() || kind == Some("text") {
                b.get("text").and_then(|v| v.as_str()).map(str::trim)
            } else {
                None
            }
        })
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

fn extract_model_ids_for_provider(provider: &str, body: &Value) -> Vec<String> {
    let mut ids: Vec<String> = match provider {
        "gemini" => body
            .get("models")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let supports_gen = item
                    .get("supportedGenerationMethods")
                    .and_then(|m| m.as_array())
                    .is_some_and(|arr| arr.iter().any(|x| x.as_str() == Some("generateContent")));
                if !supports_gen {
                    return None;
                }
                let raw = item.get("name")?.as_str()?;
                Some(raw.strip_prefix("models/").unwrap_or(raw).to_string())
            })
            .collect(),
        "openai" => body
            .get("data")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("id")?.as_str().map(ToString::to_string))
            .filter(|id| {
                id.starts_with("gpt-")
                    || id.starts_with("o1")
                    || id.starts_with("o3")
                    || id.starts_with("o4")
            })
            .collect(),
        "anthropic" => body
            .get("data")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("id")?.as_str().map(ToString::to_string))
            .collect(),
        "ollama" => body
            .get("models")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("name")?.as_str().map(ToString::to_string))
            .collect(),
        _ => Vec::new(),
    };
    ids.retain(|id| validate_model_name(id, id).is_ok());
    ids.sort();
    ids.dedup();
    ids
}

fn validate_model_name(model: &str, default_model: &str) -> AppResult<String> {
    let candidate = if model.trim().is_empty() {
        default_model
    } else {
        model.trim()
    };
    if candidate.len() > 128
        || candidate.starts_with('.')
        || candidate.contains("..")
        || !candidate
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err(AppError::SecurityPolicy(
            "AI model identifier contains unsupported characters".to_string(),
        ));
    }
    Ok(candidate.to_string())
}

fn is_pii_key(key: &str) -> bool {
    let normalized: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if matches!(
        normalized.as_str(),
        "puuid"
            | "summonerid"
            | "accountid"
            | "riotid"
            | "riotidgamename"
            | "riotidtagline"
            | "gamename"
            | "tagline"
            | "summonername"
            | "playername"
            | "killername"
            | "victimname"
            | "assisters"
            | "email"
            | "apikey"
            | "apikeys"
            | "accesstoken"
            | "bearertoken"
            | "token"
            | "authorization"
            | "secret"
            | "password"
            | "matchupnote"
            | "personalnote"
    ) {
        return true;
    }
    const SENSITIVE_SUBSTRINGS: &[&str] = &[
        "puuid",
        "riotid",
        "summonername",
        "playername",
        "killername",
        "victimname",
        "assister",
        "apikey",
        "accesstoken",
        "bearertoken",
        "secret",
        "password",
        "authorization",
    ];
    SENSITIVE_SUBSTRINGS
        .iter()
        .any(|needle| normalized.contains(needle))
}

fn scrub_riot_ids_in_text(input: &str) -> String {
    if !input.contains('#') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '#' && i > 0 && i + 1 < chars.len() && chars[i + 1].is_ascii_alphanumeric() {
            // Walk back up to 16 non-delimiter chars for the gameName part
            let mut back = 0;
            while back < 24 && !out.is_empty() {
                let prev = out.chars().last().unwrap_or(' ');
                if prev.is_whitespace() || matches!(prev, '"' | '\'' | ':' | ',' | '(' | '[' | '/')
                {
                    break;
                }
                out.pop();
                back += 1;
            }
            if back >= 2 {
                // Skip tagLine chars (2..=8 alphanumeric)
                let mut j = i + 1;
                while j < chars.len() && chars[j].is_ascii_alphanumeric() && (j - i - 1) < 8 {
                    j += 1;
                }
                out.push_str("[REDACTED_RIOT_ID]");
                i = j;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn strip_pii_from_value(value: &mut Value) {
    match value {
        Value::Object(map) => {
            map.retain(|k, _| !is_pii_key(k));
            for v in map.values_mut() {
                strip_pii_from_value(v);
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                strip_pii_from_value(item);
            }
        }
        Value::String(s) if s.contains('#') => {
            *s = scrub_riot_ids_in_text(s);
        }
        _ => {}
    }
}

/// Strips player-identifying and credential fields recursively from AI match-context JSON.
pub fn sanitize_ai_context_json(context: &str) -> AppResult<String> {
    let mut parsed: Value = serde_json::from_str(context).map_err(|e| {
        AppError::SecurityPolicy(format!("AI match context must be valid JSON: {e}"))
    })?;
    strip_pii_from_value(&mut parsed);
    serde_json::to_string(&parsed).map_err(|e| AppError::AiCoach(e.to_string()))
}

async fn call_ai_provider(
    client: &Client,
    config: &AiCoachConfig,
    api_key: Option<String>,
    system_prompt: &str,
    user_prompt: &str,
    max_tokens: Option<u32>,
) -> AppResult<(String, String)> {
    match config.provider.as_str() {
        "gemini" => {
            let key = api_key.ok_or_else(|| {
                AppError::Credential("Save your Gemini API key in Settings first.".to_string())
            })?;
            let model = validate_model_name(&config.model, "gemini-3.8-flash")?;
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            );
            let mut payload = json!({
                "systemInstruction": { "parts": [{ "text": system_prompt }] },
                "contents": [{ "parts": [{ "text": user_prompt }] }]
            });
            if let Some(tokens) = max_tokens {
                payload["generationConfig"] = json!({ "maxOutputTokens": tokens });
            }

            for attempt in 1u64..=3 {
                let res = client
                    .post(&url)
                    .header("x-goog-api-key", &key)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|e| AppError::AiCoach(format!("Gemini request failed: {e}")))?;

                if res.status().is_success() {
                    let body = read_capped_json_body(res, "Gemini").await?;
                    let text = body["candidates"][0]["content"]["parts"][0]["text"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            AppError::AiCoach(
                                "Gemini returned an empty coaching response.".to_string(),
                            )
                        })?
                        .to_string();
                    return Ok((model, text));
                }

                let status = res.status();
                let retry_after = res
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let body_text = read_capped_error_body(res).await;
                let diag = classify_provider_http_error(
                    "gemini",
                    &model,
                    status,
                    retry_after.as_deref(),
                    &body_text,
                );
                if diag.retryable && attempt < 3 {
                    let delay_ms = diag
                        .retry_after_ms
                        .unwrap_or_else(|| 1_000 * attempt)
                        .min(5_000);
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(AppError::AiCoach(diag.message));
            }
            Err(AppError::AiCoach(
                "Gemini rate limit exceeded after retries.".to_string(),
            ))
        }
        "openai" => {
            let key = api_key.ok_or_else(|| {
                AppError::Credential("Save your OpenAI API key in Settings first.".to_string())
            })?;
            let model = validate_model_name(&config.model, "gpt-6-luna")?;
            let mut payload = json!({
                "model": model,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            if let Some(tokens) = max_tokens {
                payload["max_completion_tokens"] = json!(tokens);
            }

            for attempt in 1u64..=3 {
                let res = client
                    .post("https://api.openai.com/v1/chat/completions")
                    .bearer_auth(&key)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|e| AppError::AiCoach(format!("OpenAI request failed: {e}")))?;

                if res.status().is_success() {
                    let body = read_capped_json_body(res, "OpenAI").await?;
                    let text = body["choices"][0]["message"]["content"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            AppError::AiCoach(
                                "OpenAI returned an empty coaching response.".to_string(),
                            )
                        })?
                        .to_string();
                    return Ok((model, text));
                }

                let status = res.status();
                let retry_after = res
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let body_text = read_capped_error_body(res).await;
                let diag = classify_provider_http_error(
                    "openai",
                    &model,
                    status,
                    retry_after.as_deref(),
                    &body_text,
                );
                if diag.retryable && attempt < 3 {
                    let delay_ms = diag
                        .retry_after_ms
                        .unwrap_or_else(|| 1_000 * attempt)
                        .min(5_000);
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(AppError::AiCoach(diag.message));
            }
            Err(AppError::AiCoach(
                "OpenAI rate limit exceeded after retries.".to_string(),
            ))
        }
        "anthropic" => {
            let key = api_key.ok_or_else(|| {
                AppError::Credential("Save your Anthropic API key in Settings first.".to_string())
            })?;
            let model = validate_model_name(&config.model, "claude-sonnet-5-5")?;
            let payload = json!({
                "model": model,
                "max_tokens": max_tokens.unwrap_or(1024),
                "system": system_prompt,
                "messages": [
                    { "role": "user", "content": user_prompt }
                ]
            });

            for attempt in 1u64..=3 {
                let res = client
                    .post("https://api.anthropic.com/v1/messages")
                    .header("x-api-key", &key)
                    .header("anthropic-version", ANTHROPIC_API_VERSION)
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|e| AppError::AiCoach(format!("Anthropic request failed: {e}")))?;

                if res.status().is_success() {
                    let body = read_capped_json_body(res, "Anthropic").await?;
                    let text = parse_anthropic_message_text(&body).ok_or_else(|| {
                        AppError::AiCoach(
                            "Anthropic returned an empty coaching response.".to_string(),
                        )
                    })?;
                    return Ok((model, text));
                }

                let status = res.status();
                let retry_after = res
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                let body_text = read_capped_error_body(res).await;
                let diag = classify_provider_http_error(
                    "anthropic",
                    &model,
                    status,
                    retry_after.as_deref(),
                    &body_text,
                );
                if diag.retryable && attempt < 3 {
                    let delay_ms = diag
                        .retry_after_ms
                        .unwrap_or_else(|| 1_000 * attempt)
                        .min(5_000);
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(AppError::AiCoach(diag.message));
            }
            Err(AppError::AiCoach(
                "Anthropic rate limit exceeded after retries.".to_string(),
            ))
        }
        "ollama" => {
            let base = validate_ollama_endpoint(&config.endpoint)?;
            let url = base
                .join("api/generate")
                .map_err(|e| AppError::AiCoach(e.to_string()))?;
            let model = validate_model_name(&config.model, "llama3.1:8b")?;
            let mut payload = json!({
                "model": model,
                "prompt": format!("{system_prompt}\n\n{user_prompt}"),
                "stream": false
            });
            if let Some(tokens) = max_tokens {
                payload["options"] = json!({ "num_predict": tokens });
            }
            let res = client
                .post(url)
                .json(&payload)
                .send()
                .await
                .map_err(|e| AppError::AiCoach(format!("Ollama request failed: {e}")))?;

            if !res.status().is_success() {
                let status = res.status();
                let body_text = read_capped_error_body(res).await;
                let diag = classify_provider_http_error("ollama", &model, status, None, &body_text);
                return Err(AppError::AiCoach(diag.message));
            }
            let body = read_capped_json_body(res, "Ollama").await?;
            let text = body["response"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::AiCoach("Ollama returned an empty coaching response.".to_string())
                })?
                .to_string();
            Ok((model, text))
        }
        _ => Err(AppError::AiCoach(
            "AI Coach is currently set to Off in Settings.".to_string(),
        )),
    }
}

pub fn build_debrief_system_prompt(context: &str) -> &'static str {
    let parsed = serde_json::from_str::<Value>(context).ok();
    let is_adc = parsed
        .as_ref()
        .and_then(|v| v.get("role"))
        .and_then(|v| v.as_str())
        .is_some_and(|r| {
            matches!(
                r.trim().to_ascii_lowercase().as_str(),
                "bottom" | "bot" | "adc"
            )
        });
    let is_post_game = parsed
        .as_ref()
        .is_some_and(|v| v.get("kpis").is_some_and(|k| !k.is_null()));

    match (is_adc, is_post_game) {
        (true, true) => {
            "You are a concise, constructive League of Legends ADC (bot lane) coach reviewing a completed match. Return ONLY valid JSON with no markdown code fences using schema {\"summary\":\"one concise sentence\",\"moments\":[{\"timestampSec\":number,\"title\":\"short 4-7 word moment title\",\"kpi\":\"CS/min|Positioning|Damage Share|Macro\",\"fix\":\"one actionable coaching fix\"}]}. Include 3 or 4 moments covering laning CS/min, positioning/deaths, damage share, and mid-game transitions. STRICT FACTUAL GROUNDING: cite ONLY numbers, timestamps, percentages, or gold figures present in the JSON telemetry context (use 0 for timestampSec when referencing an overall game KPI without a specific timestamp). Never invent or estimate levels, timers, benchmarks, statistics, or summoner names, and NEVER mention jungle concepts such as Smite, camp cycling, opening clear, or jungle clear; give qualitative advice without extra numbers."
        }
        (true, false) => {
            "You are a concise, constructive League of Legends ADC (bot lane) coach briefing the player before or during a match. Give 3 or 4 actionable '-' bullet points covering the 2v2 lane plan, support synergy, threat windows, and teamfight positioning. Format as plain '-' bullets with NO headings, NO numbered lists, and NO intro/outro counts. STRICT FACTUAL GROUNDING: cite ONLY numbers, timestamps, percentages, or gold figures present in the JSON telemetry context. Never invent or estimate levels, timers, benchmarks, statistics, or summoner names, and NEVER mention jungle concepts such as Smite, camp cycling, opening clear, or jungle clear; give qualitative advice without extra numbers."
        }
        (false, true) => {
            "You are a concise, constructive League of Legends jungle coach reviewing a completed match. Return ONLY valid JSON with no markdown code fences using schema {\"summary\":\"one concise sentence\",\"moments\":[{\"timestampSec\":number,\"title\":\"short 4-7 word moment title\",\"kpi\":\"Pathing|Objectives|Vision|Macro\",\"fix\":\"one actionable coaching fix\"}]}. Include 3 or 4 moments covering pathing, objectives, vision, and macro. STRICT FACTUAL GROUNDING: cite ONLY numbers, timestamps, percentages, or gold figures present in the JSON telemetry context (use 0 for timestampSec when referencing an overall game KPI without a specific timestamp). Never invent or estimate levels, timers, benchmarks, statistics, or summoner names; give qualitative advice without extra numbers."
        }
        (false, false) => {
            "You are a concise, constructive League of Legends jungle coach briefing the player before or during a match. Give 3 or 4 actionable '-' bullet points covering first clear tempo, strong-side ganks, objective setup, and vision. Format as plain '-' bullets with NO headings, NO numbered lists, and NO intro/outro counts. STRICT FACTUAL GROUNDING: cite ONLY numbers, timestamps, percentages, or gold figures present in the JSON telemetry context. Never invent or estimate levels, timers, benchmarks, statistics, or summoner names; give qualitative advice without extra numbers."
        }
    }
}

async fn generate_ai_debrief_with_runner<F, Fut>(context: &str, mut runner: F) -> AppResult<String>
where
    F: FnMut(String, String) -> Fut,
    Fut: std::future::Future<Output = AppResult<String>>,
{
    if context.len() > MAX_AI_CONTEXT_BYTES {
        return Err(AppError::SecurityPolicy(
            "AI coaching telemetry context exceeds the 64 KB size limit".to_string(),
        ));
    }
    let system_prompt = build_debrief_system_prompt(context).to_string();
    let is_post_game = system_prompt.contains("Return ONLY valid JSON");
    let first_reply = runner(system_prompt.clone(), context.to_string()).await?;

    let Err(first_ungrounded) = validate_grounded_ai_response(context, &first_reply) else {
        return Ok(first_reply);
    };

    let format_instruction = if is_post_game {
        "Rewrite the coaching response using ONLY the exact required JSON object schema {\"summary\":...,\"moments\":[...]} with NO markdown code fences"
    } else {
        "Rewrite the coaching response as 3 or 4 plain '-' bullet points"
    };

    let repair_prompt = format!(
        "Original telemetry JSON:\n{context}\n\nYour previous draft:\n{first_reply}\n\nYour previous draft was rejected because it included ungrounded numbers or wrong-role terms: {}.\n{format_instruction} using ONLY numbers/timestamps/percentages present in the original telemetry JSON above, or replace rejected figures with qualitative guidance. Do not add extra prose or any new numbers.",
        first_ungrounded.join(", ")
    );

    let second_reply = runner(system_prompt, repair_prompt).await?;
    if let Err(second_ungrounded) = validate_grounded_ai_response(context, &second_reply) {
        return Err(AppError::AiCoach(format!(
            "AI Coach response rejected by numeric fact validator after self-correction — invented or ungrounded figures: {}",
            second_ungrounded.join(", ")
        )));
    }

    Ok(second_reply)
}

pub async fn generate_ai_debrief(
    client: &Client,
    config: &AiCoachConfig,
    api_key: Option<String>,
    context: &str,
) -> AppResult<String> {
    generate_ai_debrief_with_runner(context, |sys_prompt, user_prompt| {
        let key = api_key.clone();
        async move {
            let (_model, raw_text) =
                call_ai_provider(client, config, key, &sys_prompt, &user_prompt, None).await?;
            Ok(raw_text)
        }
    })
    .await
}

pub async fn test_ai_connection(
    client: &Client,
    config: &AiCoachConfig,
    api_key: Option<String>,
) -> AppResult<String> {
    if config.provider == "off" {
        return Err(AppError::AiCoach(
            "Select an AI provider (Google Gemini, OpenAI, Anthropic, or Local Ollama) first."
                .to_string(),
        ));
    }
    let provider_label = match config.provider.as_str() {
        "gemini" => "Google Gemini",
        "openai" => "OpenAI",
        "anthropic" => "Anthropic Claude",
        "ollama" => "Local Ollama",
        other => other,
    };
    let (resolved_model, _reply) = call_ai_provider(
        client,
        config,
        api_key,
        "Reply with OK.",
        "Connection test.",
        Some(8),
    )
    .await?;
    Ok(format!(
        "Connected to {provider_label} ({resolved_model}) — ready for coaching debriefs."
    ))
}

pub async fn list_ai_models(
    client: &Client,
    provider: &str,
    api_key: Option<String>,
    endpoint: &str,
) -> AppResult<Vec<String>> {
    let norm = provider.trim().to_ascii_lowercase();
    let res = match norm.as_str() {
        "gemini" => {
            let key = api_key.ok_or_else(|| {
                AppError::Credential("Save your Gemini API key in Settings first.".to_string())
            })?;
            client
                .get("https://generativelanguage.googleapis.com/v1beta/models")
                .header("x-goog-api-key", &key)
                .send()
                .await
                .map_err(|e| AppError::AiCoach(format!("Gemini model listing failed: {e}")))?
        }
        "openai" => {
            let key = api_key.ok_or_else(|| {
                AppError::Credential("Save your OpenAI API key in Settings first.".to_string())
            })?;
            client
                .get("https://api.openai.com/v1/models")
                .bearer_auth(&key)
                .send()
                .await
                .map_err(|e| AppError::AiCoach(format!("OpenAI model listing failed: {e}")))?
        }
        "anthropic" => {
            let key = api_key.ok_or_else(|| {
                AppError::Credential("Save your Anthropic API key in Settings first.".to_string())
            })?;
            client
                .get("https://api.anthropic.com/v1/models")
                .header("x-api-key", &key)
                .header("anthropic-version", ANTHROPIC_API_VERSION)
                .send()
                .await
                .map_err(|e| AppError::AiCoach(format!("Anthropic model listing failed: {e}")))?
        }
        "ollama" => {
            let base = validate_ollama_endpoint(endpoint)?;
            let url = base
                .join("api/tags")
                .map_err(|e| AppError::AiCoach(e.to_string()))?;
            client
                .get(url)
                .send()
                .await
                .map_err(|e| AppError::AiCoach(format!("Ollama model listing failed: {e}")))?
        }
        _ => {
            return Err(AppError::AiCoach(
                "Select an active AI provider before listing live models.".to_string(),
            ))
        }
    };

    if !res.status().is_success() {
        let status = res.status();
        let retry_after = res
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let body_text = read_capped_error_body(res).await;
        let diag =
            classify_provider_http_error(&norm, "", status, retry_after.as_deref(), &body_text);
        return Err(AppError::AiCoach(diag.message));
    }

    let body = read_capped_json_body_with_limit(res, &norm, MAX_AI_MODELS_RESPONSE_BYTES).await?;
    Ok(extract_model_ids_for_provider(&norm, &body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ollama_endpoint_is_loopback() {
        assert!(validate_ollama_endpoint("http://127.0.0.1:11434").is_ok());
        assert!(validate_ollama_endpoint("http://127.0.0.1:11435").is_ok());
        assert!(validate_ollama_endpoint("http://[::1]:11434").is_ok());
        assert!(validate_ollama_endpoint("http://127.0.0.1:8080").is_err());
        assert!(validate_ollama_endpoint("http://localhost:11434").is_err());
        assert!(validate_ollama_endpoint("https://evil.example.com:11434").is_err());
    }

    #[test]
    fn rejects_hallucinated_numbers_while_accepting_grounded_telemetry_summaries() {
        let context = serde_json::json!({
            "championName": "Viego",
            "durationSeconds": 1825,
            "grade": "B",
            "kpis": {
                "csPerMin": 6.4,
                "goldDiffAt15": -320,
                "objectiveSharePct": 50,
                "preObjectiveDeaths": 1
            }
        })
        .to_string();

        let grounded_reply = "\
**1.** Keep clearing toward bot side: your 6.4 CS/min held steady through 30:25.\n\
**4.** Avoid trading down 320g (-320g) before Dragon setups — keep 1 Control Ward ready so 50% objective share rises.";
        assert!(validate_grounded_ai_response(&context, grounded_reply).is_ok());

        let hallucinated_reply = "\
1. Your **9.8 CS/min** crushed the 78.4% benchmark while gaining +1,450g before **22:15** (~1,000 bonus).";
        let errs = validate_grounded_ai_response(&context, hallucinated_reply)
            .expect_err("must reject invented stats");
        assert!(errs.iter().any(|t| t.contains("9.8")));
        assert!(errs.iter().any(|t| t.contains("78.4")));
        assert!(errs
            .iter()
            .any(|t| t.contains("+1450g") || t.contains("1450")));
        assert!(errs.iter().any(|t| t.contains("22:15")));

        let subtle_hallucination = "Your **+320g** lead came with **5.9** CS/min and 2k gold.";
        let subtle_errs = validate_grounded_ai_response(&context, subtle_hallucination)
            .expect_err("must reject flipped sign, near-rounding decimal, and 2k unit");
        assert!(subtle_errs.iter().any(|t| t.contains("320")));
        assert!(subtle_errs.iter().any(|t| t.contains("5.9")));
        assert!(subtle_errs.iter().any(|t| t.contains("2k")));
    }

    #[test]
    fn closes_decimal_bypass_and_validates_unit_scaling_and_hms_parity() {
        let win_con_context = serde_json::json!({
            "championName": "Viego",
            "durationSeconds": 3735,
            "keyLevels": [4, 6, 11, 16],
            "kpis": {
                "csPerMin": 6.4,
                "goldDiffAt15": 1825,
                "objectiveSharePct": 50,
                "visionNegDelta": -3.22
            },
            "objectiveSpawnsSec": {
                "scuttle": 210,
                "dragon": 300,
                "herald": 840,
                "baron": 1500
            },
            "totalGold": 1234567
        })
        .to_string();

        let valid_text = "\
**10.** At 15m your 1.8k gold lead paired cleanly with Herald at 14m and Baron at 25 minutes.\n\
__4.__ Past S14 / patch16.23, 1:02:15 (total 1,234,567) keeps vision near 3.2.";
        assert!(validate_grounded_ai_response(&win_con_context, valid_text).is_ok());

        assert!(validate_grounded_ai_response(&win_con_context, "9.2 CS/min was strong.").is_err());
        assert!(
            validate_grounded_ai_response(&win_con_context, "**500.2** CS/min was strong.")
                .is_err()
        );
        assert!(validate_grounded_ai_response(&win_con_context, "9.*2 CS/min").is_err());
        assert!(validate_grounded_ai_response(&win_con_context, "Push a 6k gold lead.").is_err());
        assert!(
            validate_grounded_ai_response(&win_con_context, "Save 50g for components.").is_err()
        );
        assert!(validate_grounded_ai_response(
            &serde_json::json!({ "kpis": { "csPerMin": 6.4 } }).to_string(),
            "Hit 6 CS/min."
        )
        .is_err());

        let overflow_ctx = serde_json::json!({ "durationSeconds": 1825 }).to_string();
        assert!(validate_grounded_ai_response(&overflow_ctx, "Ended at 29:85.").is_err());
        assert!(validate_grounded_ai_response(&overflow_ctx, "Ended at 0:1825.").is_err());
        assert!(validate_grounded_ai_response(
            &serde_json::json!({ "durationSeconds": 43230 }).to_string(),
            "Ended at 12::30."
        )
        .is_err());

        assert!(validate_grounded_ai_response(&win_con_context, "Secured 6 kills early.").is_err());
        assert!(validate_grounded_ai_response(&overflow_ctx, "Farmed 1825 CS total.").is_err());

        let signed_ctx = serde_json::json!({
            "kpis": { "goldDiffAt15": -320, "csPerMin": 6.4 }
        })
        .to_string();
        assert!(validate_grounded_ai_response(
            &signed_ctx,
            "*10.* Down \u{2212}320g at 6.4 CS/min."
        )
        .is_ok());
        assert!(validate_grounded_ai_response(
            &serde_json::json!({ "kpis": { "goldDiffAt15": 320 } }).to_string(),
            "Down \u{2212}320g early."
        )
        .is_err());
    }

    #[test]
    fn classifies_provider_http_errors_for_billing_quota_and_retry() {
        let gemini_limit_zero = classify_provider_http_error(
            "gemini",
            "gemini-4-neon",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            None,
            r#"{"error":{"code":429,"message":"Quota exceeded for quota metric 'Requests', limit: 0 of model gemini-4-neon","status":"RESOURCE_EXHAUSTED"}}"#,
        );
        assert!(!gemini_limit_zero.retryable);
        assert!(gemini_limit_zero.message.contains("gemini-4-neon"));
        assert!(gemini_limit_zero.message.contains("gemini-4-hydrogen"));
        assert!(gemini_limit_zero.message.contains("gemini-3.8-flash"));

        let gemini_prepay = classify_provider_http_error(
            "gemini",
            "gemini-4-neon",
            reqwest::StatusCode::PAYMENT_REQUIRED,
            None,
            r#"{"error":{"message":"402 - Prepayment credits depleted; balance greater than $0 required."}}"#,
        );
        assert!(!gemini_prepay.retryable);
        assert!(gemini_prepay.message.contains(">$0"));

        let openai_prepay = classify_provider_http_error(
            "openai",
            "gpt-6-luna",
            reqwest::StatusCode::PAYMENT_REQUIRED,
            None,
            r#"{"error":{"message":"Insufficient balance on your account."}}"#,
        );
        assert!(!openai_prepay.retryable);
        assert!(openai_prepay.message.contains("OpenAI API"));
        assert!(!openai_prepay.message.contains("Google AI Studio"));

        let gemini_real_transient = classify_provider_http_error(
            "gemini",
            "gemini-3.8-flash",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            None,
            r#"{"error":{"message":"You exceeded your current quota, please check your plan and billing details. Please retry in 2s.","details":[{"retryDelay":"39s"}]}}"#,
        );
        assert!(gemini_real_transient.retryable);
        assert_eq!(gemini_real_transient.retry_after_ms, Some(5_000));

        let gemini_transient = classify_provider_http_error(
            "gemini",
            "gemini-3.8-flash",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            Some("2"),
            r#"{"error":{"message":"You exceeded your current quota, please check your plan and billing details."}}"#,
        );
        assert!(gemini_transient.retryable);
        assert_eq!(gemini_transient.retry_after_ms, Some(2_000));

        let gemini_clamped = classify_provider_http_error(
            "gemini",
            "gemini-3.8-flash",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            Some("60"),
            "Too many requests",
        );
        assert!(gemini_clamped.retryable);
        assert_eq!(gemini_clamped.retry_after_ms, Some(5_000));

        let openai_quota = classify_provider_http_error(
            "openai",
            "gpt-6-luna",
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            None,
            r#"{"error":{"code":"insufficient_quota","message":"You exceeded your current quota, please check your plan and billing details."}}"#,
        );
        assert!(!openai_quota.retryable);

        let not_found = classify_provider_http_error(
            "gemini",
            "gemini-does-not-exist",
            reqwest::StatusCode::NOT_FOUND,
            None,
            "Model not found",
        );
        assert!(!not_found.retryable);
        assert!(not_found.message.contains("HTTP 404"));
        assert!(not_found.message.contains("preset"));
    }

    #[test]
    fn passes_shared_cross_language_validator_corpus() {
        let raw = include_str!("../../src/data/aiFactValidatorCases.json");
        let cases: Vec<Value> = serde_json::from_str(raw).expect("valid validator corpus JSON");
        for tc in cases {
            let id = tc["id"].as_str().unwrap_or("unknown");
            let ctx = tc["context"].to_string();
            let response = tc["response"].as_str().expect("response string");
            let expected_valid = tc["valid"].as_bool().expect("valid bool");
            let actual = validate_grounded_ai_response(&ctx, response);
            assert_eq!(actual.is_ok(), expected_valid, "case {id}: {actual:?}");
            if !expected_valid {
                if let Some(expected_tokens) = tc.get("expectedTokens").and_then(|v| v.as_array()) {
                    let expected_vec: Vec<String> = expected_tokens
                        .iter()
                        .map(|v| v.as_str().expect("token string").to_string())
                        .collect();
                    assert_eq!(actual.unwrap_err(), expected_vec, "case {id} tokens");
                }
            }
        }
    }

    #[test]
    fn selects_role_and_mode_specific_debrief_system_prompts() {
        let jg_post = build_debrief_system_prompt(r#"{"role":"jungle","kpis":{"csPerMin":6.4}}"#);
        assert!(jg_post.contains("jungle coach reviewing a completed match"));

        let adc_post = build_debrief_system_prompt(r#"{"role":"bottom","kpis":{"csPerMin":7.5}}"#);
        assert!(adc_post.contains("ADC (bot lane) coach reviewing a completed match"));
        assert!(adc_post.contains("NEVER mention jungle concepts"));

        let jg_wincon =
            build_debrief_system_prompt(r#"{"role":"jungle","primaryWinCondition":"Scale"}"#);
        assert!(jg_wincon.contains("jungle coach briefing"));

        let adc_wincon =
            build_debrief_system_prompt(r#"{"role":"adc","primaryWinCondition":"Lv2 all-in"}"#);
        assert!(adc_wincon.contains("ADC (bot lane) coach briefing"));
        assert!(adc_wincon.contains("NEVER mention jungle concepts"));
    }

    #[tokio::test]
    async fn self_correction_retry_recovers_valid_reply_and_fails_closed_when_still_ungrounded() {
        let ctx = r#"{"role":"jungle","kpis":{"csPerMin":6.4}}"#;

        // 1. Valid on first attempt -> single call only
        let mut calls_ok = 0usize;
        let ok_res = generate_ai_debrief_with_runner(ctx, |_, _| {
            calls_ok += 1;
            async { Ok("- Maintain your 6.4 CS/min mid-game.".to_string()) }
        })
        .await
        .expect("grounded first reply should succeed");
        assert_eq!(calls_ok, 1);
        assert!(ok_res.contains("6.4 CS/min"));

        // 2. Ungrounded first attempt (12 kills) -> exactly 1 repair call -> succeeds
        let mut calls_repair = 0usize;
        let mut saw_repair_context = false;
        let repaired = generate_ai_debrief_with_runner(ctx, |_, user_prompt| {
            calls_repair += 1;
            let current = calls_repair;
            if current == 2 && user_prompt.contains("12 kills") {
                saw_repair_context = true;
            }
            async move {
                if current == 1 {
                    Ok("- Secured 12 kills with 6.4 CS/min.".to_string())
                } else {
                    Ok("- Keep hitting 6.4 CS/min into objectives.".to_string())
                }
            }
        })
        .await
        .expect("repaired reply should succeed");
        assert_eq!(calls_repair, 2);
        assert!(saw_repair_context);
        assert!(repaired.contains("6.4 CS/min"));

        // 3. Second attempt still cites draft number -> must fail closed (draft never grounds itself)
        let mut calls_fail = 0usize;
        let err = generate_ai_debrief_with_runner(ctx, |_, _| {
            calls_fail += 1;
            async { Ok("- Secured 12 kills with 6.4 CS/min.".to_string()) }
        })
        .await
        .expect_err("double ungrounded reply must fail closed");
        assert_eq!(calls_fail, 2);
        let msg = err.to_string();
        assert!(msg.contains("after self-correction"));
        assert!(msg.contains("12 kills"));
    }

    #[tokio::test]
    async fn post_game_json_debrief_validates_and_repairs_as_json() {
        let ctx = r#"{"role":"jungle","kpis":{"csPerMin":6.4,"deaths":2},"events":[{"timestampSec":270}]}"#;

        let valid_json = r#"{"summary":"Steady 6.4 CS/min with 2 deaths overall.","moments":[{"timestampSec":0,"title":"Full game farming pace","kpi":"Pathing","fix":"Maintain 6.4 CS/min into mid-game."},{"timestampSec":270,"title":"River skirmish check","kpi":"Objectives","fix":"Secure lane prio before 270s river fight."}]}"#;
        assert!(validate_grounded_ai_response(ctx, valid_json).is_ok());

        let repaired = generate_ai_debrief_with_runner(ctx, |_, user_prompt| {
            let prompt = user_prompt.clone();
            async move {
                if prompt.contains("previous draft was rejected") {
                    assert!(prompt.contains("exact required JSON object schema"));
                    Ok(valid_json.to_string())
                } else {
                    Ok(r#"{"summary":"Achieved 99 CS/min.","moments":[]}"#.to_string())
                }
            }
        })
        .await
        .expect("repaired JSON reply should succeed");
        assert!(repaired.contains("\"moments\""));
    }

    #[test]
    fn sanitize_ai_context_json_strips_pii_keys_and_validate_model_name_rejects_traversal() {
        let raw = r#"{"role":"jungle","puuid":"secret-puuid","game_name":"Foo","tagLine":"NA1","riotIdGameName":"PlayerOne","riotIdTagline":"EUW","accessToken":"tok-1","bearerToken":"tok-2","apiKeys":["k1"],"events":[{"KillerName":"BadGuy","VictimName":"AllyGuy","Assisters":["Helper"]}],"note":"Playing with Faker#KR1 today","nested":[{"summonerName":"Bar","championName":"Vi"}],"kpis":{"csPerMin":6.4}}"#;
        let sanitized = sanitize_ai_context_json(raw).expect("sanitize should succeed");
        assert!(!sanitized.contains("secret-puuid"));
        assert!(!sanitized.contains("Foo"));
        assert!(!sanitized.contains("NA1"));
        assert!(!sanitized.contains("Bar"));
        assert!(!sanitized.contains("PlayerOne"));
        assert!(!sanitized.contains("BadGuy"));
        assert!(!sanitized.contains("AllyGuy"));
        assert!(!sanitized.contains("Helper"));
        assert!(!sanitized.contains("tok-1"));
        assert!(!sanitized.contains("tok-2"));
        assert!(!sanitized.contains("Faker#KR1"));
        assert!(sanitized.contains("[REDACTED_RIOT_ID]"));
        assert!(sanitized.contains("\"championName\":\"Vi\""));
        assert!(sanitized.contains("6.4"));

        assert!(validate_model_name("../etc/passwd", "gpt-5.4-nano").is_err());
        assert!(validate_model_name(".hidden", "gpt-5.4-nano").is_err());
        assert!(validate_model_name(&"a".repeat(129), "gpt-5.4-nano").is_err());
        assert_eq!(
            validate_model_name("gpt-5.4-nano", "gpt-5.4-nano").unwrap(),
            "gpt-5.4-nano"
        );
    }

    #[test]
    fn parses_anthropic_response_and_extracts_live_model_catalogs() {
        let anthropic_msg = json!({
            "content": [
                { "type": "text", "text": "  First coaching note. " },
                { "type": "tool_use", "id": "ignore" },
                { "type": "text", "text": "Second coaching note." }
            ]
        });
        assert_eq!(
            parse_anthropic_message_text(&anthropic_msg).as_deref(),
            Some("First coaching note.\nSecond coaching note.")
        );

        let gemini_models = json!({
            "models": [
                { "name": "models/gemini-3.8-flash", "supportedGenerationMethods": ["generateContent"] },
                { "name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"] }
            ]
        });
        assert_eq!(
            extract_model_ids_for_provider("gemini", &gemini_models),
            vec!["gemini-3.8-flash".to_string()]
        );

        let openai_models = json!({
            "data": [
                { "id": "gpt-4.1-mini" },
                { "id": "text-embedding-3-small" },
                { "id": "o3-mini" }
            ]
        });
        assert_eq!(
            extract_model_ids_for_provider("openai", &openai_models),
            vec!["gpt-4.1-mini".to_string(), "o3-mini".to_string()]
        );

        let anthropic_models = json!({
            "data": [
                { "id": "claude-sonnet-4-5" },
                { "id": "../bad-model" }
            ]
        });
        assert_eq!(
            extract_model_ids_for_provider("anthropic", &anthropic_models),
            vec!["claude-sonnet-4-5".to_string()]
        );

        let ollama_tags = json!({
            "models": [
                { "name": "llama3.1:8b" },
                { "name": "qwen2.5:7b" }
            ]
        });
        assert_eq!(
            extract_model_ids_for_provider("ollama", &ollama_tags),
            vec!["llama3.1:8b".to_string(), "qwen2.5:7b".to_string()]
        );
    }
}
