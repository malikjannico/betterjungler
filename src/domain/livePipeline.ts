import { findAdcChampionByName } from '../data/adcKnowledgePack';
import { findChampionIdByName, findJungleChampionByName } from '../data/jungleKnowledgePack';
import type {
  AdaptiveBuildPlan,
  MacroCue,
  ObjectiveTimingsConfig,
  ObjectiveWindow,
  PersonalLearningSnapshot,
  SmiteThresholdsConfig,
  SmiteTierStatus,
  WinConditionPlan,
} from '../types/coaching';
import type { GamePhase, LaneRole, LiveGameData, MapSide } from '../types/riot';
import { resolveAdcBenchmark } from './adc/adcBenchmarks';
import { generateAdcGamePlan } from './adc/adcGamePlanEngine';
import { computeAdcAdaptiveBuild, computeAdcMacroGuidance } from './adc/adcLiveEngine';
import type { AdcBenchmarkOverrides, AdcPersonalLearningSnapshot } from './adc/adcReviewTypes';
import type { AdcWinConditionPlan } from './adc/types';
import { DIVISION_BENCHMARKS, parseTargetTier } from './climbLadderEngine';
import { deriveHudCards, type HudCardModel } from './hudModel';
import {
  computeAdaptiveBuild,
  computeMacroGuidance,
  computeObjectiveWindows,
  computeSmiteProgression,
  resolveSelfPlayer,
} from './liveCoachEngine';
import { computeSkillOrderAdvice, type SkillOrderAdvice } from './skillOrderEngine';
import { generateWinConditionPlan } from './winConditionEngine';

export interface LivePipelineInput {
  phase: GamePhase;
  liveGame: LiveGameData | null;
  playedRole: 'jungle' | 'bottom' | 'off_role';
  mapSide: MapSide | null;
  allyRoles?: Partial<Record<LaneRole, number>>;
  enemyRoles?: Partial<Record<LaneRole, number>>;
  existingWinPlan?: WinConditionPlan | null;
  existingAdcPlan?: AdcWinConditionPlan | null;
  existingBuildPlan?: AdaptiveBuildPlan | null;
  existingSkillOrder?: SkillOrderAdvice | null;
  personalLearning?: PersonalLearningSnapshot | null;
  adcPersonalLearning?: AdcPersonalLearningSnapshot | null;
  objectiveTimings?: ObjectiveTimingsConfig | null;
  smiteThresholds?: SmiteThresholdsConfig | null;
  roleBenchmarks?: AdcBenchmarkOverrides | null;
  targetDivision?: string;
  hotkey: string;
  focusGoalTitle?: string | null;
  focusGoalHitsStreak?: number;
  hudFocusFadeStreak?: number;
  showAdaptiveBuilds?: boolean;
  riotStrictHudMode?: boolean;
  overrideCue?: MacroCue | null;
}

export interface SlowLivePlans {
  signature: string;
  winPlan: WinConditionPlan | null;
  adcWinPlan: AdcWinConditionPlan | null;
}

/**
 * Computes a structural key covering only draft/team/map composition fields so expensive
 * pre-game/role plans (`winPlan` / `adcWinPlan`) only recompute when roster changes,
 * never on 1 Hz game-time ticks.
 */
export function computeSlowPlanSignature(input: {
  phase: LivePipelineInput['phase'];
  playedRole: LivePipelineInput['playedRole'];
  mapSide: MapSide | null;
  liveGame: LiveGameData | null;
  allyRoles?: Partial<Record<LaneRole, number>>;
  enemyRoles?: Partial<Record<LaneRole, number>>;
}): string {
  const playersKey = input.liveGame
    ? input.liveGame.allPlayers.map((p) => `${p.team}:${p.championName}:${p.position}`).join('|')
    : '';
  const allyKey = input.allyRoles
    ? Object.entries(input.allyRoles)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v ?? 0}`)
        .join(',')
    : '';
  const enemyKey = input.enemyRoles
    ? Object.entries(input.enemyRoles)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v ?? 0}`)
        .join(',')
    : '';
  return `${input.phase}|${input.playedRole}|${input.mapSide ?? 'auto'}|${allyKey}|${enemyKey}|${playersKey}`;
}

