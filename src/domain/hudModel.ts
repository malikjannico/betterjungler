import { formatClock } from './liveCoachEngine';
import type { SkillOrderAdvice } from './skillOrderEngine';
import type { AdcWinConditionPlan } from './adc/types';
import type {
  AdaptiveBuildPlan,
  AppThemeMode,
  ColorblindMode,
  HudLayoutPreset,
  HudWidgetMap,
  JungleRoute,
  MacroCue,
  ObjectiveWindow,
  SmiteTierStatus,
  WinConditionPlan,
} from '../types/coaching';
import type { GamePhase } from '../types/riot';

export function resolveThemeMode(theme?: AppThemeMode): 'dark' | 'high-contrast' | 'light' {
  if (theme === 'high-contrast' || theme === 'light' || theme === 'dark') {
    return theme;
  }
  if (
    theme === 'system' &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}

export function applyAppearancePreferencesToDocument(opts: {
  theme?: AppThemeMode;
  colorblindMode?: ColorblindMode;
  textScalePct?: number;
  forceDarkForHud?: boolean;
}): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  let resolved = resolveThemeMode(opts.theme);
  if (opts.forceDarkForHud && resolved === 'light') {
    resolved = 'dark';
  }
  root.setAttribute('data-theme', resolved);
  const cb = opts.colorblindMode && opts.colorblindMode !== 'none' ? opts.colorblindMode : 'none';
  if (cb === 'none') {
    root.removeAttribute('data-colorblind');
  } else {
    root.setAttribute('data-colorblind', cb);
  }
  const scalePct = Math.max(90, Math.min(130, Number(opts.textScalePct ?? 100) || 100));
  root.style.setProperty('--bj-text-scale', String(scalePct / 100));
}

export const HUD_LAYOUT_PRESETS: Record<HudLayoutPreset, HudWidgetMap> = {
  minimap_cluster: {
    objectives: { enabled: true, xPct: 69, yPct: 79 },
    build: { enabled: true, xPct: 69, yPct: 89 },
    cs: { enabled: true, xPct: 69, yPct: 71.5 },
    skillOrder: { enabled: true, xPct: 42.5, yPct: 75.5 },
    gamePlan: { enabled: true, xPct: 1.5, yPct: 14 },
    cue: { enabled: true, xPct: 35, yPct: 4.5 },
  },
  left_stack: {
    objectives: { enabled: true, xPct: 1.5, yPct: 22 },
    build: { enabled: true, xPct: 1.5, yPct: 34 },
    cs: { enabled: true, xPct: 1.5, yPct: 44 },
    skillOrder: { enabled: true, xPct: 42.5, yPct: 75.5 },
    gamePlan: { enabled: true, xPct: 1.5, yPct: 11 },
    cue: { enabled: true, xPct: 35, yPct: 4.5 },
  },
  minimal: {
    objectives: { enabled: true, xPct: 69, yPct: 79 },
    build: { enabled: false, xPct: 69, yPct: 89 },
    cs: { enabled: true, xPct: 69, yPct: 71.5 },
    skillOrder: { enabled: false, xPct: 42.5, yPct: 75.5 },
    gamePlan: { enabled: false, xPct: 1.5, yPct: 14 },
    cue: { enabled: true, xPct: 35, yPct: 4.5 },
  },
  focus: {
    objectives: { enabled: true, xPct: 69, yPct: 79 },
    build: { enabled: false, xPct: 69, yPct: 89 },
    cs: { enabled: false, xPct: 69, yPct: 71.5 },
    skillOrder: { enabled: false, xPct: 42.5, yPct: 75.5 },
    gamePlan: { enabled: false, xPct: 1.5, yPct: 14 },
    cue: { enabled: true, xPct: 35, yPct: 4.5 },
  },
  glance: {
    objectives: { enabled: true, xPct: 69, yPct: 79 },
    build: { enabled: true, xPct: 69, yPct: 89 },
    cs: { enabled: true, xPct: 69, yPct: 71.5 },
    skillOrder: { enabled: false, xPct: 42.5, yPct: 75.5 },
    gamePlan: { enabled: false, xPct: 1.5, yPct: 14 },
    cue: { enabled: false, xPct: 35, yPct: 4.5 },
  },
};

export interface OffRoleLiveFundamentals {
  csPerMin: number;
  currentCs: number;
  plateRemainingSec: number | null;
  currentGold: number | null;
  objectiveSummary: string;
}

