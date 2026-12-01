import { formatChampionName } from './championNames';
import { formatClock } from './liveCoachEngine';
import type {
  CoachedRole,
  FocusCheckinRecord,
  IfThenPlanRecord,
  LessonCardRecord,
  MistakeDetectorId,
  PersonalLearningSnapshot,
  PuzzleAttemptRecord,
  ReadinessCheckinRecord,
} from '../types/coaching';
import type { MatchV5Detail } from '../types/riot';

export interface DecisionPuzzle {
  momentKey: string;
  timestampSec: number;
  title: string;
  scenario: string;
  options: [string, string, string];
  correctIndex: number;
  explanation: string;
  lessonTitle: string;
  ifThenTrigger: string;
  ifThenAction: string;
}

export interface ReadinessEvaluation {
  label: string;
  tone: 'ok' | 'warn' | 'danger';
  recommendation: string;
  sessionCapHint: number;
}

export interface BaselineDriftWarning {
  metric: string;
  deltaLabel: string;
  message: string;
}

export interface WeeklyReviewDigest {
  totalGames: number;
  wins: number;
  winRatePct: number;
  avgCsPerMin: number;
  topMistakeLabel: string;
  puzzleAccuracyPct: number | null;
  practiceDrillTitle: string;
  practiceDrillSummary: string;
}

export const LEITNER_INTERVAL_DAYS = [1, 3, 7, 14, 30] as const;

export function isLessonCardDue(card: LessonCardRecord, nowMs = Date.now()): boolean {
  const dueMs = Date.parse(card.nextReviewAt);
  if (!Number.isFinite(dueMs)) return true;
  return dueMs <= nowMs;
}

export function countDueLessonCards(
  cards: ReadonlyArray<LessonCardRecord>,
  nowMs = Date.now()
): number {
  return cards.filter((c) => isLessonCardDue(c, nowMs)).length;
}

export function computeFocusGoalScaffoldState(
  checkins: ReadonlyArray<FocusCheckinRecord>,
  focusGoalTitle: string | null,
  fadeStreak = 3,
  focusKey?: string,
  role?: string
): { hitStreak: number; faded: boolean } {
  if (!focusGoalTitle?.trim()) return { hitStreak: 0, faded: false };
  const scoped = checkins.filter(
    (c) => (!role || c.role === role) && (!focusKey || c.focusKey === focusKey)
  );
  let hitStreak = 0;
  for (const item of scoped) {
    if (item.followed) {
      hitStreak += 1;
    } else {
      break;
    }
  }
  const threshold = Math.max(0, fadeStreak);
  return {
    hitStreak,
    faded: threshold > 0 && hitStreak >= threshold,
  };
}

export function evaluateReadiness(
  mood: string,
  recentCheckins: ReadonlyArray<ReadinessCheckinRecord>
): ReadinessEvaluation {
  const clean = mood.trim().toLowerCase();
  const consecutiveRisky = recentCheckins
    .slice(0, 2)
    .filter((c) => c.mood === 'tilted' || c.mood === 'tired').length;

  if (clean === 'tilted') {
    return {
      label: 'Tilt Risk Elevated',
      tone: 'danger',
      recommendation:
        'Skip Ranked Solo/Duo right now — review 1 decision puzzle or play Practice Tool clear drills first.',
      sessionCapHint: 0,
    };
  }
  if (clean === 'tired' || clean === 'rushed' || consecutiveRisky >= 2) {
    return {
      label: 'Capped Session Advised',
      tone: 'warn',
      recommendation:
        'Keep Ranked block short (max 1-2 games) and focus on one low-variance habit.',
      sessionCapHint: 2,
    };
  }
  return {
    label: 'Ready for Focused Queue',
    tone: 'ok',
    recommendation:
      'Sharp mental state — commit to your single Focus Goal and track objective timers calmly.',
    sessionCapHint: 3,
  };
}

