import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Crosshair,
  RefreshCw,
  Target,
  Trash2,
  TrendingUp,
  Trees,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  findJungleChampionById,
  getLiveRuneName,
  resolveItemMetadata,
} from '../data/jungleKnowledgePack';
import { findAdcChampionById, resolveAdcItem } from '../data/adcKnowledgePack';
import { getChampionIconUrl, getItemIconUrl } from '../services/ddragonService';
import {
  deleteLessonCard,
  inspectReplayConfig,
  isTauriEnvironment,
  listFocusCheckins,
  listLessonCards,
  listPuzzleAttempts,
  listReadinessCheckins,
  reviewLessonCard,
  saveReadinessCheckin,
  upsertLessonCard,
} from '../services/tauriBridge';
import type {
  FocusCheckinRecord,
  GameCfgReplayStatus,
  LessonCardRecord,
  PuzzleAttemptRecord,
  ReadinessCheckinRecord,
} from '../types/coaching';
import {
  buildWeeklyReviewDigest,
  countDueLessonCards,
  detectBaselineDrift,
  evaluateReadiness,
  isLessonCardDue,
} from '../domain/coachingFeatures';
import { buildChampionPoolPlan } from '../domain/champPoolPlanner';
import {
  ADC_KPI_KEYS,
  ADC_KPI_META,
  evaluateAdcDivisionBenchmarks,
  generateAutoAdcClimbGoals,
} from '../domain/adc/adcBenchmarks';
import { computeAdcPersonalLearningSnapshot } from '../domain/adc/adcDetectors';
import { isAdcMatch, toAdcMatchSummary } from '../domain/adc/adcKpis';
import type { AdcBenchmarkComparison, AdcBenchmarkOverrides } from '../domain/adc/adcReviewTypes';
import { formatChampionName } from '../domain/championNames';
import { computePersonalLearningSnapshot } from '../domain/personalLearningEngine';
import {
  DIVISION_BENCHMARKS,
  KPI_META,
  MIN_GOAL_COMPLETION_GAMES,
  evaluateDivisionProgress,
  formatDivisionTitle,
  formatGoalTitle,
  isGoalTargetMet,
  syncGoalsWithRollingProgress,
} from '../domain/climbLadderEngine';
import type { CoachedRole } from '../domain/roles/types';
import type { EmptyReason, RoleResolutionSource } from '../domain/sessionContext';
import type {
  AdcKpiKey,
  ClimbGoal,
  DivisionBenchmarkComparison,
  HighEloMetaSnapshot,
  JungleKpiKey,
  LpHistoryPoint,
  MetaPackPayload,
  SqlPersonalLearningSummary,
} from '../types/coaching';
import type {
  MatchSummaryRecord,
  MatchV5Detail,
  SummonerProfileSummary,
} from '../types/riot';
import { ClimbTrendCharts } from './ClimbTrendCharts';
import { EmptyState } from './EmptyState';
import { M3Button, M3Card, M3Chip, M3ListItem, M3SegmentedButton, formatRankLine } from './m3';
import type { M3ChipTone } from './m3';
import { PersonalLearningPanel } from './PersonalLearningPanel';

interface ClimbLadderViewProps {
  summonerProfile: SummonerProfileSummary | null;
  targetDivision: string;
  summaries: MatchSummaryRecord[];
  matches: MatchV5Detail[];
  allMatchesForSessions?: MatchV5Detail[];
  sqlPersonalLearning?: SqlPersonalLearningSummary | null;
  offRoleExcludedCount?: number;
  lpHistory: LpHistoryPoint[];
  patchVersion: string;
  goals: ClimbGoal[];
  highEloMeta: HighEloMetaSnapshot | null;
  metaBaseline?: MetaPackPayload | null;
  canSyncLive: boolean;
  accountReady?: boolean;
  emptyReason?: EmptyReason | null;
  hasVerifiedKey?: boolean;
  hasTestedHud?: boolean;
  overlayHotkey?: string;
  onUpsertGoal: (goal: ClimbGoal) => Promise<void>;
  onDeleteGoal: (goalId: string) => Promise<void>;
  onSetFocusGoal?: (goalId: string) => Promise<void>;
  onAdoptFocusGoal?: (goal: ClimbGoal) => Promise<void>;
  onRefreshHighElo: () => Promise<void>;
  onSyncMatches?: () => Promise<void>;
  onOpenSettings?: () => void;
  onTestHud?: () => void;
  /** Coached role whose benchmarks/goals are shown. Defaults to Jungle. */
  activeRole?: CoachedRole;
  roleSource?: RoleResolutionSource;
  /** Manual Jungle | ADC override. Falls back to local state when omitted. */
  onSelectRole?: (role: CoachedRole) => void;
  adcMatches?: MatchV5Detail[];
  adcOffRoleExcludedCount?: number;
  adcSqlPersonalLearning?: SqlPersonalLearningSummary | null;
  roleBenchmarks?: AdcBenchmarkOverrides;
  stopLossStreak?: number;
  maxSessionMinutes?: number;
  onUpdateSessionGuardrails?: (patch: {
    stopLossStreak: number;
    maxSessionMinutes: number;
  }) => void;
}

const KPI_OPTIONS: JungleKpiKey[] = [
  'preObjectiveDeaths',
  'csPerMin',
  'objectiveSharePct',
  'goldDiffAt15',
  'visionPerMin',
  'killParticipationPct',
];

const ADC_PROVISIONAL_MIN_GAMES = 10;

const ROLE_SOURCE_LABEL: Record<RoleResolutionSource, string> = {
  manual: 'Manual',
  lcu: 'Auto · League Client',
  spell_heuristic: 'Auto · Summoner spells',
  settings: 'Primary role',
  default: 'Default',
};

const STATUS_CHIP: Record<
  'on_track' | 'close' | 'bottleneck',
  { label: string; tone: M3ChipTone; bar: string }
> = {
  on_track: { label: 'On track', tone: 'success', bar: 'var(--md-ext-success)' },
  close: { label: 'Close', tone: 'warning', bar: 'var(--md-ext-warning)' },
  bottleneck: { label: 'Behind', tone: 'error', bar: 'var(--md-sys-color-error)' },
};

/** Common shape of Jungle and ADC benchmark comparisons for the KPI matrix. */
interface MatrixRow {
  metric: string;
  label: string;
  unit: string;
  currentValue: number;
  targetValue: number;
  lowerIsBetter: boolean;
  status: 'on_track' | 'close' | 'bottleneck';
  gapText: string;
  progressPct: number;
  sampleN?: number;
  baseline?: { shrunkBaseline: number; p25: number; p75: number } | null;
}

function goalRole(goal: ClimbGoal): CoachedRole {
  return goal.role ?? 'jungle';
}

function isAdcGoalMet(goal: ClimbGoal, comparisons: AdcBenchmarkComparison[], matchCount: number) {
  if (matchCount < MIN_GOAL_COMPLETION_GAMES) return false;
  const comp = comparisons.find((c) => c.metric === goal.metric);
  if (!comp || comp.sampleN === 0) return false;
  return goal.lowerIsBetter
    ? comp.currentValue <= goal.targetValue
    : comp.currentValue >= goal.targetValue;
}

function syncAdcGoals(
  goals: ClimbGoal[],
  comparisons: AdcBenchmarkComparison[],
  matchCount: number
): ClimbGoal[] {
  return goals.map((goal) => {
    const comp = comparisons.find((c) => c.metric === goal.metric);
    if (!comp || comp.sampleN === 0 || matchCount === 0) return goal;
    return {
      ...goal,
      currentValue: comp.currentValue,
      status: isAdcGoalMet(goal, comparisons, matchCount) ? 'completed' : goal.status,
    };
  });
}

function goalProgressPct(goal: ClimbGoal): number {
  const { currentValue: cur, targetValue: target } = goal;
  if (goal.lowerIsBetter) {
    if (cur <= target) return 100;
    return Math.max(8, Math.min(99, Math.round((target / Math.max(cur, 0.05)) * 100)));
  }
  if (cur >= target) return 100;
  if (target <= 0) {
    // Negative / zero targets (e.g. gold diff) — shift onto a positive scale.
    const shift = 1000;
    return Math.max(8, Math.min(99, Math.round((Math.max(0, cur + shift) / (target + shift)) * 100)));
  }
  return Math.max(8, Math.min(99, Math.round((cur / target) * 100)));
}

function LinearProgress({ pct, color, label }: { pct: number; color: string; label: string }) {
  const v = Math.max(0, Math.min(100, pct));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={v}
      className="flex h-1.5 w-full items-center gap-1"
    >
      <span
        className="h-full min-w-1.5 rounded-full transition-[width] duration-700 motion-reduce:transition-none"
        style={{ width: `${v}%`, background: color }}
      />
      {v < 100 && <span className="h-full flex-1 rounded-full bg-[var(--md-sys-color-secondary-container)]" />}
    </div>
  );
}