export type ObjectiveBadgeKind =
  | 'scuttle'
  | 'dragon'
  | 'baron'
  | 'grubs'
  | 'herald'
  | 'objective';

export interface HudStatusChip {
  dotTone: 'idle' | 'active' | 'urgent';
  label: string;
  hotkey: string;
  isOffRole?: boolean;
  activeRole?: 'jungle' | 'bottom' | 'off_role';
}

export interface HudRouteCard {
  title: string;
  campsLine: string;
  timeWindow: string;
}

export interface HudObjectiveCard {
  kind: ObjectiveBadgeKind;
  name: string;
  shortName: string;
  timerText: string;
  isLive: boolean;
  isPrep: boolean;
  urgencyPct: number;
  actionChip: string;
  secondary?: {
    kind: ObjectiveBadgeKind;
    name: string;
    shortName: string;
    timerText: string;
    isLive: boolean;
  };
}

export interface HudBuyCard {
  itemId: number;
  itemName: string;
  goldStatusText: string;
  affordableNow: boolean;
  trinketName: string;
}

export interface HudCueCard {
  title: string;
  detail: string;
  urgent: boolean;
}

export interface HudCsCard {
  currentCs: number;
  csPerMin: number;
  targetCsPerMin: number;
  deltaPerMin: number;
  status: 'ahead' | 'on_track' | 'behind';
  targetLabel: string;
}

export interface HudGamePlanCard {
  phaseTitle: string;
  phaseWindow: string;
  planSummary: string;
  powerSpikeLabel: string;
  smiteBadge?: string;
  focusGoalTitle?: string | null;
}

export interface HudEnemyGankWindow {
  label: string;
  windowText: string;
  enemyJungler: string;
  urgent: boolean;
}

export interface HudCardModel {
  statusChip: HudStatusChip;
  routeCard: HudRouteCard | null;
  objectiveCard: HudObjectiveCard | null;
  buyCard: HudBuyCard | null;
  csCard: HudCsCard | null;
  skillOrderCard: SkillOrderAdvice | null;
  gamePlanCard: HudGamePlanCard | null;
  cueCard: HudCueCard | null;
  enemyGankWindow?: HudEnemyGankWindow | null;
  offRoleFundamentals?: OffRoleLiveFundamentals | null;
  focusGoalTitle?: string | null;
  focusGoalFaded?: boolean;
  isUrgent: boolean;
}

export interface DeriveHudCardsInput {
  phase: GamePhase;
  gameTime: number;
  objectives: ObjectiveWindow[];
  buildPlan: AdaptiveBuildPlan | null;
  topCue: MacroCue | null;
  openingRoute: JungleRoute | null;
  hotkey: string;
  isOffRole?: boolean;
  activeRole?: 'jungle' | 'bottom' | 'off_role';
  creepScore?: number;
  currentGold?: number;
  targetCsPerMin?: number;
  targetDivisionLabel?: string;
  skillOrder?: SkillOrderAdvice | null;
  winPlan?: WinConditionPlan | null;
  adcWinPlan?: AdcWinConditionPlan | null;
  smiteStatus?: SmiteTierStatus | null;
  focusGoalTitle?: string | null;
  focusGoalHitsStreak?: number;
  hudFocusFadeStreak?: number;
  showAdaptiveBuilds?: boolean;
  riotStrictHudMode?: boolean;
}

function inferObjectiveBadgeKind(obj: ObjectiveWindow): ObjectiveBadgeKind {
  const hay = `${obj.id} ${obj.name}`.toLowerCase();
  if (hay.includes('scuttle') || hay.includes('scuttler')) return 'scuttle';
  if (hay.includes('baron') || hay.includes('nashor')) return 'baron';
  if (hay.includes('grub')) return 'grubs';
  if (hay.includes('herald')) return 'herald';
  if (hay.includes('dragon') || hay.includes('drake')) return 'dragon';
  return 'objective';
}

function toShortObjectiveName(kind: ObjectiveBadgeKind): string {
  switch (kind) {
    case 'scuttle':
      return 'SCT';
    case 'dragon':
      return 'DRG';
    case 'baron':
      return 'BRN';
    case 'grubs':
      return 'GRB';
    case 'herald':
      return 'HLD';
    case 'objective':
      return 'OBJ';
  }
}

