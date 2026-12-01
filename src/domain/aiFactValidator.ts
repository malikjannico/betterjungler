function normalizeCommaThousands(text: string): string {
  return text.replace(/\u2212/g, '-').replace(/(?<=\d),(\d{3})(?!\d)/g, '$1');
}

type UnitKind =
  | 'none'
  | 'percent'
  | 'thousand'
  | 'gold'
  | 'minutes'
  | 'seconds'
  | 'cs'
  | 'combat_count'
  | 'ward';

interface GroundedFacts {
  structuredJson: boolean;
  exactTokens: Set<string>;
  allFloats: number[];
  goldFloats: number[];
  percentFloats: number[];
  csFloats: number[];
  combatFloats: number[];
  wardFloats: number[];
  timeSec: Set<number>;
  timeMin: Set<number>;
}

function isGoldKey(keyLower: string): boolean {
  return keyLower.includes('gold') || keyLower.includes('bounty');
}

function isPercentKey(keyLower: string): boolean {
  return (
    keyLower.includes('pct') ||
    keyLower.includes('percent') ||
    keyLower.includes('share') ||
    keyLower.includes('winrate')
  );
}

function isCsKey(keyLower: string): boolean {
  return !isPercentKey(keyLower) && (keyLower.includes('cs') || keyLower.includes('creep'));
}

function isCombatKey(keyLower: string): boolean {
  return (
    !isPercentKey(keyLower) &&
    (keyLower.includes('kill') ||
      keyLower.includes('death') ||
      keyLower.includes('assist') ||
      keyLower.includes('kda'))
  );
}

function isWardKey(keyLower: string): boolean {
  return !isPercentKey(keyLower) && (keyLower.includes('ward') || keyLower.includes('vision'));
}

function isTimeSecKey(keyLower: string): boolean {
  return keyLower.includes('sec') || keyLower.includes('duration') || keyLower.includes('spawn');
}

function extractKeyMinutes(keyLower: string, facts: GroundedFacts) {
  for (const m of keyLower.matchAll(/(?:at|pre)(\d{1,2})(?!\d)/g)) {
    const mins = Number(m[1]);
    if (Number.isInteger(mins)) facts.timeMin.add(mins);
  }
}

function parseHmsSeconds(token: string): number | null {
  const parts = token.split(':');
  if (parts.some((p) => !/^\d+$/.test(p))) return null;
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (!Number.isInteger(m) || !Number.isInteger(s) || m < 0 || s < 0 || s > 59) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (
      !Number.isInteger(h) ||
      !Number.isInteger(m) ||
      !Number.isInteger(s) ||
      h < 0 ||
      m < 0 ||
      m > 59 ||
      s < 0 ||
      s > 59
    ) {
      return null;
    }
    return h * 3600 + m * 60 + s;
  }
  return null;
}

function classifyUnitWord(lower: string, allowSingleLetter: boolean): UnitKind {
  if (allowSingleLetter) {
    if (lower === 'k') return 'thousand';
    if (lower === 'g') return 'gold';
    if (lower === 'm') return 'minutes';
    if (lower === 's') return 'seconds';
  }
  if (lower === 'gold') return 'gold';
  if (lower === 'min' || lower === 'mins' || lower === 'minute' || lower === 'minutes') {
    return 'minutes';
  }
  if (lower === 'sec' || lower === 'secs' || lower === 'second' || lower === 'seconds') {
    return 'seconds';
  }
  if (lower === 'cs') return 'cs';
  if (
    lower === 'kill' ||
    lower === 'kills' ||
    lower === 'death' ||
    lower === 'deaths' ||
    lower === 'assist' ||
    lower === 'assists'
  ) {
    return 'combat_count';
  }
  if (lower === 'ward' || lower === 'wards') return 'ward';
  return 'none';
}

function classifyUnitAt(text: string, afterNum: number): { kind: UnitKind; label: string } {
  if (afterNum < text.length && text[afterNum] === '%') {
    return { kind: 'percent', label: '%' };
  }
  const rest = text.slice(afterNum);
  const w1Match = /^([a-zA-Z]+)/.exec(rest);
  if (w1Match) {
    const w1 = w1Match[1]!;
    const kind = classifyUnitWord(w1.toLowerCase(), true);
    return { kind, label: kind === 'none' ? '' : w1 };
  }

  const w2Match = /^( +)([a-zA-Z]+)/.exec(rest);
  if (w2Match) {
    const w2 = w2Match[2]!;
    const kind = classifyUnitWord(w2.toLowerCase(), false);
    if (kind !== 'none') {
      return { kind, label: ` ${w2}` };
    }
  }
  return { kind: 'none', label: '' };
}