/** Slow structural derivation: runs only when champion/team/role/map signature changes. */
export function deriveSlowLivePlans(input: {
  phase: LivePipelineInput['phase'];
  playedRole: LivePipelineInput['playedRole'];
  mapSide: MapSide | null;
  liveGame: LiveGameData | null;
  allyRoles?: Partial<Record<LaneRole, number>>;
  enemyRoles?: Partial<Record<LaneRole, number>>;
}): SlowLivePlans {
  const signature = computeSlowPlanSignature(input);
  const liveGame = input.liveGame;
  const selfPlayer = liveGame ? resolveSelfPlayer(liveGame) : null;
  const effectiveMapSide: MapSide =
    input.mapSide ?? (selfPlayer?.team === 'CHAOS' ? 'red' : 'blue');

  let winPlan: WinConditionPlan | null = null;
  let adcWinPlan: AdcWinConditionPlan | null = null;

  if (
    liveGame &&
    selfPlayer &&
    (input.phase === 'loading' || input.phase === 'in_game')
  ) {
    const liveRoles = extractLiveRoleMapsFromGame(liveGame, selfPlayer.team);
    const allyRoles =
      input.allyRoles && Object.keys(input.allyRoles).length > 0
        ? input.allyRoles
        : liveRoles.allyRoles;
    const enemyRoles =
      input.enemyRoles && Object.keys(input.enemyRoles).length > 0
        ? input.enemyRoles
        : liveRoles.enemyRoles;

    if (input.playedRole === 'jungle') {
      const champId = findChampionIdByName(selfPlayer.championName) ?? 0;
      if (champId > 0 && (Object.keys(allyRoles).length > 0 || Object.keys(enemyRoles).length > 0)) {
        winPlan = generateWinConditionPlan({
          allyRoles,
          enemyRoles,
          playerChampionId: champId,
          mapSide: effectiveMapSide,
        });
      }
    } else if (input.playedRole === 'bottom') {
      const adcId = findAdcChampionByName(selfPlayer.championName)?.championId ?? 0;
      if (adcId > 0) {
        adcWinPlan = generateAdcGamePlan({
          allyRoles,
          enemyRoles,
          playerChampionId: adcId,
          mapSide: effectiveMapSide,
        });
      }
    }
  }

  return { signature, winPlan, adcWinPlan };
}

export interface LiveCoachingPipelineOutput {
  playedRole: 'jungle' | 'bottom' | 'off_role';
  isJungleRole: boolean;
  objectives: ObjectiveWindow[];
  winPlan: WinConditionPlan | null;
  adcWinPlan: AdcWinConditionPlan | null;
  buildPlan: AdaptiveBuildPlan | null;
  macroCues: MacroCue[];
  skillOrder: SkillOrderAdvice | null;
  smiteStatus: SmiteTierStatus | null;
  creepScore: number;
  currentGold: number;
  targetCsPerMin: number;
  targetDivisionLabel: string;
  hudModel: HudCardModel;
}

export function extractLiveRoleMapsFromGame(
  liveGame: LiveGameData,
  allyTeam: 'ORDER' | 'CHAOS'
): {
  allyRoles: Partial<Record<LaneRole, number>>;
  enemyRoles: Partial<Record<LaneRole, number>>;
} {
  const allyRoles: Partial<Record<LaneRole, number>> = {};
  const enemyRoles: Partial<Record<LaneRole, number>> = {};
  const roleMap: Record<string, LaneRole> = {
    TOP: 'top',
    JUNGLE: 'jungle',
    MIDDLE: 'middle',
    MID: 'middle',
    BOTTOM: 'bottom',
    BOT: 'bottom',
    UTILITY: 'utility',
    SUPPORT: 'utility',
  };
  for (const p of liveGame.allPlayers) {
    const role = roleMap[p.position.trim().toUpperCase()];
    const id = role ? findChampionIdByName(p.championName) : undefined;
    if (!role || !id) continue;
    if (p.team === allyTeam) allyRoles[role] = id;
    else enemyRoles[role] = id;
  }
  return { allyRoles, enemyRoles };
}

/**
 * Single shared pure coaching pipeline for both the Main Companion View and the
 * Dedicated Translucent HUD Window so timers, builds, cues, and skill order stay identical.
 */