function toShortActionChip(obj: ObjectiveWindow): string {
  if (obj.status === 'live') return 'LIVE WINDOW';
  if (obj.status === 'prep_vision') return 'VISION WINDOW';
  if (obj.secondsRemaining <= 90) return 'SETUP WINDOW';
  return 'TRACK SPAWN';
}

function computeUrgencyPct(obj: ObjectiveWindow): number {
  if (obj.status === 'live') return 100;
  const maxWindow = 90;
  const clamped = Math.max(0, Math.min(maxWindow, obj.secondsRemaining));
  return Math.round(((maxWindow - clamped) / maxWindow) * 100);
}

function buildGamePlanCard(
  role: 'jungle' | 'bottom',
  gameTime: number,
  adcWinPlan: AdcWinConditionPlan | null | undefined,
  winPlan: WinConditionPlan | null | undefined,
  openingRoute: JungleRoute | null,
  smiteStatus: SmiteTierStatus | null | undefined
): HudGamePlanCard | null {
  if (role === 'bottom' && adcWinPlan) {
    const activePhase =
      adcWinPlan.macroPhases.find(
        (p) => gameTime >= p.startSec && (p.endSec === null || gameTime < p.endSec)
      ) ?? adcWinPlan.macroPhases[0];
    const nextSpike =
      gameTime < 900
        ? adcWinPlan.powerSpikes[0]
        : gameTime < 1500
          ? (adcWinPlan.powerSpikes[1] ?? adcWinPlan.powerSpikes[0])
          : (adcWinPlan.powerSpikes[2] ?? adcWinPlan.powerSpikes[1] ?? adcWinPlan.powerSpikes[0]);

    const isLv2Window = gameTime < 240;
    return {
      phaseTitle: isLv2Window ? 'Level-2 Plan' : (activePhase?.label ?? 'Macro Phase'),
      phaseWindow: isLv2Window ? '0:30–4:00' : (activePhase?.timeWindow ?? ''),
      planSummary: isLv2Window
        ? adcWinPlan.wavePlan.level2Rule
        : (activePhase?.actions[0] ?? activePhase?.focus ?? adcWinPlan.laneGamePlan),
      powerSpikeLabel: nextSpike ? `${nextSpike.label}: ${nextSpike.note}` : '1-Item Spike',
    };
  }

  if (role === 'jungle' && (winPlan || openingRoute)) {
    const smiteBadge = smiteStatus ? `Smite ${smiteStatus.damage}` : undefined;
    if (gameTime < 120 && openingRoute) {
      return {
        phaseTitle: 'Lv2 / Opening Clear',
        phaseWindow: openingRoute.timeWindow,
        planSummary: `${openingRoute.descriptor} — Strong ${winPlan?.strongSide.toUpperCase() ?? 'Side'}`,
        powerSpikeLabel: winPlan?.phasePlaybook.early ?? openingRoute.summary,
        smiteBadge,
      };
    }
    if (winPlan) {
      const isLate = gameTime >= 1200;
      const isMid = gameTime >= 840 && !isLate;
      return {
        phaseTitle: isLate ? 'Late · Baron / Soul' : isMid ? 'Mid · Objectives' : 'Early · Clear & Gank',
        phaseWindow: isLate ? '20:00+' : isMid ? '14:00–20:00' : '1:55–14:00',
        planSummary: isLate
          ? winPlan.phasePlaybook.late
          : isMid
            ? winPlan.phasePlaybook.mid
            : winPlan.phasePlaybook.early,
        powerSpikeLabel: `Strong ${winPlan.strongSide.toUpperCase()} · Deny: ${winPlan.enemyWinConditionToDeny}`,
        smiteBadge,
      };
    }
  }

  return null;
}

function condenseCueDetail(raw: string): string {
  const firstClause = raw.split(/[.;]/)[0]?.trim() ?? raw.trim();
  if (firstClause.length <= 78) return firstClause;
  return `${firstClause.slice(0, 75).trimEnd()}...`;
}

/**
 * Pure transformer driving the modular transparent In-Game HUD widgets.
 */
