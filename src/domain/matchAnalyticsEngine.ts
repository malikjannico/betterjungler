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

  let score = 50;
  // CS pace benchmark (~6.2/min target baseline)
  score += Math.max(-18, Math.min(24, (csPerMin - 5.4) * 11));
  // 10m camp benchmark (~48 jungle CS)
  score += Math.max(-14, Math.min(16, (jungleCsAt10 - 40) * 0.8));
  // 15m gold diff contribution
  score += Math.max(-16, Math.min(16, goldDiff15 / 110));
  // Early skirmish/cover bonus when position telemetry is present
  score += Math.min(8, earlyCoordinatedFrames * 2);

  const clamped = clampScore(score);
  const grade = gradeFromScore(clamped);
  const goldTag = goldDiff15 >= 0 ? `+${goldDiff15}g` : `${goldDiff15}g`;
  const headline =
    grade === 'S' || grade === 'A'
      ? `Crisp camp sequencing (${csPerMin.toFixed(1)} CS/m, ${goldTag} @15)`
      : `Midgame tempo leaked (${csPerMin.toFixed(1)} CS/m, ${goldTag} @15)`;
  const detail = `10m jungle pace ~${jungleCsAt10} camps · ${earlyCoordinatedFrames} early cover windows · ${csPerMin.toFixed(1)} CS/min overall.`;

  return {
    score: clamped,
    grade,
    csPerMin,
    jungleCsAt10,
    goldDiff15,
    headline,
    detail,
  };
}

/**
 * Scores objective setup discipline from pre-objective death avoidance, river ward setup,
 * and neutral objective share across Dragon, Voidgrubs, Herald, and Baron windows.
 */
export function computeObjectiveSetupScore(match: MatchV5Detail): ObjectiveSetupScoreResult {
  const objectives = match.events.filter((e) => e.type === 'ELITE_MONSTER_KILL');
  const myKills = match.events.filter(
    (e) => e.type === 'CHAMPION_KILL' && e.victimId === match.playerParticipantId
  );
  const myWards = match.events.filter(
    (e) => e.type === 'WARD_PLACED' && (e.creatorId ?? match.playerParticipantId) === match.playerParticipantId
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
  const purchases = match.events.filter((e) => e.type === 'ITEM_PURCHASED');

  const unspentSamples = match.frames
    .map((f) => f.currentGold)
    .filter((g): g is number => typeof g === 'number' && Number.isFinite(g));

  let highUnspentFrames = 0;
  let greedyRecallCount = 0;

  if (unspentSamples.length > 0) {
    for (const frame of match.frames) {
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
  } else {
    // Fallback when older cached Match-V5 rows lack `currentGold` per frame
    const avgGoldPerMin = match.frames.length > 0
      ? match.frames[match.frames.length - 1]!.totalGold / Math.max(1, match.frames.length)
      : 380;
    highUnspentFrames = Math.max(0, Math.round((match.durationSeconds / 60 - purchases.length * 2.5) / 2));
    greedyRecallCount = avgGoldPerMin > 430 && match.deaths >= 5 ? 1 : 0;
  }

  const avgGoldBeforeBuy =
    unspentSamples.length > 0
      ? Math.round(unspentSamples.reduce((a, b) => a + b, 0) / unspentSamples.length)
      : 780;

  let score = 84;
  score -= greedyRecallCount * 18;
  score -= Math.max(0, highUnspentFrames - 2) * 5;
  score += Math.min(10, Math.floor(purchases.length / 2));

  const clamped = clampScore(score);
  const grade = gradeFromScore(clamped);
  const detail =
    unspentSamples.length > 0
      ? `${highUnspentFrames} high-unspent frames (>=1350g) · ${greedyRecallCount} greedy stay (>1500g) before death · avg ${avgGoldBeforeBuy}g pocketed.`
      : `${purchases.length} tracked buys across ${Math.round(match.durationSeconds / 60)}m · sync fresh Match-V5 timelines for exact per-minute unspent gold.`;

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