export function ClimbLadderView({
  summonerProfile,
  targetDivision,
  summaries,
  matches,
  allMatchesForSessions,
  sqlPersonalLearning,
  offRoleExcludedCount = 0,
  lpHistory,
  patchVersion,
  goals,
  highEloMeta,
  metaBaseline = null,
  canSyncLive,
  accountReady = Boolean(summonerProfile) || matches.length > 0,
  emptyReason = null,
  hasVerifiedKey = false,
  hasTestedHud = false,
  overlayHotkey = 'Alt+J',
  onUpsertGoal,
  onDeleteGoal,
  onSetFocusGoal,
  onAdoptFocusGoal,
  onRefreshHighElo,
  onSyncMatches,
  onOpenSettings,
  onTestHud,
  activeRole,
  roleSource,
  onSelectRole,
  adcMatches,
  adcOffRoleExcludedCount = 0,
  adcSqlPersonalLearning = null,
  roleBenchmarks,
  stopLossStreak = 2,
  maxSessionMinutes = 180,
  onUpdateSessionGuardrails,
}: ClimbLadderViewProps) {
  const [localRole, setLocalRole] = useState<CoachedRole>(activeRole ?? 'jungle');
  const role: CoachedRole = onSelectRole ? (activeRole ?? 'jungle') : localRole;
  const isAdc = role === 'bottom';

  const [customMetric, setCustomMetric] = useState<JungleKpiKey | AdcKpiKey>('csPerMin');
  const [customTarget, setCustomTarget] = useState<string>('6.8');
  const [customTitle, setCustomTitle] = useState<string>('');
  const [showCustomGoalForm, setShowCustomGoalForm] = useState(false);
  const [showHighEloMeta, setShowHighEloMeta] = useState(false);
  const [metaRoleOverride, setMetaRoleOverride] = useState<CoachedRole | null>(null);
  const [refreshingMeta, setRefreshingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [syncingMatches, setSyncingMatches] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [replayConfig, setReplayConfig] = useState<GameCfgReplayStatus | null>(null);
  const [recentCheckins, setRecentCheckins] = useState<FocusCheckinRecord[]>([]);
  const [lessonCards, setLessonCards] = useState<LessonCardRecord[]>([]);
  const [readinessHistory, setReadinessHistory] = useState<ReadinessCheckinRecord[]>([]);
  const [puzzleAttempts, setPuzzleAttempts] = useState<PuzzleAttemptRecord[]>([]);
  const [selectedMood, setSelectedMood] = useState<'focused' | 'calm' | 'tired' | 'tilted'>('focused');
  const [readinessNote, setReadinessNote] = useState('');
  const [newLessonTitle, setNewLessonTitle] = useState('');
  const [newLessonContent, setNewLessonContent] = useState('');
  const isTauri = isTauriEnvironment();
  useEffect(() => {
    let active = true;
    void listFocusCheckins(role, 20)
      .then((rows) => {
        if (active) setRecentCheckins(rows);
      })
      .catch(() => {});
    void listLessonCards(undefined, 100)
      .then((rows) => {
        if (active) setLessonCards(rows);
      })
      .catch(() => {});
    void listReadinessCheckins(15)
      .then((rows) => {
        if (active) setReadinessHistory(rows);
      })
      .catch(() => {});
    void listPuzzleAttempts(undefined, 60)
      .then((rows) => {
        if (active) setPuzzleAttempts(rows);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [role]);
  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    void inspectReplayConfig()
      .then((cfg) => {
        if (active) setReplayConfig(cfg);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isTauri]);

  const ritualStorageKey = `betterjungler_prequeue_ritual_${new Date().toISOString().slice(0, 10)}`;
  const [ritualChecks, setRitualChecks] = useState<{
    focusReviewed: boolean;
    stopLossCommitted: boolean;
    warmupReady: boolean;
  }>(() => {
    try {
      const raw = localStorage.getItem(ritualStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<{
          focusReviewed: boolean;
          stopLossCommitted: boolean;
          warmupReady: boolean;
        }>;
        return {
          focusReviewed: Boolean(parsed.focusReviewed),
          stopLossCommitted: Boolean(parsed.stopLossCommitted),
          warmupReady: Boolean(parsed.warmupReady),
        };
      }
    } catch {
      // ignore
    }
    return { focusReviewed: false, stopLossCommitted: false, warmupReady: false };
  });

  function toggleRitualItem(key: keyof typeof ritualChecks) {
    setRitualChecks((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(ritualStorageKey, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  function handleSelectRole(next: CoachedRole) {
    if (onSelectRole) onSelectRole(next);
    else setLocalRole(next);
    // Keep the custom-goal metric valid for the newly selected role.
    const valid = next === 'bottom'
      ? (ADC_KPI_KEYS as string[]).includes(customMetric)
      : (KPI_OPTIONS as string[]).includes(customMetric);
    if (!valid) setCustomMetric('csPerMin');
  }

  // ---- Jungle (unchanged math) ---------------------------------------------------------------
  const evaluation = useMemo(
    () => evaluateDivisionProgress(summaries, targetDivision),
    [summaries, targetDivision]
  );
  const jungleBench = DIVISION_BENCHMARKS[evaluation.targetTier];

  const sessionSourceMatches = allMatchesForSessions ?? matches;
  const personalLearning = useMemo(
    () =>
      computePersonalLearningSnapshot(
        matches,
        sessionSourceMatches,
        targetDivision,
        sqlPersonalLearning
      ),
    [matches, sessionSourceMatches, targetDivision, sqlPersonalLearning]
  );

  // ---- ADC (role-isolated) -------------------------------------------------------------------
  const adcMatchesList = useMemo(
    () => (adcMatches ?? []).filter(isAdcMatch),
    [adcMatches]
  );
  const adcEvaluation = useMemo(
    () => evaluateAdcDivisionBenchmarks(adcMatchesList, targetDivision, roleBenchmarks),
    [adcMatchesList, targetDivision, roleBenchmarks]
  );
  const adcSuggestedGoals = useMemo(
    () =>
      generateAutoAdcClimbGoals(
        adcMatchesList.map((m) => toAdcMatchSummary(m)),
        targetDivision,
        roleBenchmarks
      ),
    [adcMatchesList, targetDivision, roleBenchmarks]
  );
  const adcPersonalLearning = useMemo(() => {
    if (adcMatchesList.length === 0 && !adcSqlPersonalLearning) return null;
    const snap = computeAdcPersonalLearningSnapshot(
      adcMatchesList,
      targetDivision,
      adcSqlPersonalLearning,
      roleBenchmarks
    );
    return snap.adcMatchCount > 0 ? snap : null;
  }, [adcMatchesList, targetDivision, adcSqlPersonalLearning, roleBenchmarks]);

  // ---- Role-scoped view model ---------------------------------------------------------------
  const roleMatches = isAdc ? adcMatchesList : matches;
  const roleMatchCount = isAdc ? adcEvaluation.matchCount : evaluation.matchCount;
  const roleWinRate = isAdc ? adcEvaluation.winRatePct : evaluation.winRatePct;
  const roleTier = isAdc ? adcEvaluation.targetTier : evaluation.targetTier;
  const roleExcluded = isAdc ? adcOffRoleExcludedCount : offRoleExcludedCount;
  const roleNoun = isAdc ? 'ADC' : 'jungle';
  const hasMatches = isAdc ? adcMatchesList.length > 0 : summaries.length > 0;
  const adcSmallSample = isAdc && adcEvaluation.matchCount < ADC_PROVISIONAL_MIN_GAMES;
  const adcProvisional = isAdc && (adcEvaluation.isProvisional || adcSmallSample);

  const sessionTilting = useMemo(
    () => {
      const valid = roleMatches.filter((m) => m.durationSeconds >= 300);
      const hasAllDates = valid.every((m) => m.playedAt && !Number.isNaN(Date.parse(m.playedAt)));
      const ordered = hasAllDates
        ? [...valid].sort((a, b) => Date.parse(b.playedAt!) - Date.parse(a.playedAt!))
        : valid;
      let streak = 0;
      const newestMs = hasAllDates && ordered[0]?.playedAt ? Date.parse(ordered[0].playedAt) : null;
      for (const m of ordered) {
        if (m.win) break;
        if (newestMs !== null && m.playedAt) {
          const playedMs = Date.parse(m.playedAt);
          if (newestMs - playedMs > 4 * 60 * 60 * 1000) break;
        }
        streak += 1;
      }
      return streak >= stopLossStreak;
    },
    [roleMatches, stopLossStreak]
  );

  const champPoolPlan = useMemo(
    () => buildChampionPoolPlan(roleMatches, role),
    [roleMatches, role]
  );

  const checkinSummary = useMemo(() => {
    const total = recentCheckins.length;
    const followed = recentCheckins.filter((c) => c.followed).length;
    return {
      total,
      followed,
      pct: total > 0 ? Math.round((followed / total) * 100) : null,
    };
  }, [recentCheckins]);

  const matrixRows: MatrixRow[] = useMemo(() => {
    if (isAdc) {
      return adcEvaluation.comparisons.map((c) => {
        const b = adcPersonalLearning && adcPersonalLearning.adcMatchCount >= 2
          ? adcPersonalLearning.baselines[c.metric]
          : null;
        return { ...c, baseline: b };
      });
    }
    return evaluation.comparisons.map((c: DivisionBenchmarkComparison) => {
      const b =
        personalLearning && personalLearning.jungleMatchCount >= 2
          ? (personalLearning.baselines?.[c.metric] ?? null)
          : null;
      return { ...c, baseline: b };
    });
  }, [isAdc, adcEvaluation.comparisons, adcPersonalLearning, evaluation.comparisons, personalLearning]);

  const readinessPct = isAdc ? adcEvaluation.overallReadinessPct : evaluation.overallReadinessPct;

  const jungleGoals = useMemo(() => goals.filter((g) => goalRole(g) === 'jungle'), [goals]);
  const adcGoals = useMemo(() => goals.filter((g) => goalRole(g) === 'bottom'), [goals]);
  const syncedJungleGoals = useMemo(
    () => syncGoalsWithRollingProgress(jungleGoals, evaluation.comparisons, evaluation.matchCount),
    [jungleGoals, evaluation.comparisons, evaluation.matchCount]
  );
  const syncedAdcGoals = useMemo(
    () => syncAdcGoals(adcGoals, adcEvaluation.comparisons, adcEvaluation.matchCount),
    [adcGoals, adcEvaluation.comparisons, adcEvaluation.matchCount]
  );
  const roleGoals = isAdc ? syncedAdcGoals : syncedJungleGoals;
  const otherRoleGoalCount = isAdc ? jungleGoals.length : adcGoals.length;
  const suggestedGoals: ClimbGoal[] = isAdc ? adcSuggestedGoals : evaluation.suggestedGoals;

  const activeFocusGoalId =
    goals.find((g) => g.isFocusGoal && g.status === 'active')?.id ??
    goals.find((g) => g.isFocusGoal)?.id ??
    null;
  const focusGoal = useMemo(() => {
    if (!activeFocusGoalId) return null;
    return (
      [...syncedJungleGoals, ...syncedAdcGoals].find((g) => g.id === activeFocusGoalId) ??
      goals.find((g) => g.id === activeFocusGoalId) ??
      null
    );
  }, [activeFocusGoalId, syncedJungleGoals, syncedAdcGoals, goals]);

  const isGoalAutoMet = (goal: ClimbGoal) =>
    goalRole(goal) === 'bottom'
      ? isAdcGoalMet(goal, adcEvaluation.comparisons, adcEvaluation.matchCount)
      : isGoalTargetMet(goal, evaluation.comparisons, evaluation.matchCount);

  const recentResults = useMemo(
    () =>
      [...roleMatches]
        .sort((a, b) => (Date.parse(b.playedAt) || 0) - (Date.parse(a.playedAt) || 0))
        .slice(0, 8)
        .reverse(),
    [roleMatches]
  );

  const habitTrend5 = useMemo(() => {
    const sorted = [...roleMatches].sort(
      (a, b) => (Date.parse(b.playedAt) || 0) - (Date.parse(a.playedAt) || 0)
    );
    const last5 = sorted.slice(0, 5);
    if (last5.length === 0) return null;
    const wins = last5.filter((m) => m.win).length;
    const avgDeaths = (last5.reduce((s, m) => s + m.deaths, 0) / last5.length).toFixed(1);
    const avgCsMin = (
      last5.reduce((s, m) => s + m.cs / Math.max(1, m.durationSeconds / 60), 0) / last5.length
    ).toFixed(1);
    const prior5 = sorted.slice(5, 10);
    const priorCsMin =
      prior5.length > 0
        ? prior5.reduce((s, m) => s + m.cs / Math.max(1, m.durationSeconds / 60), 0) /
          prior5.length
        : null;
    const csDelta =
      priorCsMin !== null ? Math.round((Number(avgCsMin) - priorCsMin) * 10) / 10 : null;
    return {
      count: last5.length,
      wins,
      winRatePct: Math.round((wins / last5.length) * 100),
      avgDeaths,
      avgCsMin,
      csDelta,
    };
  }, [roleMatches]);

  const metricOptions: Array<{ key: JungleKpiKey | AdcKpiKey; label: string }> = isAdc
    ? ADC_KPI_KEYS.map((k) => ({ key: k, label: ADC_KPI_META[k].label }))
    : KPI_OPTIONS.map((k) => ({ key: k, label: KPI_META[k].label }));
  const effectiveMetric = metricOptions.some((o) => o.key === customMetric)
    ? customMetric
    : 'csPerMin';

  async function handleAdoptFocusGoal(goal: ClimbGoal) {
    if (onAdoptFocusGoal) {
      await onAdoptFocusGoal(goal);
      return;
    }
    const cleanGoal: ClimbGoal = { ...goal, isFocusGoal: !onSetFocusGoal };
    await onUpsertGoal(cleanGoal);
    if (onSetFocusGoal) {
      await onSetFocusGoal(cleanGoal.id);
    }
  }

  async function handlePinSuggested(goal: ClimbGoal) {
    await onUpsertGoal({ ...goal, role: goal.role ?? role });
  }

  async function handleToggleGoalStatus(goal: ClimbGoal) {
    await onUpsertGoal({
      ...goal,
      status: goal.status === 'active' ? 'completed' : 'active',
    });
  }

  async function handleAddCustomGoal(e: React.FormEvent) {
    e.preventDefault();
    if (customTarget.trim() === '') return;
    const targetNum = Number(customTarget);
    if (!Number.isFinite(targetNum)) return;

    let goal: ClimbGoal;
    if (isAdc) {
      const metric = effectiveMetric as AdcKpiKey;
      const meta = ADC_KPI_META[metric];
      const comp = adcEvaluation.comparisons.find((c) => c.metric === metric);
      goal = {
        id: `custom-adc-${Date.now()}`,
        role: 'bottom',
        targetDivision,
        metric,
        title: customTitle.trim() || meta.goalTemplate.replace('{target}', String(targetNum)),
        targetValue: targetNum,
        currentValue: comp?.currentValue ?? 0,
        unit: meta.unit,
        lowerIsBetter: meta.lowerIsBetter,
        status: 'active',
        source: 'custom',
        createdAt: new Date().toISOString(),
      };
    } else {
      const metric = effectiveMetric as JungleKpiKey;
      const meta = KPI_META[metric];
      const comp = evaluation.comparisons.find((c) => c.metric === metric);
      goal = {
        id: `custom-${Date.now()}`,
        role: 'jungle',
        targetDivision,
        metric,
        title: customTitle.trim() || meta.goalTemplate.replace('{target}', String(targetNum)),
        targetValue: targetNum,
        currentValue: comp?.currentValue ?? 0,
        unit: meta.unit,
        lowerIsBetter: meta.lowerIsBetter,
        status: 'active',
        source: 'custom',
        createdAt: new Date().toISOString(),
      };
    }

    await onUpsertGoal(goal);
    setCustomTitle('');
  }

  async function handleRefreshMeta() {
    setRefreshingMeta(true);
    setMetaError(null);
    try {
      await onRefreshHighElo();
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'High-Elo meta refresh failed.');
    } finally {
      setRefreshingMeta(false);
    }
  }

  async function handleSyncNow() {
    if (!onSyncMatches) return;
    setSyncingMatches(true);
    setSyncError(null);
    try {
      await onSyncMatches();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Failed to sync Riot matches.');
    } finally {
      setSyncingMatches(false);
    }
  }

  const existingIds = new Set(goals.map((g) => g.id));

  // ---- Header (always visible so the role can be switched from the empty state too) ----------
  const header = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="m3-headline-s text-[var(--md-sys-color-on-surface)]">Climb &amp; Goals</h2>
        <p className="m3-body-s mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
          Division pace, benchmarks, habits and your next Match Focus
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {roleSource && (
          <M3Chip size="sm" tone="plain" title="How the coached role was resolved">
            {ROLE_SOURCE_LABEL[roleSource]}
          </M3Chip>
        )}
        {isAdc && adcProvisional && (
          <M3Chip
            tone="warning"
            icon={<AlertTriangle className="h-4 w-4" />}
            title="ADC benchmarks are provisional until calibrated and until 10 ADC games are synced."
          >
            Provisional
          </M3Chip>
        )}
        <M3SegmentedButton<CoachedRole>
          ariaLabel="Coached role"
          value={role}
          onChange={handleSelectRole}
          options={[
            {
              value: 'jungle',
              label: 'Jungle',
              icon: <Trees className="h-4 w-4" />,
              badge: String(summaries.length),
              title: 'Jungle benchmarks & goals',
            },
            {
              value: 'bottom',
              label: 'ADC',
              icon: <Crosshair className="h-4 w-4" />,
              badge: String(adcMatchesList.length),
              title: 'ADC (Bottom) benchmarks & goals',
            },
          ]}
        />
      </div>
    </div>
  );

  // ---- Honest unconfigured / empty match onboarding state ------------------------------------
  if (!hasMatches) {
    const offRoleOnly = isAdc
      ? adcOffRoleExcludedCount > 0 && accountReady
      : emptyReason === 'only_off_role_matches';
    return (
      <div className="space-y-4 pt-2">
        {header}

        {summonerProfile && (
          <M3Card variant="module" className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">{summonerProfile.riotId}</div>
              <div className="m3-body-s num mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                {summonerProfile.tier} {summonerProfile.rank} · {summonerProfile.leaguePoints} LP (
                {summonerProfile.wins}W / {summonerProfile.losses}L)
              </div>
            </div>
            <M3Chip size="sm" tone="plain">Target: {targetDivision}</M3Chip>
          </M3Card>
        )}

        <EmptyState
          icon={TrendingUp}
          title={
            offRoleOnly
              ? `No ranked ${roleNoun} matches in recent games`
              : !accountReady
                ? 'Connect League Client or your Riot ID to begin'
                : emptyReason === 'needs_api_key'
                  ? 'Save a Riot API key to sync Match-V5 history'
                  : `No ranked ${roleNoun} matches synced yet`
          }
          description={
            offRoleOnly
              ? `${roleExcluded} off-role ${roleExcluded === 1 ? 'game was' : 'games were'} synced. Climb benchmarks evaluate ${isAdc ? 'ADC (Bottom)' : 'Jungle'} games only — switch role above, inspect off-role stats in Post-Game Review, or sync more games.`
              : !accountReady
                ? `Open League of Legends for Keyless LCU live coaching, or save your Riot ID & Personal API Key in Settings to compute your rolling ${roleNoun} KPIs and climb goals.`
                : emptyReason === 'needs_api_key'
                  ? 'Your profile is detected via the League Client. Add a personal Riot API key in Settings to download Match-V5 timelines and benchmark your last 15 games.'
                  : isAdc
                    ? 'Sync your recent ranked ADC matches to inspect CS@10, damage share, lane deaths and bottleneck climb goals.'
                    : 'Sync your recent ranked jungle matches to inspect KPI trends, death heatmaps, and bottleneck climb goals.'
          }
          action={
            canSyncLive && onSyncMatches
              ? {
                  label: syncingMatches ? 'Syncing games...' : 'Sync Recent Games',
                  onClick: () => void handleSyncNow(),
                  disabled: syncingMatches,
                }
              : onOpenSettings
                ? {
                    label: 'Open Settings',
                    onClick: onOpenSettings,
                  }
                : undefined
          }
        >
          {!accountReady && (
            <div className="mt-4 grid gap-2.5 border-t border-[var(--md-sys-color-outline-variant)] pt-4 sm:grid-cols-3">
              <M3Card variant="module" className="flex items-start gap-2.5 p-3">
                {hasVerifiedKey ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-ext-success)]" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-sys-color-outline)]" />
                )}
                <div className="m3-body-s">
                  <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">Riot API Key</div>
                  <p className="mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                    {hasVerifiedKey ? 'Verified & ready for Match-V5 sync.' : 'Optional key in Settings enables history sync.'}
                  </p>
                </div>
              </M3Card>

              <M3Card variant="module" className="flex items-start gap-2.5 p-3">
                {replayConfig &&
                (replayConfig.windowMode === 'borderless' ||
                  replayConfig.windowMode === 'windowed') ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-ext-success)]" />
                ) : replayConfig?.windowMode === 'fullscreen' ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-ext-warning)]" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-sys-color-primary)]" />
                )}
                <div className="m3-body-s">
                  <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">Borderless Video Mode</div>
                  <p className="mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                    {replayConfig
                      ? replayConfig.cfgExists
                        ? `Detected: ${replayConfig.windowMode} mode · Replay API ${
                            replayConfig.replayApiEnabled ? 'enabled' : 'disabled'
                          }.`
                        : 'League game.cfg not found yet — verify install path in Settings.'
                      : 'Set League Video Mode to Borderless or Windowed so the click-through HUD stays visible.'}
                  </p>
                </div>
              </M3Card>

              <M3Card variant="module" className="flex items-start gap-2.5 p-3">
                {hasTestedHud ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-ext-success)]" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-sys-color-outline)]" />
                )}
                <div className="m3-body-s">
                  <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">Compact HUD ({overlayHotkey})</div>
                  {!hasTestedHud && onTestHud ? (
                    <button
                      type="button"
                      onClick={onTestHud}
                      className="m3-focus-ring mt-1 rounded font-semibold text-[var(--md-sys-color-primary)] hover:underline"
                    >
                      Preview floating HUD →
                    </button>
                  ) : (
                    <p className="mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">Modular transparent HUD armed.</p>
                  )}
                </div>
              </M3Card>
            </div>
          )}

          {syncError && (
            <p
              role="alert"
              className="m3-body-s mt-3 rounded-[12px] bg-[var(--md-sys-color-error-container)] px-3 py-2 text-[var(--md-sys-color-on-error-container)]"
            >
              {syncError}
            </p>
          )}
        </EmptyState>
      </div>
    );
  }

  const focusPct = focusGoal ? goalProgressPct(focusGoal) : 0;
  const rankLine = summonerProfile
    ? formatRankLine(summonerProfile.tier, summonerProfile.rank, null)
    : null;
  const targetDivisionTitle = formatDivisionTitle(targetDivision);
  const roleTierTitle = formatDivisionTitle(roleTier);

  return (
    <div className="space-y-4 pt-2">
      {header}

      {sessionTilting && (
        <div
          role="status"
          className="m3-body-s flex flex-wrap items-center gap-2 rounded-[20px] bg-[var(--md-ext-warning-container)] px-4 py-2.5 text-[var(--md-ext-on-warning-container)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            <strong className="font-semibold">Session Stop-Loss Guard:</strong> 3 consecutive
            ranked {roleNoun} losses detected. Consider a 10-minute reset and review your{' '}
            {isAdc ? 'lane deaths before 14:00' : 'pre-objective deaths'} before queueing again.
          </span>
        </div>
      )}

      {isAdc && adcSmallSample && (
        <div
          role="status"
          className="m3-body-s flex flex-wrap items-center gap-2 rounded-[20px] bg-[var(--md-ext-warning-container)] px-4 py-2.5 text-[var(--md-ext-on-warning-container)]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            <strong className="font-semibold">Provisional ADC sample:</strong>{' '}
            {adcEvaluation.matchCount}/{ADC_PROVISIONAL_MIN_GAMES} ranked ADC games. Benchmarks,
            mistake gates and goal auto-completion lock in at {ADC_PROVISIONAL_MIN_GAMES} games.
          </span>
        </div>
      )}

      {/* Row 1 — Division Hero Pace · Match Focus Goal */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <M3Card
          variant="tonal"
          as="section"
          aria-label="Division pace"
          className="flex flex-col gap-3 bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="m3-label-l flex items-center gap-1.5 uppercase tracking-wide">
              <TrendingUp className="h-4 w-4" />
              Division Pace
            </div>
            <M3Chip size="sm" tone="primary">
              {isAdc ? 'ADC' : 'Jungle'}
            </M3Chip>
          </div>

          <div>
            {summonerProfile ? (
              <div className="m3-headline-s num">
                {rankLine} · {summonerProfile.leaguePoints} LP
              </div>
            ) : (
              <div className="m3-headline-s">Climbing toward {targetDivisionTitle}</div>
            )}
            <p className="m3-body-s mt-0.5 opacity-85">
              {summonerProfile ? (
                <>
                  Target: <b className="font-semibold">{targetDivisionTitle}</b> · Based on your last{' '}
                  <b className="num font-semibold">{roleMatchCount}</b> ranked {roleNoun}{' '}
                  {roleMatchCount === 1 ? 'game' : 'games'}
                </>
              ) : (
                <>
                  Comparing your last <b className="num font-semibold">{roleMatchCount}</b> ranked{' '}
                  {roleNoun} {roleMatchCount === 1 ? 'game' : 'games'} against {roleTierTitle}{' '}
                  targets
                </>
              )}
              {roleMatchCount < MIN_GOAL_COMPLETION_GAMES && (
                <span>
                  {' '}
                  · {roleMatchCount}/{MIN_GOAL_COMPLETION_GAMES} games to lock goals
                </span>
              )}
              {roleExcluded > 0 && (
                <span>
                  {' '}
                  · {roleExcluded} off-role excluded
                </span>
              )}
            </p>
          </div>

          <div className="space-y-1">
            <LinearProgress
              pct={readinessPct}
              color="var(--md-sys-color-primary)"
              label={`${readinessPct}% of ${roleTierTitle} KPI targets met`}
            />
            <div className="m3-label-m num flex justify-between">
              <span>
                {readinessPct}% of {roleTierTitle} KPI targets met
              </span>
              <span>{roleTierTitle} Benchmark</span>
            </div>
          </div>

          <div className="mt-auto grid grid-cols-3 gap-2">
            <div className="rounded-[16px] bg-[rgba(12,14,19,0.28)] px-3 py-2">
              <div className="m3-label-m">Recent Games</div>
              <div className="m3-title-l num">{roleMatchCount}</div>
            </div>
            <div className="rounded-[16px] bg-[rgba(12,14,19,0.28)] px-3 py-2">
              <div className="m3-label-m">Role Win Rate</div>
              <div className="m3-title-l num">{roleWinRate}%</div>
            </div>
            <div className="rounded-[16px] bg-[rgba(12,14,19,0.28)] px-3 py-2">
              <div className="m3-label-m">
                {summonerProfile ? 'Season Record' : 'KPI Readiness'}
              </div>
              <div className="m3-title-l num">
                {summonerProfile
                  ? `${summonerProfile.wins}W ${summonerProfile.losses}L`
                  : `${readinessPct}%`}
              </div>
            </div>
          </div>
        </M3Card>

        <M3Card
          variant="tonal"
          as="section"
          aria-label="Match focus goal"
          className="flex flex-col gap-3 bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="m3-label-l flex items-center gap-1.5 uppercase tracking-wide">
              <Target className="h-4 w-4" />
              Match Focus
            </div>
            {focusGoal && (
              <M3Chip size="sm" tone="tertiary">
                {goalRole(focusGoal) === 'bottom' ? 'ADC' : 'Jungle'}
              </M3Chip>
            )}
          </div>

          {focusGoal ? (
            <>
              <div className="m3-title-l text-balance leading-snug">
                {formatGoalTitle(focusGoal.title)}
              </div>
              <div className="space-y-1">
                <LinearProgress
                  pct={focusPct}
                  color="var(--md-sys-color-tertiary)"
                  label={`Focus goal ${focusPct}% complete`}
                />
                <div className="m3-label-m num flex justify-between">
                  <span>
                    Now {focusGoal.currentValue}
                    {focusGoal.unit}
                  </span>
                  <span>
                    Target {focusGoal.lowerIsBetter ? '≤' : '≥'} {focusGoal.targetValue}
                    {focusGoal.unit}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <p className="m3-body-m">
              No Match Focus yet. Adopt the recommended focus below or set one of your pinned goals
              as Match Focus — it is surfaced in Champ Select, Win Plan and the live HUD.
            </p>
          )}

          {recentResults.length > 0 && (
            <div className="mt-auto space-y-1">
              <div className="m3-label-m">Last {recentResults.length} {roleNoun} games</div>
              <div className="flex items-center gap-1.5" role="list" aria-label="Recent results">
                {recentResults.map((m) => (
                  <span
                    key={m.matchId}
                    role="listitem"
                    title={`${m.win ? 'Win' : 'Loss'} · ${new Date(m.playedAt).toLocaleDateString()}`}
                    aria-label={m.win ? 'Win' : 'Loss'}
                    className={`m3-label-m grid h-6 w-6 place-items-center font-bold ${
                      m.win
                        ? 'rounded-full bg-[var(--md-sys-color-tertiary)] text-[var(--md-sys-color-on-tertiary)]'
                        : 'rounded-[4px] bg-[rgba(250,216,253,0.16)]'
                    }`}
                  >
                    {m.win ? 'W' : 'L'}
                  </span>
                ))}
              </div>
            </div>
          )}
        </M3Card>
      </div>

      {/* Row 1.5 — Pre-Queue Ritual & 5-Game Habit Trend */}
      <div className="grid gap-3 lg:grid-cols-2">
        <M3Card variant="hero" as="section" aria-label="Pre-Queue Ritual" className="space-y-2.5">
          {(() => {
            const doneCount = [
              ritualChecks.focusReviewed,
              ritualChecks.stopLossCommitted,
              ritualChecks.warmupReady,
            ].filter(Boolean).length;
            const items: Array<{
              key: keyof typeof ritualChecks;
              label: string;
              hint: string;
            }> = [
              {
                key: 'focusReviewed',
                label: 'Reviewed active Match Focus goal',
                hint: focusGoal ? formatGoalTitle(focusGoal.title) : 'Select a Match Focus goal below',
              },
              {
                key: 'stopLossCommitted',
                label: `Committed to Stop-Loss rule (pause after ${stopLossStreak} ${stopLossStreak === 1 ? 'loss' : 'losses'})`,
                hint: sessionTilting ? 'Stop-Loss Guard active — take 10 min before queueing' : 'Protect LP during cold streaks',
              },
              {
                key: 'warmupReady',
                label: 'Checked Borderless video mode, HUD hotkey & ping',
                hint: replayConfig?.cfgExists
                  ? `Video mode: ${replayConfig.windowMode} · Hotkey ${overlayHotkey}`
                  : `HUD Hotkey ${overlayHotkey}`,
              },
            ];
            return (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">Pre-Queue Ritual</h3>
                  <M3Chip size="sm" tone={doneCount === 3 ? 'success' : 'plain'}>
                    {doneCount} / 3 ready
                  </M3Chip>
                </div>
                <div className="space-y-1.5">
                  {items.map((item) => {
                    const checked = ritualChecks[item.key];
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => toggleRitualItem(item.key)}
                        className="m3-focus-ring flex w-full items-start gap-2.5 rounded-[12px] bg-[var(--md-sys-color-surface-container-high)] px-3 py-2 text-left hover:bg-[var(--md-sys-color-surface-container-highest)]"
                      >
                        {checked ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-ext-success)]" />
                        ) : (
                          <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--md-sys-color-outline)]" />
                        )}
                        <div className="min-w-0">
                          <div
                            className={`m3-label-l ${
                              checked
                                ? 'text-[var(--md-sys-color-outline)] line-through'
                                : 'text-[var(--md-sys-color-on-surface)]'
                            }`}
                          >
                            {item.label}
                          </div>
                          <div className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                            {item.hint}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--md-sys-color-outline-variant)]/40 pt-2.5 text-xs">
                  <label className="flex items-center gap-1.5 text-[var(--md-sys-color-on-surface-variant)]">
                    <span>Stop-Loss:</span>
                    <select
                      aria-label="Stop-loss streak limit"
                      value={stopLossStreak}
                      onChange={(e) =>
                        onUpdateSessionGuardrails?.({
                          stopLossStreak: Number(e.target.value),
                          maxSessionMinutes,
                        })
                      }
                      className="rounded border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2 py-0.5 text-xs font-semibold text-[var(--md-sys-color-on-surface)]"
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n} {n === 1 ? 'loss' : 'losses'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-[var(--md-sys-color-on-surface-variant)]">
                    <span>Max Session:</span>
                    <select
                      aria-label="Maximum session duration"
                      value={maxSessionMinutes}
                      onChange={(e) =>
                        onUpdateSessionGuardrails?.({
                          stopLossStreak,
                          maxSessionMinutes: Number(e.target.value),
                        })
                      }
                      className="rounded border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2 py-0.5 text-xs font-semibold text-[var(--md-sys-color-on-surface)]"
                    >
                      {[60, 120, 180, 240, 300, 360].map((mins) => (
                        <option key={mins} value={mins}>
                          {mins} min
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </>
            );
          })()}
        </M3Card>

        <M3Card variant="hero" as="section" aria-label="5-Game Habit Trend" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">5-Game Habit Trend</h3>
            <div className="flex items-center gap-1.5">
              {checkinSummary.total > 0 && (
                <M3Chip size="sm" tone="success" className="num">
                  Focus {checkinSummary.followed}/{checkinSummary.total} ({checkinSummary.pct}%)
                </M3Chip>
              )}
              <M3Chip size="sm" tone="primary">
                Last {habitTrend5?.count ?? 0} {roleNoun} games
              </M3Chip>
            </div>
          </div>
          {habitTrend5 ? (
            <div className="grid grid-cols-3 gap-2">
              <M3Card variant="module">
                <div className="m3-label-m text-[var(--md-sys-color-on-surface-variant)]">Win Rate</div>
                <div className="m3-title-l num mt-0.5 text-[var(--md-sys-color-on-surface)]">
                  {habitTrend5.winRatePct}%
                </div>
                <div className="m3-body-s num text-[var(--md-sys-color-on-surface-variant)]">
                  {habitTrend5.wins}W / {habitTrend5.count - habitTrend5.wins}L
                </div>
              </M3Card>
              <M3Card variant="module">
                <div className="m3-label-m text-[var(--md-sys-color-on-surface-variant)]">Avg CS / min</div>
                <div className="m3-title-l num mt-0.5 text-[var(--md-sys-color-on-surface)]">
                  {habitTrend5.avgCsMin}
                </div>
                <div className="m3-body-s num text-[var(--md-sys-color-on-surface-variant)]">
                  {habitTrend5.csDelta !== null
                    ? `${habitTrend5.csDelta >= 0 ? '+' : ''}${habitTrend5.csDelta} vs prior 5`
                    : 'Current window'}
                </div>
              </M3Card>
              <M3Card variant="module">
                <div className="m3-label-m text-[var(--md-sys-color-on-surface-variant)]">Avg Deaths</div>
                <div className="m3-title-l num mt-0.5 text-[var(--md-sys-color-on-surface)]">
                  {habitTrend5.avgDeaths}
                </div>
                <div className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                  Lower boosts uptime
                </div>
              </M3Card>
            </div>
          ) : (
            <p className="m3-body-m text-[var(--md-sys-color-on-surface-variant)]">
              Sync recent ranked {roleNoun} matches to unlock 5-game habit velocity tracking.
            </p>
          )}
        </M3Card>
      </div>

      {/* LP Trend & Velocity · Death heatmap */}
      <ClimbTrendCharts
        matches={roleMatches}
        lpHistory={lpHistory}
        patchVersion={patchVersion}
        targetDivision={targetDivision}
        summonerProfile={summonerProfile}
      />

      {/* Readiness Check-In, Spaced-Repetition Lessons Deck & Weekly Review Digest */}
      {(() => {
        const readiness = evaluateReadiness(selectedMood, readinessHistory);
        const roleLessons = lessonCards.filter((c) => !c.role || c.role === role);
        const dueCount = countDueLessonCards(roleLessons);
        const dueCard = roleLessons.find((c) => isLessonCardDue(c)) ?? roleLessons[0] ?? null;
        const baselineDrifts = detectBaselineDrift(personalLearning);
        const weeklyDigest = buildWeeklyReviewDigest(roleMatches, personalLearning, puzzleAttempts, { role });

        return (
          <div className="grid gap-4 lg:grid-cols-3">
            <M3Card variant="hero" as="section" aria-label="Pre-Session Readiness" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">Readiness Check</h3>
                <M3Chip
                  size="sm"
                  tone={readiness.tone === 'ok' ? 'success' : readiness.tone === 'warn' ? 'warning' : 'error'}
                >
                  {readiness.label}
                </M3Chip>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['focused', 'calm', 'tired', 'tilted'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={selectedMood === m}
                    onClick={() => setSelectedMood(m)}
                    className={`m3-focus-ring rounded-full border px-2.5 py-1 text-xs font-semibold capitalize transition ${
                      selectedMood === m
                        ? 'border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]'
                        : 'border-[var(--md-sys-color-outline-variant)] text-[var(--md-sys-color-on-surface-variant)]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <p className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                {readiness.recommendation}
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={readinessNote}
                  onChange={(e) => setReadinessNote(e.target.value)}
                  placeholder="Optional pre-queue intention..."
                  aria-label="Readiness note"
                  className="min-w-0 flex-1 rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2.5 py-1 text-xs text-[var(--md-sys-color-on-surface)]"
                />
                <M3Button
                  size="sm"
                  variant="tonal"
                  onClick={() => {
                    void saveReadinessCheckin(selectedMood, readinessNote)
                      .then((saved) => {
                        setReadinessHistory((prev) => [saved, ...prev].slice(0, 15));
                        setReadinessNote('');
                      })
                      .catch(() => {});
                  }}
                >
                  Log Check
                </M3Button>
              </div>
              {baselineDrifts.length > 0 && (
                <div className="rounded-[10px] border border-[var(--md-ext-warning)]/45 bg-[var(--md-ext-warning-container)]/35 px-2.5 py-1.5 text-xs text-[var(--md-sys-color-on-surface)]">
                  <strong>Baseline Drift:</strong> {baselineDrifts[0]!.message}
                </div>
              )}
            </M3Card>

            <M3Card variant="hero" as="section" aria-label="Lessons Deck" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">Lessons Deck</h3>
                <M3Chip size="sm" tone={dueCount > 0 ? 'primary' : 'plain'} className="num">
                  {dueCount} due · {roleLessons.length} total
                </M3Chip>
              </div>
              {dueCard ? (
                <div className="space-y-2 rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-low)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="m3-title-s text-[var(--md-sys-color-on-surface)]">{dueCard.title}</span>
                    <span className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                      Box {dueCard.boxNum}/5
                    </span>
                  </div>
                  <p className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">{dueCard.content}</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <M3Button
                      size="sm"
                      variant="tonal"
                      onClick={() => {
                        void reviewLessonCard(dueCard.id, true)
                          .then((updated) =>
                            setLessonCards((prev) =>
                              prev.map((c) => (c.id === updated.id ? updated : c))
                            )
                          )
                          .catch(() => {});
                      }}
                    >
                      Remembered
                    </M3Button>
                    <M3Button
                      size="sm"
                      variant="outlined"
                      onClick={() => {
                        void reviewLessonCard(dueCard.id, false)
                          .then((updated) =>
                            setLessonCards((prev) =>
                              prev.map((c) => (c.id === updated.id ? updated : c))
                            )
                          )
                          .catch(() => {});
                      }}
                    >
                      Reset Box
                    </M3Button>
                    <M3Button
                      size="sm"
                      variant="text"
                      onClick={() => {
                        void deleteLessonCard(dueCard.id)
                          .then(() =>
                            setLessonCards((prev) => prev.filter((c) => c.id !== dueCard.id))
                          )
                          .catch(() => {});
                      }}
                    >
                      Delete
                    </M3Button>
                  </div>
                </div>
              ) : (
                <p className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                  Promote mistakes from Post-Game Puzzles or add a spaced-repetition cue below.
                </p>
              )}
              <div className="grid gap-1.5 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  value={newLessonTitle}
                  onChange={(e) => setNewLessonTitle(e.target.value)}
                  placeholder="Lesson title..."
                  aria-label="New lesson title"
                  className="min-w-0 rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  value={newLessonContent}
                  onChange={(e) => setNewLessonContent(e.target.value)}
                  placeholder="Concrete trigger/fix..."
                  aria-label="New lesson detail"
                  className="min-w-0 rounded-[8px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-2 py-1 text-xs"
                />
                <M3Button
                  size="sm"
                  variant="outlined"
                  disabled={!newLessonTitle.trim() || !newLessonContent.trim()}
                  onClick={() => {
                    void upsertLessonCard({
                      role,
                      title: newLessonTitle,
                      content: newLessonContent,
                      source: 'manual',
                    })
                      .then((saved) => {
                        setLessonCards((prev) => [saved, ...prev.filter((c) => c.id !== saved.id)]);
                        setNewLessonTitle('');
                        setNewLessonContent('');
                      })
                      .catch(() => {});
                  }}
                >
                  Add
                </M3Button>
              </div>
            </M3Card>

            <M3Card variant="hero" as="section" aria-label="Weekly Review Digest" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">Weekly Digest</h3>
                <M3Chip size="sm" tone="plain" className="num">
                  {weeklyDigest.wins}W/{weeklyDigest.totalGames - weeklyDigest.wins}L · {weeklyDigest.winRatePct}%
                </M3Chip>
              </div>
              <div className="space-y-1 text-xs text-[var(--md-sys-color-on-surface-variant)]">
                <div>
                  Top focus pattern:{' '}
                  <strong className="text-[var(--md-sys-color-on-surface)]">
                    {weeklyDigest.topMistakeLabel}
                  </strong>
                </div>
                <div>
                  Avg CS pace: <strong className="num text-[var(--md-sys-color-on-surface)]">{weeklyDigest.avgCsPerMin}/min</strong>
                  {weeklyDigest.puzzleAccuracyPct !== null && (
                    <>
                      {' '}· Puzzle accuracy:{' '}
                      <strong className="num text-[var(--md-sys-color-primary)]">
                        {weeklyDigest.puzzleAccuracyPct}%
                      </strong>
                    </>
                  )}
                </div>
              </div>
              <div className="rounded-[12px] border border-[var(--md-sys-color-primary)]/35 bg-[var(--md-sys-color-primary-container)]/35 p-2.5">
                <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
                  Practice Tool Drill: {weeklyDigest.practiceDrillTitle}
                </div>
                <p className="m3-body-s mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                  {weeklyDigest.practiceDrillSummary}
                </p>
              </div>
            </M3Card>
          </div>
        );
      })()}

      {/* Benchmarks KPI Matrix */}
      <M3Card variant="hero" as="section" aria-label="KPI benchmark matrix" className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">
              {isAdc ? 'ADC' : 'Jungle'} KPIs vs {roleTierTitle} Benchmark
            </h3>
            <p className="m3-body-s mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
              You = rolling average of last {roleMatchCount} {roleNoun} games · Recent Trend =
              recency-weighted average (EWM) &amp; typical middle-50% range (IQR)
            </p>
          </div>
          {isAdc ? (
            adcEvaluation.isProvisional && (
              <M3Chip size="sm" tone="warning" icon={<AlertTriangle className="h-3.5 w-3.5" />}>
                Provisional Benchmarks
              </M3Chip>
            )
          ) : (
            <M3Chip size="sm" tone="plain" className="num">
              {jungleBench.csPerMin} CS/m · {jungleBench.objectiveSharePct}% obj target
            </M3Chip>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-separate border-spacing-y-0.5 text-left">
            <thead>
              <tr className="m3-label-m uppercase tracking-wide text-[var(--md-sys-color-outline)]">
                <th className="px-2.5 pb-1 font-semibold">Metric</th>
                <th className="px-2.5 pb-1 font-semibold">You</th>
                <th
                  className="px-2.5 pb-1 font-semibold"
                  title="EWM = Exponentially Weighted Moving average (weights your newest games higher). IQR = middle 50% range (25th to 75th percentile)."
                >
                  Recent Trend
                </th>
                <th className="px-2.5 pb-1 font-semibold">Target</th>
                <th className="w-[22%] px-2.5 pb-1 font-semibold">Progress</th>
                <th className="px-2.5 pb-1 text-right font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {matrixRows.map((row) => {
                const status = STATUS_CHIP[row.status];
                const unmeasured = row.sampleN === 0;
                return (
                  <tr key={row.metric} className="group">
                    <td className="m3-title-s rounded-l-[12px] px-2.5 py-2 text-[var(--md-sys-color-on-surface)] group-hover:bg-[var(--md-sys-color-surface-container-high)]">
                      {row.label}
                      <div className="m3-label-m m3-faint font-normal">{row.gapText}</div>
                    </td>
                    <td className="m3-title-m num px-2.5 py-2 whitespace-nowrap text-[var(--md-sys-color-on-surface)] group-hover:bg-[var(--md-sys-color-surface-container-high)]">
                      {unmeasured ? '—' : row.currentValue}
                      {!unmeasured && (
                        <span className="m3-label-m ml-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                          {row.unit}
                        </span>
                      )}
                    </td>
                    <td
                      title={
                        row.baseline
                          ? `Weighted recent average (EWM): ${row.baseline.shrunkBaseline}${row.unit}. Typical middle-50% range (IQR): ${row.baseline.p25}–${row.baseline.p75}${row.unit}.`
                          : 'Sync at least 2 ranked matches in this role to compute trend baseline.'
                      }
                      className="m3-label-m num px-2.5 py-2 whitespace-nowrap text-[var(--md-sys-color-on-surface-variant)] group-hover:bg-[var(--md-sys-color-surface-container-high)]"
                    >
                      {row.baseline ? (
                        <>
                          <span>
                            {row.baseline.shrunkBaseline}
                            {row.unit}
                          </span>
                          <div className="m3-faint">
                            Typical {row.baseline.p25}–{row.baseline.p75}
                          </div>
                        </>
                      ) : (
                        <span className="m3-faint">Needs 2+ games</span>
                      )}
                    </td>
                    <td className="m3-label-l num px-2.5 py-2 whitespace-nowrap text-[var(--md-sys-color-on-surface)] group-hover:bg-[var(--md-sys-color-surface-container-high)]">
                      {row.lowerIsBetter ? '≤' : '≥'} {row.targetValue}
                      {row.unit}
                    </td>
                    <td className="px-2.5 py-2 group-hover:bg-[var(--md-sys-color-surface-container-high)]">
                      <LinearProgress
                        pct={row.progressPct}
                        color={status.bar}
                        label={`${row.label} ${row.progressPct}% of target`}
                      />
                    </td>
                    <td className="rounded-r-[12px] px-2.5 py-2 text-right group-hover:bg-[var(--md-sys-color-surface-container-high)]">
                      <M3Chip size="sm" tone={unmeasured ? 'plain' : status.tone}>
                        {unmeasured ? 'No data' : status.label}
                      </M3Chip>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="m3-body-s border-t border-[var(--md-sys-color-outline-variant)]/60 pt-2.5 text-[var(--md-sys-color-outline)]">
          <strong className="font-semibold text-[var(--md-sys-color-on-surface-variant)]">
            Glossary:
          </strong>{' '}
          <strong>Recent Trend (EWM)</strong> weights your newest games more heavily than older ones ·{' '}
          <strong>Typical Range (IQR)</strong> shows your middle 50% of performances (25th–75th
          percentile).
        </p>
      </M3Card>

      {/* Stamina / Tilt & Confidence — role-isolated personal learning */}
      <PersonalLearningPanel
        snapshot={personalLearning}
        currentFocusGoalId={activeFocusGoalId}
        onAdoptFocusGoal={handleAdoptFocusGoal}
        activeRole={role}
        adcSnapshot={adcPersonalLearning}
      />

      {/* Focused 3-Slot Champion Pool Planner */}
      <M3Card variant="hero" as="section" aria-label="Champion Pool Planner" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">
              3-Slot Champion Pool Planner
            </h3>
            <p className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
              {champPoolPlan.summary}
            </p>
          </div>
          <M3Chip size="sm" tone="primary">
            {isAdc ? 'Bot / ADC Pool' : 'Jungle Pool'}
          </M3Chip>
        </div>
        <div className="grid gap-2.5 md:grid-cols-3">
          {champPoolPlan.slots.map((slot) => (
            <div
              key={slot.slot}
              className="rounded-[14px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-low)] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="m3-label-m font-bold uppercase tracking-wide text-[var(--md-sys-color-primary)]">
                  {slot.slot}
                </span>
                <M3Chip size="sm" tone="plain">
                  {slot.tier} · {slot.damageProfile.toUpperCase()}
                </M3Chip>
              </div>
              <div className="mt-2 flex items-center gap-2.5">
                <img
                  src={getChampionIconUrl(slot.championName, patchVersion)}
                  alt=""
                  className="h-8 w-8 rounded-[8px]"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
                <div className="min-w-0">
                  <div className="m3-title-s truncate text-[var(--md-sys-color-on-surface)]">
                    {slot.championName}
                  </div>
                  <div className="m3-label-m num text-[var(--md-sys-color-on-surface-variant)]">
                    {slot.winRatePct !== null
                      ? `${slot.winRatePct}% WR (${slot.games}g)`
                      : 'Meta recommendation'}
                  </div>
                </div>
              </div>
              <p className="m3-body-s mt-2 text-[var(--md-sys-color-on-surface-variant)]">
                {slot.rationale}
              </p>
            </div>
          ))}
        </div>
      </M3Card>

      {/* Goals & High-Elo Sampler */}
      <div className="grid gap-3 lg:grid-cols-2">
        <M3Card variant="hero" as="section" aria-label="Recommended focus goals" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">
              Recommended Next Focus Goals
            </h3>
            <M3Chip size="sm" tone="primary">{isAdc ? 'ADC' : 'Jungle'}</M3Chip>
          </div>
          {suggestedGoals.length > 0 ? (
            <div className="space-y-2">
              {suggestedGoals.map((sg) => {
                const pinned = existingIds.has(sg.id);
                return (
                  <M3ListItem
                    key={sg.id}
                    className="rounded-[16px] bg-[var(--md-sys-color-surface-container-high)] [&_.m3-list-item__title]:whitespace-normal [&_.m3-list-item__title]:leading-snug [&_.m3-list-item__title]:text-balance"
                    title={formatGoalTitle(sg.title)}
                    description={
                      <span className="num">
                        Now {sg.currentValue}
                        {sg.unit} → Target {sg.lowerIsBetter ? '≤' : '≥'} {sg.targetValue}
                        {sg.unit}
                      </span>
                    }
                    trailing={
                      <M3Button
                        size="sm"
                        variant={pinned ? 'text' : 'tonal'}
                        disabled={pinned}
                        onClick={() => void handlePinSuggested(sg)}
                      >
                        {pinned ? 'Pinned' : 'Pin Goal'}
                      </M3Button>
                    }
                  />
                );
              })}
            </div>
          ) : (
            <p className="m3-body-m text-[var(--md-ext-success)]">
              {roleMatchCount === 0
                ? `Sync ${roleNoun} games to get recommended goals.`
                : `All ${isAdc ? 'ADC' : 'Jungle'} KPIs meet ${roleTierTitle} benchmarks — consider raising your Target Division in Settings.`}
            </p>
          )}

          <div className="border-t border-[var(--md-sys-color-outline-variant)] pt-3">
            <M3Button
              size="sm"
              variant="text"
              onClick={() => setShowCustomGoalForm((v) => !v)}
              aria-expanded={showCustomGoalForm}
            >
              {showCustomGoalForm ? 'Hide Custom Goal Form' : '+ Add Custom Improvement Goal'}
            </M3Button>
            {showCustomGoalForm && (
              <form
                onSubmit={(e) => void handleAddCustomGoal(e)}
                className="mt-2.5 space-y-2"
                aria-label="Add custom improvement goal"
              >
                <div className="grid grid-cols-[1fr_96px] gap-2">
                  <select
                    aria-label="Custom goal metric"
                    value={effectiveMetric}
                    onChange={(e) => setCustomMetric(e.target.value as JungleKpiKey | AdcKpiKey)}
                    className="m3-body-m rounded-[12px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-3 py-2 text-[var(--md-sys-color-on-surface)] outline-none focus:border-[var(--md-sys-color-primary)]"
                  >
                    {metricOptions.map((o) => (
                      <option key={o.key} value={o.key} className="bg-zinc-900">
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.1"
                    aria-label="Custom goal target"
                    value={customTarget}
                    onChange={(e) => setCustomTarget(e.target.value)}
                    className="m3-body-m num rounded-[12px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-3 py-2 text-[var(--md-sys-color-on-surface)] outline-none focus:border-[var(--md-sys-color-primary)]"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    aria-label="Custom goal title"
                    placeholder="Optional custom goal title..."
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    className="m3-body-m min-w-0 flex-1 rounded-[12px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] px-3 py-2 text-[var(--md-sys-color-on-surface)] outline-none placeholder:text-[var(--md-sys-color-outline)] focus:border-[var(--md-sys-color-primary)]"
                  />
                  <M3Button type="submit" variant="filled">
                    Add
                  </M3Button>
                </div>
              </form>
            )}
          </div>
        </M3Card>

        <div className="space-y-3">
          <M3Card variant="hero" as="section" aria-label="Pinned climb goals">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">
                Your pinned {isAdc ? 'ADC' : 'Jungle'} goals ({roleGoals.length})
              </h3>
              {otherRoleGoalCount > 0 && (
                <span className="m3-label-m m3-faint">
                  +{otherRoleGoalCount} {isAdc ? 'Jungle' : 'ADC'} goal{otherRoleGoalCount === 1 ? '' : 's'} hidden
                </span>
              )}
            </div>
            {roleGoals.length === 0 ? (
              <p className="m3-body-m text-[var(--md-sys-color-on-surface-variant)]">
                Pin one of the recommended bottleneck goals or create your own on the left.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--md-sys-color-outline-variant)]">
                {roleGoals.map((goal) => {
                  const isAutoMet = isGoalAutoMet(goal);
                  const completed = goal.status === 'completed';
                  return (
                    <li key={goal.id} className="flex items-center justify-between gap-2 py-2.5">
                      <button
                        type="button"
                        aria-pressed={completed}
                        aria-disabled={isAutoMet ? true : undefined}
                        aria-describedby={isAutoMet ? `auto-met-${goal.id}` : undefined}
                        onClick={() => {
                          if (!isAutoMet) void handleToggleGoalStatus(goal);
                        }}
                        className={`m3-focus-ring flex min-w-0 items-center gap-2.5 rounded-[8px] text-left ${
                          isAutoMet ? 'cursor-default' : ''
                        }`}
                      >
                        <span
                          className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 ${
                            completed
                              ? 'border-[var(--md-ext-success)] bg-[var(--md-ext-success)]'
                              : 'border-[var(--md-sys-color-outline)]'
                          }`}
                        />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`m3-title-s text-balance leading-snug ${
                                completed
                                  ? 'text-[var(--md-sys-color-outline)] line-through'
                                  : 'text-[var(--md-sys-color-on-surface)]'
                              }`}
                            >
                              {formatGoalTitle(goal.title)}
                            </span>
                            <M3Chip size="sm" tone="plain">
                              {goalRole(goal) === 'bottom' ? 'ADC' : 'Jungle'}
                            </M3Chip>
                            {isAutoMet && (
                              <M3Chip id={`auto-met-${goal.id}`} size="sm" tone="success">
                                Auto-met
                              </M3Chip>
                            )}
                          </span>
                          <span className="m3-label-m num mt-0.5 block text-[var(--md-sys-color-on-surface-variant)]">
                            Now {goal.currentValue}
                            {goal.unit} · Target {goal.lowerIsBetter ? '≤' : '≥'} {goal.targetValue}
                            {goal.unit}
                          </span>
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        {onSetFocusGoal && (
                          <M3Button
                            size="sm"
                            variant={goal.isFocusGoal ? 'filled' : 'outlined'}
                            aria-pressed={Boolean(goal.isFocusGoal)}
                            onClick={() => void onSetFocusGoal(goal.id)}
                          >
                            {goal.isFocusGoal ? 'Match Focus' : 'Set as Match Focus'}
                          </M3Button>
                        )}
                        <button
                          type="button"
                          aria-label={`Delete goal ${goal.title}`}
                          onClick={() => void onDeleteGoal(goal.id)}
                          className="m3-icon-btn m3-icon-btn--danger m3-state"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </M3Card>

          <M3Card variant="hero" as="section" aria-label="High-Elo meta snapshot">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <button
                  type="button"
                  aria-expanded={showHighEloMeta}
                  onClick={() => setShowHighEloMeta((v) => !v)}
                  className="m3-focus-ring flex items-center gap-2 rounded-md text-left"
                >
                  <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">High-Elo Meta Snapshot</h3>
                  <M3Chip size="sm" tone="plain">
                    {showHighEloMeta ? 'Hide' : 'Show'}
                  </M3Chip>
                </button>
                <p className="m3-body-s mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                  Regional live pulse &amp; Champ Select tie-breaker. Builds, runes &amp; skill order come from verified Signed Patch Packs.
                </p>
              </div>
              <M3Button
                size="sm"
                variant="tonal"
                disabled={refreshingMeta}
                onClick={() => {
                  setShowHighEloMeta(true);
                  void handleRefreshMeta();
                }}
                icon={<RefreshCw className={`h-4 w-4 ${refreshingMeta ? 'animate-spin' : ''}`} />}
              >
                {refreshingMeta
                  ? 'Sampling...'
                  : canSyncLive
                    ? 'Sample Challenger'
                    : 'Refresh Sample'}
              </M3Button>
            </div>
            {metaError && (
              <p
                role="alert"
                className="m3-body-s mt-2 rounded-[12px] bg-[var(--md-sys-color-error-container)] px-3 py-1.5 text-[var(--md-sys-color-on-error-container)]"
              >
                {metaError}
              </p>
            )}
            {showHighEloMeta && (() => {
              const effectiveMetaRole: CoachedRole = metaRoleOverride ?? role;
              const roleStats = highEloMeta
                ? (effectiveMetaRole === 'bottom'
                    ? (highEloMeta.bottomChampions ?? [])
                    : highEloMeta.champions)
                : [];
              const sampleCount = highEloMeta?.sampleMatches ?? 0;
              const confidenceLabel =
                sampleCount >= 75 ? 'Solid' : sampleCount >= 25 ? 'Building' : 'Low sample';
              const confidenceTone: M3ChipTone =
                sampleCount >= 75 ? 'success' : sampleCount >= 25 ? 'primary' : 'warning';

              return (
                <div className="mt-3 space-y-3">
                  {highEloMeta ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                            Patch {highEloMeta.patch} ({highEloMeta.region}) · {sampleCount} sampled Challenger matches
                          </span>
                          <M3Chip size="sm" tone={confidenceTone} className="num">
                            {confidenceLabel}
                          </M3Chip>
                        </div>
                        <M3SegmentedButton<CoachedRole>
                          ariaLabel="High-Elo snapshot role"
                          size="sm"
                          value={effectiveMetaRole}
                          onChange={setMetaRoleOverride}
                          options={[
                            { value: 'jungle', label: 'Jungle' },
                            { value: 'bottom', label: 'ADC' },
                          ]}
                        />
                      </div>

                      {roleStats.length > 0 ? (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {roleStats.slice(0, 6).map((stat) => {
                            const jungleChamp = findJungleChampionById(stat.championId);
                            const adcChamp = findAdcChampionById(stat.championId);
                            const champLabel =
                              jungleChamp?.name ??
                              adcChamp?.name ??
                              formatChampionName(undefined, stat.championId);
                            const displayItemIds = [
                              ...(stat.topBootId ? [stat.topBootId] : []),
                              ...stat.topItemIds,
                            ].slice(0, 4);
                            const keystoneLabel = stat.topKeystoneId
                              ? getLiveRuneName(stat.topKeystoneId)
                              : undefined;
                            return (
                              <div
                                key={`${effectiveMetaRole}-${stat.championId}`}
                                className="flex items-center justify-between gap-2 rounded-[14px] bg-[var(--md-sys-color-surface-container-high)] px-3 py-2"
                              >
                                <div className="min-w-0">
                                  <div className="m3-title-s truncate text-[var(--md-sys-color-on-surface)]">
                                    {champLabel}{' '}
                                    <span className="num font-bold">{stat.winRate}%</span>{' '}
                                    <span className="num m3-body-s font-normal text-[var(--md-sys-color-on-surface-variant)]">
                                      ({stat.games}g)
                                    </span>
                                  </div>
                                  {keystoneLabel && (
                                    <div className="m3-body-s truncate text-[var(--md-sys-color-on-surface-variant)]">
                                      {keystoneLabel}
                                    </div>
                                  )}
                                </div>
                                {displayItemIds.length > 0 && (
                                  <div className="flex shrink-0 items-center gap-1">
                                    {displayItemIds.map((itemId) => {
                                      const itemName =
                                        resolveItemMetadata(itemId)?.name ??
                                        resolveAdcItem(itemId)?.name ??
                                        `Item ${itemId}`;
                                      return (
                                        <img
                                          key={itemId}
                                          src={getItemIconUrl(itemId, patchVersion)}
                                          alt={itemName}
                                          title={itemName}
                                          loading="lazy"
                                          className="h-6 w-6 rounded-md border border-[var(--md-sys-color-outline-variant)]/40 object-cover"
                                        />
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                          No {effectiveMetaRole === 'bottom' ? 'ADC' : 'Jungle'} champions sampled in this snapshot yet.
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="m3-body-m text-[var(--md-sys-color-on-surface-variant)]">
                      No high-elo meta snapshot cached yet for Patch {patchVersion}.
                    </p>
                  )}

                  {metaBaseline && metaBaseline.topJunglers.length > 0 && (
                    <div className="border-t border-[var(--md-sys-color-outline-variant)]/40 pt-2.5">
                      <div className="m3-label-m mb-1.5 text-[var(--md-sys-color-on-surface-variant)]">
                        Global Signed Baseline · Patch {metaBaseline.patch} ({metaBaseline.sampleMatches.toLocaleString()} matches)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {metaBaseline.topJunglers.map((entry) => (
                          <M3Chip key={entry.championId} size="sm" tone="plain" className="num">
                            {entry.championName} · {entry.tier} ({entry.winRate}% WR / {entry.pickRate}% PR)
                          </M3Chip>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </M3Card>
        </div>
      </div>
    </div>
  );
}