export function deriveHudCards(input: DeriveHudCardsInput): HudCardModel {
  const primaryObj = input.objectives[0] ?? null;
  const secondaryObj = input.objectives[1] ?? null;
  const isUrgent =
    primaryObj?.status === 'live' || primaryObj?.status === 'prep_vision';

  const effectiveRole: 'jungle' | 'bottom' | 'off_role' =
    input.activeRole ?? (input.isOffRole ? 'off_role' : 'jungle');
  const isOffRole = effectiveRole === 'off_role';
  const showAdaptiveBuilds = input.showAdaptiveBuilds !== false;
  const riotStrictHudMode = Boolean(input.riotStrictHudMode);
  const focusGoalTitle = input.focusGoalTitle?.trim() || null;
  const fadeThreshold = Math.max(0, input.hudFocusFadeStreak ?? 0);
  const focusGoalFaded = Boolean(
    focusGoalTitle && fadeThreshold > 0 && (input.focusGoalHitsStreak ?? 0) >= fadeThreshold
  );

  const statusChip: HudStatusChip = {
    dotTone: isUrgent
      ? 'urgent'
      : input.phase === 'in_game' || input.phase === 'loading'
        ? 'active'
        : 'idle',
    label:
      input.phase === 'in_game' && input.gameTime > 0
        ? `LIVE ${formatClock(input.gameTime)}`
        : input.phase === 'loading'
          ? 'LOADING MATCH'
          : input.phase === 'champ_select'
            ? 'CHAMP SELECT'
            : 'HUD armed · appears in game',
    hotkey: input.hotkey,
    isOffRole,
    activeRole: effectiveRole,
  };

  const showOpeningRoute =
    effectiveRole === 'jungle' &&
    Boolean(input.openingRoute) &&
    (input.phase === 'loading' || (input.phase === 'in_game' && input.gameTime < 90));

  const routeCard: HudRouteCard | null =
    showOpeningRoute && input.openingRoute
      ? {
          title: input.openingRoute.descriptor,
          campsLine: input.openingRoute.steps.map((s) => s.campName).join(' → '),
          timeWindow: input.openingRoute.timeWindow,
        }
      : null;

  const primaryKind = primaryObj ? inferObjectiveBadgeKind(primaryObj) : null;
  const secondaryKind = secondaryObj ? inferObjectiveBadgeKind(secondaryObj) : null;

  const objectiveCard: HudObjectiveCard | null =
    !showOpeningRoute && input.phase === 'in_game' && primaryObj && primaryKind
      ? {
          kind: primaryKind,
          name: primaryObj.name,
          shortName: toShortObjectiveName(primaryKind),
          timerText:
            primaryObj.status === 'live'
              ? 'LIVE'
              : formatClock(primaryObj.secondsRemaining),
          isLive: primaryObj.status === 'live',
          isPrep: primaryObj.status === 'prep_vision',
          urgencyPct: computeUrgencyPct(primaryObj),
          actionChip: toShortActionChip(primaryObj),
          secondary:
            secondaryObj && secondaryKind
              ? {
                  kind: secondaryKind,
                  name: secondaryObj.name,
                  shortName: toShortObjectiveName(secondaryKind),
                  timerText:
                    secondaryObj.status === 'live'
                      ? 'LIVE'
                      : formatClock(secondaryObj.secondsRemaining),
                  isLive: secondaryObj.status === 'live',
                }
              : undefined,
        }
      : null;

  const buyCard: HudBuyCard | null =
    showAdaptiveBuilds &&
    !isOffRole &&
    !showOpeningRoute &&
    input.phase === 'in_game' &&
    input.buildPlan &&
    !input.buildPlan.isFullBuild &&
    input.buildPlan.nextItem
      ? {
          itemId: input.buildPlan.nextItem.item.id,
          itemName: input.buildPlan.nextItem.item.name,
          goldStatusText: input.buildPlan.nextItem.affordableNow
            ? 'READY'
            : `−${input.buildPlan.nextItem.goldNeeded}g`,
          affordableNow: input.buildPlan.nextItem.affordableNow,
          trinketName: input.buildPlan.trinketAdvice.item.name,
        }
      : null;

  const hasCsInput = typeof input.creepScore === 'number' && input.phase === 'in_game';
  const targetCsPerMin =
    input.targetCsPerMin ?? (effectiveRole === 'bottom' ? 7.2 : 6.2);
  let csCard: HudCsCard | null = null;
  if (!isOffRole && hasCsInput) {
    const minutes = input.gameTime / 60;
    const csPerMin = minutes >= 0.5 ? Math.round(((input.creepScore ?? 0) / minutes) * 10) / 10 : 0;
    const deltaPerMin = Math.round((csPerMin - targetCsPerMin) * 10) / 10;
    const status: HudCsCard['status'] =
      minutes < 1.5
        ? 'on_track'
        : deltaPerMin >= 0.3
          ? 'ahead'
          : deltaPerMin <= -0.6
            ? 'behind'
            : 'on_track';
    csCard = {
      currentCs: input.creepScore ?? 0,
      csPerMin,
      targetCsPerMin,
      deltaPerMin,
      status,
      targetLabel: input.targetDivisionLabel ?? 'Target',
    };
  }

  const skillOrderCard: SkillOrderAdvice | null =
    !isOffRole && input.phase === 'in_game' ? (input.skillOrder ?? null) : null;

  const rawGamePlan =
    !isOffRole && (input.phase === 'in_game' || input.phase === 'loading')
      ? buildGamePlanCard(
          effectiveRole === 'bottom' ? 'bottom' : 'jungle',
          input.gameTime,
          input.adcWinPlan,
          input.winPlan,
          input.openingRoute,
          input.smiteStatus
        )
      : null;
  const gamePlanCard: HudGamePlanCard | null =
    !riotStrictHudMode && rawGamePlan ? { ...rawGamePlan, focusGoalTitle } : null;

  const cueCard: HudCueCard | null =
    !riotStrictHudMode &&
    !isOffRole &&
    input.phase === 'in_game' &&
    input.topCue &&
    (input.topCue.priority === 'urgent' || input.topCue.priority === 'high')
      ? {
          title: input.topCue.title,
          detail: condenseCueDetail(input.topCue.detail),
          urgent: input.topCue.priority === 'urgent',
        }
      : null;

  const offRoleFundamentals: OffRoleLiveFundamentals | null =
    isOffRole && input.phase === 'in_game'
      ? {
          csPerMin:
            input.gameTime >= 30
              ? Math.round(((input.creepScore ?? 0) / Math.max(0.5, input.gameTime / 60)) * 10) / 10
              : 0,
          currentCs: input.creepScore ?? 0,
          plateRemainingSec:
            input.gameTime >= 60 && input.gameTime < 840 ? Math.max(0, Math.round(840 - input.gameTime)) : null,
          currentGold:
            typeof input.currentGold === 'number' && Number.isFinite(input.currentGold)
              ? Math.floor(input.currentGold)
              : null,
          objectiveSummary: primaryObj
            ? `${primaryObj.name} ${primaryObj.status === 'live' ? 'LIVE' : `in ${formatClock(primaryObj.secondsRemaining)}`}`
            : 'Tracking global spawns',
        }
      : null;

  // Compliant public-timing early gank window derived strictly from game clock + enemy jungler archetype
  let enemyGankWindow: HudEnemyGankWindow | null = null;
  if (
    !riotStrictHudMode &&
    input.phase === 'in_game' &&
    input.gameTime >= 85 &&
    input.gameTime <= 240 &&
    !isOffRole
  ) {
    if (effectiveRole === 'bottom' && input.adcWinPlan?.enemyJunglerThreat) {
      const threat = input.adcWinPlan.enemyJunglerThreat;
      const isThreeCamp = threat.threatLevel === 'high';
      enemyGankWindow = {
        label: 'Expected Enemy Gank Window',
        windowText: isThreeCamp ? '2:15–2:45' : '2:45–3:15',
        enemyJungler: threat.enemyJunglerName,
        urgent: isThreeCamp
          ? input.gameTime >= 120 && input.gameTime <= 175
          : input.gameTime >= 155 && input.gameTime <= 205,
      };
    } else if (effectiveRole === 'jungle' && input.winPlan?.enemyJunglePlaybook) {
      const playbook = input.winPlan.enemyJunglePlaybook;
      const isThreeCamp = playbook.invadeRisk === 'high';
      enemyGankWindow = {
        label: 'Expected Enemy Gank Window',
        windowText: isThreeCamp ? '2:15–2:45' : '2:45–3:15',
        enemyJungler: playbook.enemyChampionName,
        urgent: isThreeCamp
          ? input.gameTime >= 120 && input.gameTime <= 175
          : input.gameTime >= 155 && input.gameTime <= 205,
      };
    }
  }

  return {
    statusChip,
    routeCard,
    objectiveCard,
    buyCard,
    csCard,
    skillOrderCard,
    gamePlanCard,
    cueCard,
    enemyGankWindow,
    offRoleFundamentals,
    focusGoalTitle,
    focusGoalFaded,
    isUrgent,
  };
}