function collectFromString(text: string, keyLower: string, facts: GroundedFacts) {
  const normalized = normalizeCommaThousands(text);
  const matches = normalized.matchAll(/(?<![\w.:])[+-]?\d[\d.:]*/g);
  for (const m of matches) {
    const token = m[0].replace(/[.:]+$/, '');
    if (!token) continue;
    const afterNum = (m.index ?? 0) + token.length;
    const { kind: unitKind } = classifyUnitAt(normalized, afterNum);

    if (token.includes(':')) {
      const total = parseHmsSeconds(token);
      if (total !== null) {
        facts.exactTokens.add(token);
        facts.exactTokens.add(String(total));
        facts.allFloats.push(total);
        facts.timeSec.add(total);
        facts.timeMin.add(Math.floor(total / 60));
        facts.timeMin.add(Math.round(total / 60));
      }
      continue;
    }

    const unsigned = token.replace(/^\+/, '');
    facts.exactTokens.add(unsigned);
    const val = Number(unsigned);
    if (Number.isFinite(val)) {
      facts.allFloats.push(val);
      facts.exactTokens.add(val.toFixed(1));
      facts.exactTokens.add(val.toFixed(2));
      if (isGoldKey(keyLower) || unitKind === 'gold') {
        facts.goldFloats.push(val);
      } else if (unitKind === 'thousand') {
        facts.goldFloats.push(val * 1000);
      }
      if (isPercentKey(keyLower) || unitKind === 'percent') {
        facts.percentFloats.push(val);
      }
      if (isCsKey(keyLower) || unitKind === 'cs') {
        facts.csFloats.push(val);
      }
      if (isCombatKey(keyLower) || unitKind === 'combat_count') {
        facts.combatFloats.push(val);
      }
      if (isWardKey(keyLower) || unitKind === 'ward') {
        facts.wardFloats.push(val);
      }
      if (unitKind === 'minutes') {
        facts.timeMin.add(Math.round(val));
      }
      if (unitKind === 'seconds') {
        const sec = Math.round(val);
        facts.timeSec.add(sec);
        facts.timeMin.add(Math.floor(sec / 60));
      }
    }
  }
}

function collectFromJson(val: unknown, keyLower: string, facts: GroundedFacts) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    facts.exactTokens.add(String(val));
    facts.allFloats.push(val);
    if (isGoldKey(keyLower)) facts.goldFloats.push(val);
    if (isPercentKey(keyLower)) facts.percentFloats.push(val);
    if (isCsKey(keyLower)) facts.csFloats.push(val);
    if (isCombatKey(keyLower)) facts.combatFloats.push(val);
    if (isWardKey(keyLower)) facts.wardFloats.push(val);
    if (Number.isInteger(val)) {
      if (isTimeSecKey(keyLower)) {
        facts.timeSec.add(val);
        facts.timeMin.add(Math.floor(val / 60));
        facts.timeMin.add(Math.round(val / 60));
      }
      if (val >= 60) {
        const mins = Math.floor(val / 60);
        const secs = val % 60;
        facts.exactTokens.add(`${mins}:${String(secs).padStart(2, '0')}`);
      }
    } else {
      facts.exactTokens.add(val.toFixed(1));
      facts.exactTokens.add(val.toFixed(2));
    }
    return;
  }
  if (typeof val === 'string') {
    collectFromString(val, keyLower, facts);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectFromJson(item, keyLower, facts);
    return;
  }
  if (val && typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      const childLower = k.toLowerCase();
      extractKeyMinutes(childLower, facts);
      collectFromString(k, childLower, facts);
      const combinedHint =
        isGoldKey(childLower) ||
        isPercentKey(childLower) ||
        isCsKey(childLower) ||
        isCombatKey(childLower) ||
        isWardKey(childLower) ||
        isTimeSecKey(childLower) ||
        !keyLower
          ? childLower
          : `${keyLower} ${childLower}`;
      collectFromJson(v, combinedHint, facts);
    }
  }
}

function sameSignOrZero(a: number, b: number): boolean {
  return a === 0 || b === 0 || (a > 0) === (b > 0);
}

function matchesValue(g: number, num: number, explicitSign: boolean, tol: number): boolean {
  if (Math.abs(g - num) <= tol && sameSignOrZero(g, num)) return true;
  return !explicitSign && g < 0 && Math.abs(Math.abs(g) - num) <= tol;
}