export function detectBaselineDrift(
  learning: PersonalLearningSnapshot | null
): BaselineDriftWarning[] {
  if (!learning || learning.jungleMatchCount < 4) return [];
  const warnings: BaselineDriftWarning[] = [];
  const cs = learning.baselines.csPerMin;
  if (cs && cs.trendDelta <= -0.35) {
    warnings.push({
      metric: 'CS / min',
      deltaLabel: `${cs.trendDelta.toFixed(1)} CS/min`,
      message: `Recent CS/min drifted ${cs.trendDelta.toFixed(1)} below your longer-term baseline (${cs.ewmValue.toFixed(1)}).`,
    });
  }
  const g15 = learning.baselines.goldDiffAt15;
  if (g15 && g15.trendDelta <= -250) {
    warnings.push({
      metric: 'Gold Diff @ 15',
      deltaLabel: `${Math.round(g15.trendDelta)}g`,
      message: `15-minute gold diff dropped ${Math.abs(Math.round(g15.trendDelta))}g vs recent baseline.`,
    });
  }
  const preObj = learning.baselines.preObjectiveDeaths;
  if (preObj && preObj.trendDelta >= 0.35) {
    warnings.push({
      metric: 'Pre-Obj Deaths',
      deltaLabel: `+${preObj.trendDelta.toFixed(1)}/game`,
      message: 'Pre-objective deaths have crept up in recent games — prioritize 45s vision resets.',
    });
  }
  return warnings;
}

export function suggestIfThenPlanFromMistake(
  mistakeId?: MistakeDetectorId | string,
  role: CoachedRole = 'jungle'
): { triggerText: string; actionText: string } {
  if (mistakeId === 'adc_cs_deficit_10') {
    return {
      triggerText: 'Early cannon wave arrives before first reset',
      actionText: 'Prioritize secure last-hits and thin wave before trading with support',
    };
  }
  if (mistakeId === 'adc_lane_death_pre_14') {
    return {
      triggerText: 'Enemy jungler unseen for 30s with wave past river',
      actionText: 'Step behind caster minions, drop Stealth Ward in river, and concede push briefly',
    };
  }
  if (mistakeId === 'adc_low_damage_share') {
    return {
      triggerText: 'Teamfight starts with dive threats holding gap-closers',
      actionText: 'Hit the closest safe frontline target continuously instead of overextending',
    };
  }
  if (mistakeId === 'adc_pre_obj_death') {
    return {
      triggerText: 'Dragon or Baron spawns in 60 seconds',
      actionText: 'Push mid/bot wave first, recall for items, and walk with your Support — never face-check',
    };
  }
  if (mistakeId === 'adc_isolated_death') {
    return {
      triggerText: 'Farming a side wave past river after 14:00 without vision',
      actionText: 'Stop pushing at river line unless 2+ enemy threats show on the opposite half',
    };
  }
  if (mistakeId === 'pre_obj_death') {
    return {
      triggerText: 'Dragon or Baron is 45s from spawning',
      actionText: 'Spend gold, drop 1 river ward with ally prio, and avoid blind face-checks',
    };
  }
  if (mistakeId === 'early_death_before_10') {
    return {
      triggerText: 'Tracking no enemy laners or missing mid/support before 10:00',
      actionText: 'Default to safe opposite-quadrant camps instead of forcing river skirmishes',
    };
  }
  if (mistakeId === 'midgame_farm_drop') {
    return {
      triggerText: 'No neutral objective spawns in the next 45 seconds',
      actionText:
        role === 'bottom'
          ? 'Catch side/mid wave cleanly then shadow support toward river'
          : 'Sequence full quadrant clear toward the next spawning neutral objective',
    };
  }
  if (role === 'bottom') {
    return {
      triggerText: 'Sitting on 1300g+ with cannon wave crashing',
      actionText: 'Reset cleanly after crash instead of staying low HP for one extra plate',
    };
  }
  return {
    triggerText: 'Before contesting first Scuttle or Voidgrubs',
    actionText: 'Check adjacent lane wave states and hold Smite until lethal threshold',
  };
}

export function formatActiveIfThenCue(
  plans: ReadonlyArray<IfThenPlanRecord>,
  role: string
): string | null {
  const active =
    plans.find((p) => p.active && p.role === role) ?? plans.find((p) => p.active);
  if (!active) return null;
  return `IF ${active.triggerText} -> THEN ${active.actionText}`;
}

