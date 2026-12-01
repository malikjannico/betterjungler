import type { ObjectiveTimingsConfig, SmiteThresholdsConfig } from '../types/coaching';
import { getActiveKnowledgePackPayload } from './patchKnowledgeEngine';

export const SEASON_16_OBJECTIVE_TIMINGS: ObjectiveTimingsConfig = {
  scuttleInitialSec: 175, // 2:55
  dragonFirstSpawnSec: 300, // 5:00
  dragonRespawnSec: 300,
  elderRespawnSec: 360,
  voidgrubsSpawnSec: 480, // 8:00 (single wave x3)
  voidgrubsDespawnSec: 885, // 14:45
  heraldSpawnSec: 900, // 15:00
  heraldDespawnSec: 1185, // 19:45
  baronSpawnSec: 1200, // 20:00
  baronRespawnSec: 360,
};

export const SEASON_16_SMITE_THRESHOLDS: SmiteThresholdsConfig = {
  baseDamage: 600,
  unleashedDamage: 1000,
  primalDamage: 1400,
  unleashedStacks: 20,
  primalStacks: 35,
};

export const SEASON_16_CAMP_TIMINGS = {
  minionSpawnSec: 30, // 0:30
  buffWolvesRaptorsSpawnSec: 55, // 0:55
  grompKrugsSpawnSec: 67, // 1:07
  campRespawnSec: 135, // 2:15
  turretPlatesFallSec: 840, // 14:00
} as const;

export interface SeasonRules {
  minionSpawnSec: number;
  buffWolvesRaptorsSpawnSec: number;
  grompKrugsSpawnSec: number;
  campRespawnSec: number;
  turretPlatesFallSec: number;
  objectiveTimings: ObjectiveTimingsConfig;
  smiteThresholds: SmiteThresholdsConfig;
  majorSpawnCheckpoints: readonly number[];
  adcSpawnCheckpoints: readonly number[];
}

export function formatRuleClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Single source of truth for Summoner's Rift Season 16 camp spawns, objective windows,
 * turret plates, and Jungle companion Smite thresholds (hydrated by active Patch Pack if present).
 */
export function getSeasonRules(
  overrideTimings?: Partial<ObjectiveTimingsConfig> | null,
  overrideSmite?: Partial<SmiteThresholdsConfig> | null
): SeasonRules {
  const pack = getActiveKnowledgePackPayload();
  const objectiveTimings: ObjectiveTimingsConfig = {
    ...SEASON_16_OBJECTIVE_TIMINGS,
    ...(pack?.objectiveTimings ?? {}),
    ...(overrideTimings ?? {}),
  };
  const smiteThresholds: SmiteThresholdsConfig = {
    ...SEASON_16_SMITE_THRESHOLDS,
    ...(pack?.smiteThresholds ?? {}),
    ...(overrideSmite ?? {}),
  };

  return {
    ...SEASON_16_CAMP_TIMINGS,
    objectiveTimings,
    smiteThresholds,
    majorSpawnCheckpoints: [
      objectiveTimings.dragonFirstSpawnSec,
      objectiveTimings.voidgrubsSpawnSec,
      objectiveTimings.heraldSpawnSec,
      objectiveTimings.baronSpawnSec,
    ],
    adcSpawnCheckpoints: [
      objectiveTimings.dragonFirstSpawnSec,
      objectiveTimings.heraldSpawnSec,
      objectiveTimings.baronSpawnSec,
    ],
  };
}