function isAsciiWs(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

function isWrapperChar(ch: string): boolean {
  return ch === '*' || ch === '_' || ch === '`';
}

function isAsciiAlpha(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlnum(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function stripListPrefix(line: string): string {
  let s = line.replace(/^[ \t]+/, '');
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const headingMatch = /^#{1,6}[ \t]+/.exec(s);
    if (headingMatch) {
      s = s.slice(headingMatch[0].length);
      changed = true;
    }
    if (s.startsWith('>')) {
      s = s.slice(1).replace(/^[ \t]+/, '');
      changed = true;
    }
    if (
      (s.startsWith('-') || s.startsWith('*') || s.startsWith('+')) &&
      s.length >= 2 &&
      isAsciiWs(s[1]!)
    ) {
      s = s.slice(2).replace(/^[ \t]+/, '');
      changed = true;
    }
    if (!changed) break;
  }
  // Require ASCII space/tab or EOL after numbered list punctuation (1..=10, '.' or ')') so metrics like 9.2 CS/min, 14:, 42. stay protected.
  const numMatch = /^[*_`]*(\d{1,2})[.)][*_`]*(?=[ \t]|$)[ \t]*/.exec(s);
  if (numMatch) {
    const markerNum = Number(numMatch[1]);
    if (Number.isInteger(markerNum) && markerNum >= 1 && markerNum <= 10) {
      s = s.slice(numMatch[0].length);
    }
  }
  return s;
}

const COUNTING_NOUNS_UP_TO_10 = new Set([
  'bullet',
  'bullets',
  'tip',
  'tips',
  'step',
  'steps',
  'takeaway',
  'takeaways',
  'priority',
  'priorities',
  'habit',
  'habits',
]);

const COUNTING_NOUNS_UP_TO_5 = new Set([
  'area',
  'areas',
]);

function isExemptPlainInteger(
  line: string,
  numStart: number,
  afterNum: number,
  n: number
): boolean {
  if (!Number.isInteger(n) || n < 1) return false;
  if (n <= 3) return true;

  // 1. Previous ASCII word (skipping ASCII whitespace and markdown wrapper characters)
  let p = numStart;
  while (p > 0 && (isAsciiWs(line[p - 1]!) || isWrapperChar(line[p - 1]!))) {
    p--;
  }
  const wordEnd = p;
  while (p > 0 && isAsciiAlpha(line[p - 1]!)) {
    p--;
  }
  if (p < wordEnd && (p === 0 || !isAsciiAlnum(line[p - 1]!))) {
    const prevWord = line.slice(p, wordEnd).toLowerCase();
    if ((prevWord === 'level' || prevWord === 'lvl') && n <= 18) return true;
    if (prevWord === 'tier' && n <= 3) return true;
    if (prevWord === 'season' && n >= 2000 && n <= 2099) return true;
    if (
      (prevWord === 'step' ||
        prevWord === 'point' ||
        prevWord === 'phase' ||
        prevWord === 'priority' ||
        prevWord === 'tip' ||
        prevWord === 'rule') &&
      n <= 10
    ) {
      return true;
    }
  }

  // 2. Immediate suffix: NvM (1-5 v 1-5) or ordinals (4th..10th)
  if (
    n <= 5 &&
    afterNum + 1 < line.length &&
    (line[afterNum] === 'v' || line[afterNum] === 'V') &&
    line[afterNum + 1]! >= '1' &&
    line[afterNum + 1]! <= '5' &&
    (afterNum + 2 === line.length || !isAsciiAlnum(line[afterNum + 2]!))
  ) {
    return true;
  }

  if (n <= 10 && afterNum + 2 <= line.length) {
    const suffix = line.slice(afterNum, afterNum + 2).toLowerCase();
    if (
      (suffix === 'st' || suffix === 'nd' || suffix === 'rd' || suffix === 'th') &&
      (afterNum + 2 === line.length || !isAsciiAlnum(line[afterNum + 2]!))
    ) {
      return true;
    }
  }

  // 3. Next 1-2 ASCII words for unambiguous prose list counting
  if (n <= 10) {
    let cur = afterNum;
    for (let wIdx = 0; wIdx < 2; wIdx++) {
      while (cur < line.length && (isAsciiWs(line[cur]!) || isWrapperChar(line[cur]!))) {
        cur++;
      }
      if (cur >= line.length) break;
      const wStart = cur;
      while (cur < line.length && isAsciiAlpha(line[cur]!)) {
        cur++;
      }
      if (cur === wStart) break;
      if (cur < line.length && isAsciiAlnum(line[cur]!)) break;
      const word = line.slice(wStart, cur).toLowerCase();
      if (COUNTING_NOUNS_UP_TO_10.has(word)) return true;
      if (n <= 5 && COUNTING_NOUNS_UP_TO_5.has(word)) return true;
    }
  }

  return false;
}

const ADC_FORBIDDEN_PHRASES = [
  'smite damage',
  'primal smite',
  'unleashed smite',
  'companion treats',
  'companion treat',
  'camp cycling',
  'opening clear',
  'jungle clear',
] as const;

const JUNGLE_FORBIDDEN_PHRASES = [
  'support synergy',
  'level-2 wave crash',
  'level 2 wave crash',
  "doran's blade reset",
  'doran\u2019s blade reset',
] as const;

const REMOVED_SEASON_16_PHRASES = ['atakhan', 'feats of strength'] as const;

function findRolePhraseMatches(
  text: string,
  phrases: readonly string[]
): string[] {
  const lower = text.toLowerCase();
  const hits: Array<{ index: number; text: string }> = [];
  let cursor = 0;
  while (cursor < lower.length) {
    let bestIdx = -1;
    let bestLen = 0;
    for (const phrase of phrases) {
      let pCursor = cursor;
      while (pCursor < lower.length) {
        const idx = lower.indexOf(phrase, pCursor);
        if (idx === -1) break;
        const beforeOk = idx === 0 || !isAsciiAlnum(lower[idx - 1]!);
        const end = idx + phrase.length;
        const afterOk = end === lower.length || !isAsciiAlnum(lower[end]!);
        if (beforeOk && afterOk) {
          if (bestIdx === -1 || idx < bestIdx) {
            bestIdx = idx;
            bestLen = phrase.length;
          }
          break;
        }
        pCursor = idx + 1;
      }
    }
    if (bestIdx === -1) break;
    hits.push({ index: bestIdx, text: text.slice(bestIdx, bestIdx + bestLen) });
    cursor = bestIdx + bestLen;
  }
  return hits.map((h) => h.text);
}

/**
 * Verifies every numeric metric, gold delta, percentage, or timestamp cited by an AI coaching
 * response is grounded in the supplied telemetry JSON context (or safe non-metric LoL prose).
 */
export function validateGroundedAiResponse(
  contextJson: string,
  responseText: string
): { valid: boolean; ungroundedTokens: string[] } {
  const facts: GroundedFacts = {
    structuredJson: false,
    exactTokens: new Set<string>(),
    allFloats: [],
    goldFloats: [],
    percentFloats: [],
    csFloats: [],
    combatFloats: [],
    wardFloats: [],
    timeSec: new Set<number>(),
    timeMin: new Set<number>(),
  };

  let parsedContextRole: string | null = null;
  try {
    const parsed: unknown = JSON.parse(contextJson);
    facts.structuredJson = true;
    collectFromJson(parsed, '', facts);
    if (parsed && typeof parsed === 'object' && 'role' in parsed) {
      const r = (parsed as { role?: unknown }).role;
      if (typeof r === 'string') parsedContextRole = r.trim().toLowerCase();
    }
  } catch {
    collectFromString(contextJson, '', facts);
  }

  const ungrounded: string[] = [];
  const seenUngrounded = new Set<string>();
  const pushUngrounded = (tok: string) => {
    if (!seenUngrounded.has(tok)) {
      seenUngrounded.add(tok);
      ungrounded.push(tok);
    }
  };

  if (parsedContextRole === 'bottom' || parsedContextRole === 'bot' || parsedContextRole === 'adc') {
    for (const m of findRolePhraseMatches(responseText, ADC_FORBIDDEN_PHRASES)) {
      pushUngrounded(`wrong-role:${m}`);
    }
  } else if (parsedContextRole === 'jungle') {
    for (const m of findRolePhraseMatches(responseText, JUNGLE_FORBIDDEN_PHRASES)) {
      pushUngrounded(`wrong-role:${m}`);
    }
  }
  const lowerCtx = contextJson.toLowerCase();
  for (const m of findRolePhraseMatches(responseText, REMOVED_SEASON_16_PHRASES)) {
    if (!lowerCtx.includes(m.toLowerCase())) {
      pushUngrounded(`obsolete-patch:${m}`);
    }
  }
  for (const line of responseText.split(/\r?\n/)) {
    const body = normalizeCommaThousands(stripListPrefix(line));
    const regex = /(?<![\w.:])[+-]?\d[\d.:]*/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(body)) !== null) {
      const token = match[0].replace(/[.:]+$/, '');
      if (!token) continue;
      const afterNum = match.index + token.length;
      const { kind: unitKind, label: unitLabel } = classifyUnitAt(body, afterNum);

      if (
        !token.includes(':') &&
        !token.includes('.') &&
        !token.startsWith('+') &&
        !token.startsWith('-') &&
        unitKind === 'none'
      ) {
        const n = Number(token);
        if (isExemptPlainInteger(body, match.index, afterNum, n)) {
          continue;
        }
      }

      const explicitSign = token.startsWith('+') || token.startsWith('-');
      const lookup = token.replace(/^\+/, '');
      let ok = false;

      if (lookup.includes(':')) {
        const sec = parseHmsSeconds(lookup);
        if (sec !== null) {
          ok =
            facts.exactTokens.has(lookup) ||
            facts.timeSec.has(sec) ||
            facts.timeSec.has(sec - 1) ||
            facts.timeSec.has(sec + 1) ||
            (!facts.structuredJson &&
              (facts.exactTokens.has(String(sec)) ||
                facts.exactTokens.has(String(sec - 1)) ||
                facts.exactTokens.has(String(sec + 1))));
        }
      } else {
        const num = Number(lookup);
        if (Number.isFinite(num)) {
          if (unitKind === 'thousand') {
            const pool = facts.structuredJson ? facts.goldFloats : facts.allFloats;
            const scaled = num * 1000;
            if (token.includes('.')) {
              ok = pool.some((g) => matchesValue(g, scaled, explicitSign, 55));
            } else {
              ok = pool.some(
                (g) =>
                  Math.abs(g) >= 500 &&
                  Math.round(Math.abs(g) / 1000) === Math.abs(num) &&
                  (explicitSign ? sameSignOrZero(g, scaled) : g <= 0 || sameSignOrZero(g, scaled))
              );
            }
          } else if (unitKind === 'gold') {
            const pool = facts.structuredJson ? facts.goldFloats : facts.allFloats;
            ok = pool.some((g) => matchesValue(g, num, explicitSign, 0.05));
          } else if (unitKind === 'percent') {
            const pool = facts.structuredJson ? facts.percentFloats : facts.allFloats;
            if (token.includes('.')) {
              ok = pool.some((g) => matchesValue(g, num, explicitSign, 0.05));
            } else {
              ok = pool.some(
                (g) =>
                  (Math.round(g) === num ||
                    (!explicitSign && g < 0 && Math.round(Math.abs(g)) === num)) &&
                  (explicitSign ? sameSignOrZero(g, num) : sameSignOrZero(g, num) || g < 0)
              );
            }
          } else if (unitKind === 'cs') {
            const pool = facts.structuredJson ? facts.csFloats : facts.allFloats;
            ok = pool.some((g) => matchesValue(g, num, explicitSign, 0.05));
          } else if (unitKind === 'combat_count') {
            const pool = facts.structuredJson ? facts.combatFloats : facts.allFloats;
            ok = pool.some((g) => matchesValue(g, num, explicitSign, 0.05));
          } else if (unitKind === 'ward') {
            const pool = facts.structuredJson ? facts.wardFloats : facts.allFloats;
            ok = pool.some((g) => matchesValue(g, num, explicitSign, 0.05));
          } else if (unitKind === 'minutes') {
            if (!explicitSign && Math.abs(num - Math.round(num)) <= 0.05 && facts.timeMin.has(Math.round(num))) {
              ok = true;
            } else if (!facts.structuredJson) {
              ok = facts.allFloats.some((g) => matchesValue(g, num, explicitSign, 0.05));
            }
          } else if (unitKind === 'seconds') {
            const sec = Math.round(num);
            if (
              !explicitSign &&
              Math.abs(num - sec) <= 0.05 &&
              (facts.timeSec.has(sec) || facts.timeSec.has(sec - 1) || facts.timeSec.has(sec + 1))
            ) {
              ok = true;
            } else if (!facts.structuredJson) {
              ok = facts.allFloats.some((g) => matchesValue(g, num, explicitSign, 0.05));
            }
          } else if (!explicitSign && !token.includes('.') && facts.exactTokens.has(lookup)) {
            ok = true;
          } else {
            ok = facts.allFloats.some((g) => matchesValue(g, num, explicitSign, 0.05));
          }
        }
      }

      if (!ok) {
        pushUngrounded(`${token}${unitLabel}`);
      }
    }
  }

  return {
    valid: ungrounded.length === 0,
    ungroundedTokens: ungrounded,
  };
}