function deterministicShuffle3(
  options: [string, string, string],
  correctIdx: number,
  seedText: string
): { options: [string, string, string]; correctIndex: number } {
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const shift = (hash >>> 0) % 3;
  const out: [string, string, string] = [
    options[(0 + shift) % 3]!,
    options[(1 + shift) % 3]!,
    options[(2 + shift) % 3]!,
  ];
  const nextCorrect = (correctIdx - shift + 3) % 3;
  return { options: out, correctIndex: nextCorrect };
}

export function generateDecisionPuzzles(
  match: MatchV5Detail,
  role: CoachedRole = 'jungle'
): DecisionPuzzle[] {
  const puzzles: DecisionPuzzle[] = [];
  const deaths = match.events.filter(
    (e) => e.type === 'CHAMPION_KILL' && e.victimId === match.playerParticipantId
  );
  const eliteSpawns = match.events.filter((e) => e.type === 'ELITE_MONSTER_KILL');

  // 1. Pre-objective death puzzle if any death occurred within 75s before an objective or mid-game
  const preObjDeath =
    deaths.find((d) =>
      eliteSpawns.some(
        (m) => m.timestampSec >= d.timestampSec && m.timestampSec - d.timestampSec <= 75
      )
    ) ?? deaths[0];

  if (preObjDeath) {
    const ts = Math.round(preObjDeath.timestampSec);
    const shuffled = deterministicShuffle3(
      [
        'Ping warning, establish shallow river vision behind allies, and trade cross-map farm if prio is lost',
        'Face-check fog solo to test whether enemies started the camp',
        'Spend extra seconds chasing a low-value wave while missing river control',
      ],
      0,
      `${match.matchId}:death-${ts}`
    );
    const presenceNote =
      role === 'bottom'
        ? 'preserves late-game DPS presence and tower defense'
        : 'preserves Smite presence and objective control';
    puzzles.push({
      momentKey: `${match.matchId}:death-${ts}`,
      timestampSec: ts,
      title: `Pre-Fight Decision @ ${formatClock(ts)}`,
      scenario: `In this match as ${formatChampionName(match.championName, match.championId)}, you were caught at ${formatClock(ts)} right around objective setup tempo.`,
      options: shuffled.options,
      correctIndex: shuffled.correctIndex,
      explanation: `Staying alive through ${formatClock(ts)} ${presenceNote}. Trading cross-map or resetting 45s prior avoids feeding shutdown tempo before objective windows.`,
      lessonTitle: `Objective Tempo Check @ ${formatClock(ts)}`,
      ifThenTrigger: 'Objective timer < 50s without river vision',
      ifThenAction: 'Reset early for control ward and sweep behind frontline allies',
    });
  }

  // 2. Frame-based tempo / CS vs gold puzzle around 10m-15m
  const frame14 =
    match.frames.find((f) => f.minute >= 14) ?? match.frames[match.frames.length - 1];
  if (frame14) {
    const oppGold =
      role === 'bottom'
        ? (frame14.laneOpponentGold ?? frame14.enemyJunglerGold)
        : frame14.enemyJunglerGold;
    const goldDiff = frame14.totalGold - oppGold;
    const ts = frame14.minute * 60;
    const rawOptions: [string, string, string] = [
      goldDiff >= 0
        ? 'Convert gold lead by pushing prio lanes before objective spawn and grouping on strongest side'
        : 'Stay isolated farming side camps while enemy groups on neutral objective',
      goldDiff >= 0
        ? 'Force overextended tower dives without tracking enemy flashes or respawn timers'
        : 'Collect guaranteed waves/camps on the opposite side and protect shutdown gold until item spike',
      'Delay recall indefinitely with 1500g+ unspent in inventory',
    ];
    const shuffled2 = deterministicShuffle3(
      rawOptions,
      goldDiff >= 0 ? 0 : 1,
      `${match.matchId}:tempo-${frame14.minute}m`
    );
    puzzles.push({
      momentKey: `${match.matchId}:tempo-${frame14.minute}m`,
      timestampSec: ts,
      title: `Mid-Game Transition @ ${frame14.minute}:00`,
      scenario: `At ${frame14.minute}:00 (${frame14.cs} CS, gold diff ${goldDiff >= 0 ? '+' : ''}${goldDiff}g), turret plates are falling and neutral objectives scale up.`,
      options: shuffled2.options,
      correctIndex: shuffled2.correctIndex,
      explanation:
        goldDiff >= 0
          ? `With a +${goldDiff}g lead at ${frame14.minute}:00, syncing resets before neutral spawns forces asymmetric fights.`
          : `At ${goldDiff}g behind at ${frame14.minute}:00, trading guaranteed cross-map resources protects shutdown bounties while closing the item gap.`,
      lessonTitle: `Mid-Game Gold Discipline (${frame14.minute}:00)`,
      ifThenTrigger: goldDiff >= 0 ? 'Holding > 500g lead pre-objective' : 'Playing from > 500g deficit',
      ifThenAction:
        goldDiff >= 0
          ? 'Reset 45s early and lock river chokes on strong side'
          : 'Trade cross-map guaranteed gold and wait for key defensive cooldowns',
    });
  }

  const greedyFrame = match.frames.find((f) => {
    if (f.minute > 25 || typeof f.currentGold !== 'number' || f.currentGold < 1300) return false;
    const fSec = f.minute * 60;
    return deaths.some((d) => d.timestampSec >= fSec && d.timestampSec <= fSec + 90);
  });

  if (greedyFrame) {
    const greedyDeath = deaths.find(
      (d) => d.timestampSec >= greedyFrame.minute * 60 && d.timestampSec <= greedyFrame.minute * 60 + 90
    )!;
    const unspent = Math.round(greedyFrame.currentGold ?? 1300);
    const ts = Math.round(greedyDeath.timestampSec);
    const shuffledReset = deterministicShuffle3(
      [
        `Shove/clear cleanly and reset immediately at ${unspent}g unspent gold before contesting fog`,
        `Keep farming one more quadrant at low HP while holding ${unspent}g`,
        'Force a blind skirmish expecting raw base stats to beat completed items',
      ],
      0,
      `${match.matchId}:greedy-${greedyFrame.minute}m`
    );
    puzzles.push({
      momentKey: `${match.matchId}:greedy-${greedyFrame.minute}m`,
      timestampSec: ts,
      title: `Greedy Reset Check @ ${formatClock(ts)} (${unspent}g unspent)`,
      scenario: `Around ${greedyFrame.minute}:00 you held ~${unspent}g in your pocket before getting caught at ${formatClock(ts)}.`,
      options: shuffledReset.options,
      correctIndex: shuffledReset.correctIndex,
      explanation: `Holding ${unspent}g leaves an entire component in base; resetting 15s earlier converts banked gold into combat stats for the next fight.`,
      lessonTitle: `Reset Discipline (${unspent}g Spike)`,
      ifThenTrigger: 'Pocket gold >= 1300g with next camp cleared',
      ifThenAction: 'Recall cleanly and spend gold before re-entering river fog',
    });
  }

  return puzzles;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function buildWeeklyReviewDigest(
  matches: ReadonlyArray<MatchV5Detail>,
  learning: PersonalLearningSnapshot | null,
  puzzles: ReadonlyArray<PuzzleAttemptRecord>,
  opts?: { role?: CoachedRole; nowMs?: number }
): WeeklyReviewDigest {
  const anchorMs = opts?.nowMs ?? Date.now();
  const cutoffMs = anchorMs - SEVEN_DAYS_MS;
  const recent = matches
    .filter((m) => {
      if (m.durationSeconds < 300) return false;
      if (opts?.role) {
        const normRole = (m.role ?? 'JUNGLE').toUpperCase();
        if (opts.role === 'bottom' && normRole !== 'BOTTOM') return false;
        if (opts.role === 'jungle' && normRole !== 'JUNGLE') return false;
      }
      const playedMs = Date.parse(m.playedAt);
      if (Number.isFinite(playedMs) && playedMs < cutoffMs) return false;
      return true;
    })
    .slice(0, 20);
  const totalGames = recent.length;
  const wins = recent.filter((m) => m.win).length;
  const winRatePct = totalGames > 0 ? Math.round((wins / totalGames) * 100) : 0;
  const avgCsPerMin =
    totalGames > 0
      ? Math.round(
          (recent.reduce(
            (acc, m) => acc + (m.cs / Math.max(1, m.durationSeconds / 60)),
            0
          ) /
            totalGames) *
            10
        ) / 10
      : 0;
  const topSig = learning?.signatures[0];
  const puzzleTotal = puzzles.length;
  const puzzleCorrect = puzzles.filter((p) => p.correct).length;
  const puzzleAccuracyPct =
    puzzleTotal > 0 ? Math.round((puzzleCorrect / puzzleTotal) * 100) : null;

  return {
    totalGames,
    wins,
    winRatePct,
    avgCsPerMin,
    topMistakeLabel: topSig?.label ?? 'Balanced recent fundamentals',
    puzzleAccuracyPct,
    practiceDrillTitle:
      topSig?.detectorId === 'midgame_farm_drop' || avgCsPerMin < 6.0
        ? '10-Minute First Clear + Farm Pacing Drill'
        : '45-Second Objective Reset & Vision Timing Drill',
    practiceDrillSummary:
      topSig?.drill ??
      (opts?.role === 'bottom'
        ? 'Open Practice Tool and run a 10-minute last-hit + wave crash drill hitting 75+ CS.'
        : 'Open Practice Tool and rehearse two consecutive 2:55–3:05 clears keeping camera checks between camps.'),
  };
}

export function exportAnonymizedCoachPacket(params: {
  match: MatchV5Detail;
  role: CoachedRole;
  focusGoalTitle?: string | null;
  topCues?: string[];
}): string {
  const { match, role, focusGoalTitle, topCues = [] } = params;
  const mins = Math.max(1, match.durationSeconds / 60);
  const csPerMin = (match.cs / mins).toFixed(1);
  const champ = formatChampionName(match.championName, match.championId);
  const opponent = formatChampionName(
    role === 'bottom'
      ? (match.laneOpponentName ?? match.enemyJunglerName)
      : match.enemyJunglerName,
    role === 'bottom'
      ? (match.laneOpponentChampionId ?? match.enemyJunglerChampionId)
      : match.enemyJunglerChampionId
  );

  const frame10 = match.frames.find((f) => f.minute >= 10);
  const frame15 = match.frames.find((f) => f.minute >= 15);
  const g10 = frame10
    ? role === 'bottom' && typeof frame10.laneOpponentGold === 'number' && frame10.laneOpponentGold > 0
      ? frame10.totalGold - frame10.laneOpponentGold
      : role === 'jungle'
        ? frame10.totalGold - frame10.enemyJunglerGold
        : null
    : null;
  const g15 = frame15
    ? role === 'bottom' && typeof frame15.laneOpponentGold === 'number' && frame15.laneOpponentGold > 0
      ? frame15.totalGold - frame15.laneOpponentGold
      : role === 'jungle'
        ? frame15.totalGold - frame15.enemyJunglerGold
        : null
    : null;

  const lines = [
    `# Anonymized BetterJungler Review Packet`,
    `- **Match Ref:** Redacted (Patch ${match.patch})`,
    `- **Role:** ${role.toUpperCase()} | **Result:** ${match.win ? 'Victory' : 'Defeat'} (${formatClock(match.durationSeconds)})`,
    `- **Champion:** ${champ} vs ${opponent} | **Side:** ${match.mapSide}`,
    `- **Core Stats:** ${match.kills}/${match.deaths}/${match.assists} KDA | ${match.cs} CS (${csPerMin}/min) | Vision ${match.visionScore} (${match.controlWardsBought} Control Wards)`,
    `- **Objectives:** Team ${match.teamObjectives} vs Enemy ${match.enemyObjectives}`,
  ];
  if (g10 !== null || g15 !== null) {
    lines.push(
      `- **Gold Trajectory:** @10m ${g10 !== null ? `${g10 >= 0 ? '+' : ''}${g10}g` : 'N/A'} | @15m ${g15 !== null ? `${g15 >= 0 ? '+' : ''}${g15}g` : 'N/A'}`
    );
  }
  if (focusGoalTitle) {
    lines.push(`- **Active Focus Goal:** ${focusGoalTitle}`);
  }
  if (topCues.length > 0) {
    lines.push('', '## Key Takeaways');
    topCues.slice(0, 5).forEach((cue) => lines.push(`- ${cue}`));
  }
  lines.push('', '_PII Notice: Summoner names, Riot IDs, and PUUIDs are omitted for privacy._');
  return lines.join('\n');
}