export function deriveLiveCoachingPipeline(
  input: LivePipelineInput
): LiveCoachingPipelineOutput {
  const liveGame = input.liveGame;
  const isJungleRole = input.playedRole === 'jungle';
  const isAdcRole = input.playedRole === 'bottom';
  const targetDivision = input.targetDivision ?? 'PLATINUM IV';
  const tier = parseTargetTier(targetDivision);
  const resolvedBench = resolveAdcBenchmark(targetDivision, input.roleBenchmarks ?? undefined);
  const targetCsPerMin = isAdcRole
    ? resolvedBench.benchmark.csPerMin
    : (DIVISION_BENCHMARKS[tier]?.csPerMin ?? 6.2);

  const selfPlayer = liveGame ? resolveSelfPlayer(liveGame) : null;
  const effectiveMapSide: MapSide =
    input.mapSide ?? (selfPlayer?.team === 'CHAOS' ? 'red' : 'blue');
  const gameTime = liveGame?.gameData.gameTime ?? 0;

  const objectives = liveGame
    ? computeObjectiveWindows(
        gameTime,
        liveGame.events.Events,
        liveGame.allPlayers,
        input.objectiveTimings ?? undefined
      )
    : [];

  let winPlan = isJungleRole ? (input.existingWinPlan ?? null) : null;
  if (
    !winPlan &&
    isJungleRole &&
    liveGame &&
    selfPlayer &&
    (input.phase === 'loading' || input.phase === 'in_game')
  ) {
    const liveRoles = extractLiveRoleMapsFromGame(liveGame, selfPlayer.team);
    const allyRoles =
      input.allyRoles && Object.keys(input.allyRoles).length > 0
        ? input.allyRoles
        : liveRoles.allyRoles;
    const enemyRoles =
      input.enemyRoles && Object.keys(input.enemyRoles).length > 0
        ? input.enemyRoles
        : liveRoles.enemyRoles;
    const champId = findChampionIdByName(selfPlayer.championName) ?? 0;
    if (champId > 0 && (Object.keys(allyRoles).length > 0 || Object.keys(enemyRoles).length > 0)) {
      winPlan = generateWinConditionPlan({
        allyRoles,
        enemyRoles,
        playerChampionId: champId,
        mapSide: effectiveMapSide,
      });
    }
  }

  let adcWinPlan = isAdcRole ? (input.existingAdcPlan ?? null) : null;
  if (
    !adcWinPlan &&
    isAdcRole &&
    liveGame &&
    selfPlayer &&
    (input.phase === 'loading' || input.phase === 'in_game')
  ) {
    const liveRoles = extractLiveRoleMapsFromGame(liveGame, selfPlayer.team);
    const allyRoles =
      input.allyRoles && Object.keys(input.allyRoles).length > 0
        ? input.allyRoles
        : liveRoles.allyRoles;
    const enemyRoles =
      input.enemyRoles && Object.keys(input.enemyRoles).length > 0
        ? input.enemyRoles
        : liveRoles.enemyRoles;
    const adcId = findAdcChampionByName(selfPlayer.championName)?.championId ?? 0;
    if (adcId > 0) {
      adcWinPlan = generateAdcGamePlan({
        allyRoles,
        enemyRoles,
        playerChampionId: adcId,
        mapSide: effectiveMapSide,
      });
    }
  }

  const champProfile =
    isJungleRole && selfPlayer ? findJungleChampionByName(selfPlayer.championName) : undefined;
  const adcProfile =
    isAdcRole && selfPlayer ? findAdcChampionByName(selfPlayer.championName) : undefined;

  const buildPlan =
    input.existingBuildPlan !== undefined
      ? input.existingBuildPlan
      : liveGame
        ? isJungleRole
          ? computeAdaptiveBuild(liveGame, champProfile)
          : isAdcRole
            ? computeAdcAdaptiveBuild(liveGame, adcProfile)
            : null
        : null;

  const macroCues = liveGame
    ? isJungleRole
      ? computeMacroGuidance(
          liveGame,
          winPlan,
          objectives,
          input.personalLearning,
          buildPlan
        )
      : isAdcRole
        ? computeAdcMacroGuidance(
            liveGame,
            adcWinPlan,
            objectives,
            input.adcPersonalLearning ?? {
              adcMatchCount: 0,
              targetDivision,
              divisionBenchmark: resolvedBench.benchmark,
            },
            buildPlan
          )
        : []
    : [];

  const skillOrder =
    input.existingSkillOrder !== undefined
      ? input.existingSkillOrder
      : liveGame && selfPlayer && (isJungleRole || isAdcRole)
        ? computeSkillOrderAdvice(
            selfPlayer.championName,
            liveGame.activePlayer.level,
            liveGame.activePlayer.abilities,
            findChampionIdByName(selfPlayer.championName),
            isAdcRole ? 'BOTTOM' : 'JUNGLE'
          )
        : null;
  const smiteStatus =
    liveGame && isJungleRole
      ? computeSmiteProgression(liveGame, input.smiteThresholds ?? undefined)
      : null;
  const creepScore = selfPlayer?.scores.creepScore ?? 0;
  const currentGold = liveGame?.activePlayer.currentGold ?? 0;

  const hudModel = deriveHudCards({
    phase: input.phase,
    gameTime,
    objectives,
    buildPlan,
    topCue: input.overrideCue !== undefined ? input.overrideCue : (macroCues[0] ?? null),
    openingRoute: isJungleRole ? (winPlan?.routes[0] ?? null) : null,
    hotkey: input.hotkey,
    activeRole: input.playedRole,
    isOffRole: input.playedRole === 'off_role',
    creepScore,
    currentGold,
    targetCsPerMin,
    targetDivisionLabel: targetDivision,
    skillOrder,
    winPlan,
    adcWinPlan,
    smiteStatus,
    focusGoalTitle: input.focusGoalTitle ?? null,
    focusGoalHitsStreak: input.focusGoalHitsStreak ?? 0,
    hudFocusFadeStreak: input.hudFocusFadeStreak ?? 3,
    showAdaptiveBuilds: input.showAdaptiveBuilds !== false,
    riotStrictHudMode: Boolean(input.riotStrictHudMode),
  });

  return {
    playedRole: input.playedRole,
    isJungleRole,
    objectives,
    winPlan,
    adcWinPlan,
    buildPlan,
    macroCues,
    skillOrder,
    smiteStatus,
    creepScore,
    currentGold,
    targetCsPerMin,
    targetDivisionLabel: targetDivision,
    hudModel,
  };
}
