import type { ClimbGoal, ObjectiveSetupScoreResult, JungleTempoIndexResult, AdcRecallAuditResult } from '../types/coaching';
import type { CoachedRole } from './roles/types';
import type { MatchV5Detail } from '../types/riot';

type Grade = 'S' | 'A' | 'B' | 'C';

function gradeFromScore(score: number): Grade {
  if (score >= 85) return 'S';
  if (score >= 70) return 'A';
  if (score >= 52) return 'B';
  return 'C';
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Evaluates a Jungle match's clearing tempo, 10m/15m camp pace, and early gold leverage
 * while degrading gracefully when optional timeline fields (`jungleMinionsKilled`, `allyPositions`)
 * are absent on older cached matches.
 */
export function computeJungleTempoIndex(match: MatchV5Detail): JungleTempoIndexResult {
  const durationMins = Math.max(1, match.durationSeconds / 60);
  const csPerMin = Math.round((match.cs / durationMins) * 10) / 10;

  const frame10 =
    match.frames.find((f) => f.minute === 10) ??
    match.frames.filter((f) => f.minute <= 10).slice(-1)[0];
  const frame15 =
    match.frames.find((f) => f.minute === 15) ??
    match.frames.filter((f) => f.minute <= 15).slice(-1)[0] ??
    match.frames[match.frames.length - 1];

  const jungleCsAt10 = frame10
    ? (frame10.jungleMinionsKilled ?? Math.round(frame10.cs * 0.72))
    : Math.round(Math.min(72, csPerMin * 10 * 0.72));

  const goldDiff15 = frame15
    ? Math.round(frame15.totalGold - frame15.enemyJunglerGold)
    : 0;

  // Ally proximity check (when timeline frames carry allyPositions): counts frames <=14m where an ally was nearby (<2200 units)
  const earlyCoordinatedFrames = match.frames.filter((f) => {
    if (f.minute > 14 || !f.allyPositions || f.allyPositions.length === 0) return false;
    return f.allyPositions.some((ally) => {
      const dx = ally.x - f.position.x;
      const dy = ally.y - f.position.y;
      return Math.hypot(dx, dy) <= 2200;
    });
  }).length;

  const frame4 = match.frames.find((f) => f.minute === 4);
  const earlyClearLabel = frame4
    ? frame4.cs >= 24
      ? `Crisp 1st clear (${frame4.cs} CS @4m)`
      : frame4.cs >= 20
        ? `Steady 1st clear (${frame4.cs} CS @4m)`
        : `Delayed 1st clear (${frame4.cs} CS @4m)`
    : undefined;

  const myDeaths = match.events.filter(
    (e) => e.type === 'CHAMPION_KILL' && e.victimId === match.playerParticipantId
  );
  let greedyDeaths = 0;
  for (const frame of match.frames) {
    if (frame.minute > 25 || typeof frame.currentGold !== 'number' || frame.currentGold < 1300) {
      continue;
    }
    const frameSec = frame.minute * 60;
    if (myDeaths.some((d) => d.timestampSec >= frameSec && d.timestampSec <= frameSec + 90)) {
      greedyDeaths += 1;
    }
  }

  const myTeamId = match.mapSide === 'red' ? 200 : 100;
  const enemyObjs = match.events.filter(
    (e) =>
      e.type === 'ELITE_MONSTER_KILL' &&
      typeof e.killerTeamId === 'number' &&
      e.killerTeamId !== myTeamId
  );
  const myPlays = match.events.filter(
    (e) =>
      (e.type === 'ELITE_MONSTER_KILL' && e.killerTeamId === myTeamId) ||
      (e.type === 'CHAMPION_KILL' &&
        (e.killerId === match.playerParticipantId ||
          e.assistingParticipantIds?.includes(match.playerParticipantId)))
  );
  let crossMapTrades = 0;
  for (const obj of enemyObjs) {
    if (myPlays.some((p) => Math.abs(p.timestampSec - obj.timestampSec) <= 45)) {
      crossMapTrades += 1;
    }
  }

  let score = 50;
  // CS pace benchmark (~6.2/min target baseline)
  score += Math.max(-18, Math.min(24, (csPerMin - 5.4) * 11));
  // 10m camp benchmark (~48 jungle CS)
  score += Math.max(-14, Math.min(16, (jungleCsAt10 - 40) * 0.8));
  // 15m gold diff contribution
  score += Math.max(-16, Math.min(16, goldDiff15 / 110));
  // Early skirmish/cover bonus when position telemetry is present
  score += Math.min(8, earlyCoordinatedFrames * 2);
  score -= Math.min(10, greedyDeaths * 4);
  score += Math.min(6, crossMapTrades * 3);

  const clamped = clampScore(score);
  const grade = gradeFromScore(clamped);
  const goldTag = goldDiff15 >= 0 ? `+${goldDiff15}g` : `${goldDiff15}g`;
  const headline =
    grade === 'S' || grade === 'A'
      ? `Crisp camp sequencing (${csPerMin.toFixed(1)} CS/m, ${goldTag} @15)`
      : `Midgame tempo leaked (${csPerMin.toFixed(1)} CS/m, ${goldTag} @15)`;
  const diagParts = [
    `10m jungle pace ~${jungleCsAt10} camps`,
    earlyClearLabel,
    greedyDeaths > 0 ? `${greedyDeaths} greedy reset death(s) (>1300g)` : null,
    crossMapTrades > 0 ? `${crossMapTrades} cross-map trade(s)` : null,
    `${earlyCoordinatedFrames} early cover windows`,
    `${csPerMin.toFixed(1)} CS/min overall`,
  ].filter(Boolean);
  const detail = `${diagParts.join(' · ')}.`;

  return {
    score: clamped,
    grade,
    csPerMin,
    jungleCsAt10,
    goldDiff15,
    greedyDeaths,
    crossMapTrades,
    earlyClearLabel,
    headline,
    detail,
  };
}

function dedupeObjectiveEvents(events: MatchV5Detail['events']): MatchV5Detail['events'] {
  const deduped: MatchV5Detail['events'] = [];
  let lastGrubTs = -Infinity;
  const sorted = [...events].sort((a, b) => a.timestampSec - b.timestampSec);
  for (const e of sorted) {
    if ((e.monsterType ?? '').toUpperCase() === 'HORDE') {
      if (e.timestampSec - lastGrubTs <= 30) continue;
      lastGrubTs = e.timestampSec;
    }
    deduped.push(e);
  }
  return deduped;
}

/**
 * Scores objective setup discipline from pre-objective death avoidance, river ward setup,
 * and neutral objective share across Dragon, Voidgrubs, Herald, and Baron windows.
 */
export function computeObjectiveSetupScore(match: MatchV5Detail): ObjectiveSetupScoreResult {
  const objectives = dedupeObjectiveEvents(
    match.events.filter((e) => e.type === 'ELITE_MONSTER_KILL')
  );
  const myKills = match.events.filter(
    (e) => e.type === 'CHAMPION_KILL' && e.victimId === match.playerParticipantId
  );
  const myWards = match.events.filter(
    (e) => e.type === 'WARD_PLACED' && e.creatorId === match.playerParticipantId
  );

  let preObjDeaths = 0;
  let setupWards = 0;

  for (const obj of objectives) {
    const windowStart = obj.timestampSec - 60;
    if (
      myKills.some(
        (d) => d.timestampSec >= windowStart && d.timestampSec <= obj.timestampSec
      )
    ) {
      preObjDeaths += 1;
    }
    if (
      myWards.some(
        (w) => w.timestampSec >= obj.timestampSec - 75 && w.timestampSec <= obj.timestampSec
      )
    ) {
      setupWards += 1;
    }
  }

  const totalObj = match.teamObjectives + match.enemyObjectives;
  const objectiveSharePct =
    totalObj > 0 ? Math.round((match.teamObjectives / totalObj) * 100) : 50;

  let score = 62;
  score += Math.min(18, setupWards * 6);
  score += Math.round((objectiveSharePct - 50) * 0.45);
  score += Math.min(8, match.controlWardsBought * 2);
  score -= preObjDeaths * 18;

  const clamped = clampScore(score);
  const grade = gradeFromScore(clamped);
  const detail = `${objectiveSharePct}% neutral share · ${setupWards} pre-spawn setup wards · ${preObjDeaths} death${preObjDeaths === 1 ? '' : 's'} within 60s before objectives.`;

  return {
    score: clamped,
    grade,
    preObjDeaths,
    setupWards,
    objectiveSharePct,
    detail,
  };
}

/**
 * Audits ADC recall & spend discipline using timeline `currentGold`, purchase cadence,
 * and greedy-death checks (sitting >1500g unspent before dying).
 */
export function computeAdcRecallAudit(match: MatchV5Detail): AdcRecallAuditResult {
  const playerDeaths = match.events.filter(
    (e) => e.type === 'CHAMPION_KILL' && e.victimId === match.playerParticipantId
  );
  const purchases = match.events.filter(
    (e) => e.type === 'ITEM_PURCHASED' && e.creatorId === match.playerParticipantId
  );

  // Exclude late full-build elixir-banking frames (> 25:00) from lane/midgame recall audit
  const auditableFrames = match.frames.filter((f) => f.minute <= 25);
  const unspentSamples = auditableFrames
    .map((f) => f.currentGold)
    .filter((g): g is number => typeof g === 'number' && Number.isFinite(g));

  let highUnspentFrames = 0;
  let greedyRecallCount = 0;

  if (unspentSamples.length > 0) {
    for (const frame of auditableFrames) {
      const gold = frame.currentGold ?? 0;
      if (gold >= 1350) {
        highUnspentFrames += 1;
      }
      if (gold >= 1500) {
        const frameSec = frame.minute * 60;
        const diedBeforeReset = playerDeaths.some(
          (d) => d.timestampSec >= frameSec && d.timestampSec <= frameSec + 90
        );
        if (diedBeforeReset) {
          greedyRecallCount += 1;
        }
      }
    }
  } else if (purchases.length >= 3) {
    const avgGoldPerMin = auditableFrames.length > 0
      ? auditableFrames[auditableFrames.length - 1]!.totalGold / Math.max(1, auditableFrames.length)
      : 380;
    highUnspentFrames = Math.max(
      0,
      Math.round((Math.min(1500, match.durationSeconds) / 60 - purchases.length * 2.5) / 2)
    );
    greedyRecallCount = avgGoldPerMin > 430 && match.deaths >= 5 ? 1 : 0;
  }

  const hasTelemetry = unspentSamples.length > 0 || purchases.length >= 3;
  const avgGoldBeforeBuy =
    unspentSamples.length > 0
      ? Math.round(unspentSamples.reduce((a, b) => a + b, 0) / unspentSamples.length)
      : 0;

  let score = 84;
  score -= greedyRecallCount * 18;
  score -= Math.max(0, highUnspentFrames - 2) * 5;
  score += Math.min(10, Math.floor(purchases.length / 2));

  const clamped = hasTelemetry ? clampScore(score) : 70;
  const grade = gradeFromScore(clamped);
  const detail =
    unspentSamples.length > 0
      ? `${highUnspentFrames} high-unspent frames (>=1350g) · ${greedyRecallCount} greedy stay (>1500g) before death · avg ${avgGoldBeforeBuy}g pocketed.`
      : purchases.length >= 3
        ? `${purchases.length} tracked buys across ${Math.round(match.durationSeconds / 60)}m · avg unspent gold N/A (sync fresh timelines).`
        : 'Recall telemetry N/A (<3 buys or missing frame gold samples) — sync recent matches.';

  return {
    score: clamped,
    grade,
    greedyRecallCount,
    highUnspentFrames,
    avgGoldBeforeBuy,
    detail,
  };
}

/**
 * Generates an anonymized markdown summary suitable for sharing with a coach or community
 * without exposing Riot IDs, PUUIDs, or account identifiers.
 */
export function buildAnonymizedCoachDigest(
  match: MatchV5Detail,
  role: CoachedRole,
  analytics: {
    tempo?: JungleTempoIndexResult;
    setup?: ObjectiveSetupScoreResult;
    recall?: AdcRecallAuditResult;
  },
  focusGoal?: ClimbGoal | null
): string {
  const mins = Math.floor(match.durationSeconds / 60);
  const secs = String(match.durationSeconds % 60).padStart(2, '0');
  const kda = `${match.kills}/${match.deaths}/${match.assists}`;
  const csPerMin = (match.cs / Math.max(1, match.durationSeconds / 60)).toFixed(1);
  const matchupOpponent =
    role === 'bottom'
      ? (match.laneOpponentName ?? 'Unknown Bot')
      : match.enemyJunglerName;

  const lines: string[] = [
    `**BetterJungler Match Digest (${role === 'bottom' ? 'ADC / Bot' : 'Jungle'})**`,
    `- **Matchup**: ${match.championName} vs ${matchupOpponent} (${match.mapSide === 'blue' ? 'Blue' : 'Red'} side, Patch ${match.patch})`,
    `- **Result**: ${match.win ? 'Victory' : 'Defeat'} (${mins}:${secs}) · **KDA**: ${kda} · **CS**: ${match.cs} (${csPerMin}/m) · **Vision**: ${match.visionScore} (${match.controlWardsBought} pinks)`,
  ];

  if (focusGoal) {
    lines.push(`- **Active Focus Goal**: ${focusGoal.title}`);
  }
  if (analytics.tempo) {
    lines.push(
      `- **Jungle Tempo Index**: ${analytics.tempo.score}/100 (${analytics.tempo.grade}) — ${analytics.tempo.headline}`
    );
  }
  if (analytics.setup) {
    lines.push(
      `- **Objective Setup Score**: ${analytics.setup.score}/100 (${analytics.setup.grade}) — ${analytics.setup.detail}`
    );
  }
  if (analytics.recall) {
    lines.push(
      `- **ADC Recall Audit**: ${analytics.recall.score}/100 (${analytics.recall.grade}) — ${analytics.recall.detail}`
    );
  }

  lines.push('_Generated locally from anonymized match telemetry._');
  return lines.join('\n');
}
