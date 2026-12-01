/**
 * ADC Live Coach engine — parallel to the Jungle live coach.
 *
 * Read-only reuse of `assessLiveThreats` / `resolveSelfPlayer` / `formatClock` from
 * `../liveCoachEngine` (unmodified). Items come exclusively from `ADC_ITEM_CATALOG`
 * (plus the shared trinket / Control Ward entries), so no Jungle / bruiser / tank items
 * (e.g. Chempunk Chainsword) can ever be recommended.
 */
import {
  ADC_ITEM_CATALOG,
  findAdcChampionByName,
  resolveAdcItem,
  type AdcChampionProfile,
} from '../../data/adcKnowledgePack';
import {
  isItemAvailableInLivePatch,
  resolveItemMetadata,
} from '../../data/jungleKnowledgePack';
import {
  getNonTrinketItems,
  hasCompletedBoots,
  hasInferredRoleQuestBoots,
  isBootItem,
  isCompletedBootItem,
} from '../itemDetection';
import { hasExclusiveConflict, hasSpellbladeConflict } from '../itemExclusivity';
import { assessLiveThreats, formatClock, resolveSelfPlayer } from '../liveCoachEngine';
import {
  analyzeLivePlayer,
  computeGoldToComplete,
  extractLiveMatchState,
  pickObjectiveTargetLabel,
  rankMacroCues,
  resolveComponentMetadata,
  type LiveMatchState,
} from '../liveMatchState';
import { resolveChampionBuildForProfile } from '../patchKnowledgeEngine';
import type {
  AdaptiveBuildPlan,
  AdcDivisionBenchmark,
  DivisionTier,
  ItemMetadata,
  ItemRecommendation,
  MacroCue,
  ObjectiveWindow,
  ThreatAssessment,
} from '../../types/coaching';
import type { LiveEvent, LiveGameData, LiveItem, LivePlayer } from '../../types/riot';
import type { AdcWinConditionPlan } from './types';

// ---------------------------------------------------------------------------
// Item IDs
// ---------------------------------------------------------------------------

export const ADC_ITEM_IDS = {
  executionersCalling: 3123,
  mortalReminder: 3033,
  lordDominiks: 3036,
  mercurialScimitar: 3139,
  quicksilverSash: 3140,
  immortalShieldbow: 6673,
  guardianAngel: 3026,
  bloodthirster: 3072,
  berserkersGreaves: 3006,
  bootsOfSwiftness: 3009,
  platedSteelcaps: 3047,
  mercurysTreads: 3111,
  stealthWard: 3340,
  farsightAlteration: 3363,
  controlWard: 2055,
} as const;

/** B.F. Sword cost — the classic first-reset spike threshold. */
export const ADC_RECALL_SPIKE_GOLD = 1300;

/** Threat → reactive ADC item rules (consumes `assessLiveThreats` output). */
export const ADC_ITEM_REACTIVE = {
  healing: {
    itemIds: [ADC_ITEM_IDS.mortalReminder],
    reason: 'Reactive: heavy enemy healing -> Mortal Reminder (Grievous Wounds + armor pen)',
  },
  tank: {
    itemIds: [ADC_ITEM_IDS.lordDominiks],
    reason: "Reactive: 2+ tanky frontliners -> Lord Dominik's Regards armor penetration",
  },
  cc: {
    itemIds: [ADC_ITEM_IDS.mercurialScimitar],
    componentId: ADC_ITEM_IDS.quicksilverSash,
    reason: 'Reactive: heavy hard CC -> Mercurial Scimitar (rush the Quicksilver Sash component if you need the cleanse now)',
  },
  burst: {
    itemIds: [ADC_ITEM_IDS.immortalShieldbow, ADC_ITEM_IDS.guardianAngel, ADC_ITEM_IDS.bloodthirster],
    reason: 'Reactive: fed burst / assassins -> Immortal Shieldbow lifeline (Guardian Angel for late fights, Bloodthirster vs poke)',
  },
} as const;

/** Item IDs that must never appear in ADC recommendations (jungle / bruiser / tank items). */
export const ADC_FORBIDDEN_ITEM_IDS: ReadonlySet<number> = new Set([
  6609, // Chempunk Chainsword
  3075, // Thornmail
  3071, // Black Cleaver
  3068, // Sunfire Aegis
  3143, // Randuin's Omen
  3111, // Mercury's Treads
  3047, // Plated Steelcaps
  3364, // Oracle Lens (support/jungle sweeper)
  1101,
  1102,
  1103, // Jungle pets
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveSelfAdcProfile(self: LivePlayer | null): AdcChampionProfile | undefined {
  if (!self) return undefined;
  return (
    findAdcChampionByName(self.championName) ??
    (self.rawChampionName
      ? findAdcChampionByName(self.rawChampionName.replace(/^game_character_displayname_/i, ''))
      : undefined)
  );
}

function resolveAdcCatalogItem(itemId: number): ItemMetadata | undefined {
  if (ADC_FORBIDDEN_ITEM_IDS.has(itemId)) return undefined;
  return resolveAdcItem(itemId);
}

function makeRecommendation(
  itemId: number,
  reason: string,
  currentGold: number,
  componentIds: number[] = [],
  ownedItems: ReadonlyArray<LiveItem> = []
): ItemRecommendation | null {
  const item = resolveAdcCatalogItem(itemId);
  if (!item) return null;
  const goldCalc = computeGoldToComplete(itemId, ownedItems, currentGold, {
    forbiddenIds: ADC_FORBIDDEN_ITEM_IDS,
  });
  const missingIds = Array.from(new Set([...componentIds, ...goldCalc.missingComponentIds]));
  const affordableComponents = missingIds
    .map(
      (id) =>
        resolveAdcCatalogItem(id) ??
        resolveComponentMetadata(id, { forbiddenIds: ADC_FORBIDDEN_ITEM_IDS, adcOnly: true })
    )
    .filter((c): c is ItemMetadata => c !== undefined && c.cost <= currentGold);
  return {
    item,
    reason,
    affordableNow: item.cost > 0 ? goldCalc.goldNeeded === 0 : currentGold >= item.cost,
    goldNeeded: goldCalc.goldNeeded,
    ownedComponentGold: goldCalc.ownedComponentGold,
    affordableComponents,
  };
}

export interface AdcThreatProfile extends ThreatAssessment {
  assassinCount: number;
  /** Fed AD/AP burst or any assassin. */
  burstThreat: boolean;
}

export function assessAdcThreats(
  enemies: LivePlayer[],
  allies: LivePlayer[] = [],
  selfPlayer?: LivePlayer | null
): AdcThreatProfile {
  const base = assessLiveThreats(enemies, allies, selfPlayer);
  const avgLevel =
    enemies.length > 0
      ? enemies.reduce((sum, p) => sum + p.level, 0) / enemies.length
      : 1;
  const analyzedEnemies = enemies.map((e) => analyzeLivePlayer(e, avgLevel));

  const assassinCount = analyzedEnemies.filter((e) => e.meta?.championClass === 'assassin').length;
  const fedAssassin = analyzedEnemies.some(
    (e) =>
      e.meta?.championClass === 'assassin' &&
      (e.player.scores.kills >= 3 || e.completedItems >= 2)
  );
  const maxThreat = analyzedEnemies.reduce((m, e) => Math.max(m, e.threatScore), 0);
  const suppressionChamps = analyzedEnemies.filter((e) => e.isSuppressionChamp);
  const cleansableCcChamps = analyzedEnemies.filter((e) => e.isCleansableLockdownChamp);
  const suppressionThreat = suppressionChamps.length >= 1;
  const ccThreat = suppressionThreat || cleansableCcChamps.length >= 2;
  const burstThreat =
    base.adThreat || base.apThreat || assassinCount >= 2 || fedAssassin || maxThreat >= 7.0;

  const reasons = base.reasons.filter((r) => !r.includes("Mercury’s Treads"));
  if (suppressionThreat) {
    reasons.push(
      `Suppression (${suppressionChamps.map((s) => s.player.championName).join(', ')}) -> Quicksilver Sash / Mercurial`
    );
  } else if (ccThreat) {
    reasons.push('Heavy cleansable CC -> Quicksilver Sash / Mercurial recommended');
  }
  if (burstThreat && !base.adThreat && !base.apThreat) {
    reasons.push('Assassin dive threat -> ADC lifeline / anti-burst item');
  }
  if (reasons.length === 0) {
    reasons.push('Balanced enemy threat profile -> Follow optimal core scaling path');
  }

  return {
    ...base,
    ccThreat,
    suppressionThreat,
    reasons,
    assassinCount,
    burstThreat,
  };
}

// ---------------------------------------------------------------------------
// Adaptive ADC build
// ---------------------------------------------------------------------------

export interface AdcAdaptiveBuildPlan extends AdaptiveBuildPlan {
  threats: AdcThreatProfile;
  /** Every threat-reactive pivot that was injected (in priority order). */
  reactivePivots: ItemRecommendation[];
}

export function computeAdcAdaptiveBuild(
  liveData: LiveGameData,
  profileOverride?: AdcChampionProfile
): AdcAdaptiveBuildPlan {
  const self = resolveSelfPlayer(liveData);
  const matchState = extractLiveMatchState(liveData);
  const profile = profileOverride ?? resolveSelfAdcProfile(self);
  const allies = self ? liveData.allPlayers.filter((p) => p.team === self.team) : [];
  const enemies = self ? liveData.allPlayers.filter((p) => p.team !== self.team) : [];
  const threats = assessAdcThreats(enemies, allies, self);

  const rawSelfItems = self?.items ?? [];
  const inventory = getNonTrinketItems(self?.items);
  const ownedIds = new Set(inventory.map((i) => i.itemID));
  if (liveData.inferredOwnedBoot?.itemID && liveData.inferredOwnedBoot.itemID > 0) {
    ownedIds.add(liveData.inferredOwnedBoot.itemID);
  }
  const ownedTrinketId = rawSelfItems.find((i) => i.slot === 6)?.itemID;
  const currentGold = Math.floor(liveData.activePlayer.currentGold);
  const gameTime = liveData.gameData.gameTime;
  const level = liveData.activePlayer.level;

  const majorItems = inventory.filter(
    (i) => i.price >= 2400 && !isBootItem(i) && !ADC_ITEM_CATALOG[i.itemID]?.tags.includes('boots')
  ).length;
  const ownsBoots =
    hasCompletedBoots(self?.items, liveData.inferredOwnedBoot) ||
    hasInferredRoleQuestBoots(liveData, self) ||
    inventory.some((i) => isCompletedBootItem(i));
  const isFullBuild = majorItems >= 5 && (inventory.length >= 6 || ownsBoots);

  const resolvedProfileBuild = profile
    ? resolveChampionBuildForProfile(profile.championId, profile, 'BOTTOM')
    : null;
  const isApCarry = profile?.damageProfile === 'ap';
  const usesTerminusCore = resolvedProfileBuild?.coreItemIds.includes(3302) ?? false;
  const hasCritCore =
    resolvedProfileBuild?.coreItemIds.some((id) =>
      [3031, 3032, 6676, 3508, 2512, 2523, 3094, 3085, 6675].includes(id)
    ) ?? false;
  const usesSeryldaCaster = !isApCarry && profile?.archetype === 'caster_poke' && !hasCritCore;

  // --- Reactive pivots (priority order) ---
  const reactive: Array<{ id: number; reason: string; components?: number[]; urgentBeforeCore2?: boolean }> = [];
  const allyCoversAntiHeal = (threats.allyAntiHealCount ?? 0) >= 1;
  const armorThreat = threats.tankThreat || Boolean(threats.armorStackingThreat);
  const blocksMortal = hasExclusiveConflict(ADC_ITEM_IDS.mortalReminder, ownedIds, {
    allowComponentUpgrade: true,
  });
  const blocksLdr = hasExclusiveConflict(ADC_ITEM_IDS.lordDominiks, ownedIds, {
    allowComponentUpgrade: true,
  });
  const blocksTerminus = hasExclusiveConflict(3302, ownedIds, {
    allowComponentUpgrade: true,
  });
  const blocksSerylda = hasExclusiveConflict(6694, ownedIds, {
    allowComponentUpgrade: true,
  });

  if (isApCarry) {
    if ((threats.mrStackingThreat || threats.tankThreat) && !hasExclusiveConflict(3135, ownedIds, { allowComponentUpgrade: true })) {
      reactive.push({
        id: threats.tankThreat && !ownedIds.has(6653) ? 6653 : 3135,
        reason:
          threats.tankThreat && !ownedIds.has(6653)
            ? "Reactive: tanky enemy frontline -> Liandry's Torment % max-HP burn"
            : 'Reactive: enemy stacking MR -> Void Staff magic penetration',
      });
    }
    if (threats.ccThreat && !hasExclusiveConflict(3102, ownedIds, { allowComponentUpgrade: true })) {
      reactive.push({
        id: 3102,
        reason: "Reactive: pick/CC threats -> Banshee's Veil spell shield",
      });
    }
    if (threats.burstThreat && !ownedIds.has(3157)) {
      reactive.push({
        id: 3157,
        reason: "Reactive: fed assassins / dive -> Zhonya's Hourglass Stasis",
      });
    }
  } else {
    if (threats.healingThreat && !blocksMortal) {
      if (allyCoversAntiHeal && armorThreat) {
        if (usesTerminusCore && !blocksTerminus) {
          reactive.push({
            id: 3302,
            reason: 'Ally owns Anti-Heal -> Terminus maximizes on-hit armor & MR shred',
          });
        } else if (usesSeryldaCaster && !blocksSerylda) {
          reactive.push({
            id: 6694,
            reason: "Ally owns Anti-Heal -> Serylda's Grudge maximizes caster armor pen + haste",
          });
        } else if (!blocksLdr) {
          reactive.push({
            id: ADC_ITEM_IDS.lordDominiks,
            reason: "Ally owns Anti-Heal -> Lord Dominik's Regards maximizes armor penetration",
          });
        }
      } else {
        reactive.push({
          id: ADC_ITEM_IDS.mortalReminder,
          reason: ADC_ITEM_REACTIVE.healing.reason,
          components: ownedIds.has(ADC_ITEM_IDS.executionersCalling)
            ? []
            : [ADC_ITEM_IDS.executionersCalling],
          urgentBeforeCore2: true,
        });
      }
    } else if (armorThreat) {
      if (usesTerminusCore && !blocksTerminus) {
        reactive.push({
          id: 3302,
          reason: 'Reactive: 2+ tanky frontliners -> Terminus on-hit armor & magic shred',
        });
      } else if (usesSeryldaCaster && !blocksSerylda) {
        reactive.push({
          id: 6694,
          reason: "Reactive: armor-heavy frontline -> Serylda's Grudge % armor pen + haste",
        });
      } else if (!blocksLdr) {
        reactive.push({ id: ADC_ITEM_IDS.lordDominiks, reason: ADC_ITEM_REACTIVE.tank.reason });
      }
    }
    if (
      threats.ccThreat &&
      !hasExclusiveConflict(ADC_ITEM_IDS.mercurialScimitar, ownedIds, {
        allowComponentUpgrade: true,
      })
    ) {
      reactive.push({
        id: ADC_ITEM_IDS.mercurialScimitar,
        reason: ADC_ITEM_REACTIVE.cc.reason,
        components: ownedIds.has(ADC_ITEM_IDS.quicksilverSash) ? [] : [ADC_ITEM_IDS.quicksilverSash],
        urgentBeforeCore2: Boolean(threats.suppressionThreat),
      });
    }
    if (threats.burstThreat) {
      if (
        !hasExclusiveConflict(ADC_ITEM_IDS.immortalShieldbow, ownedIds, {
          allowComponentUpgrade: true,
        })
      ) {
        reactive.push({
          id: ADC_ITEM_IDS.immortalShieldbow,
          reason: 'Reactive: fed burst / assassins -> Immortal Shieldbow lifeline shield',
        });
      }
      if ((gameTime >= 1500 || majorItems >= 3) && !ownedIds.has(ADC_ITEM_IDS.guardianAngel)) {
        reactive.push({
          id: ADC_ITEM_IDS.guardianAngel,
          reason: 'Reactive: you are focused in late fights -> Guardian Angel revive',
        });
      }
      if (threats.adThreat && !ownedIds.has(ADC_ITEM_IDS.bloodthirster)) {
        reactive.push({
          id: ADC_ITEM_IDS.bloodthirster,
          reason: 'Reactive: fed AD poke/burst -> Bloodthirster overheal shield',
        });
      }
    }
  }

  // --- Queue assembly ---
  const queue: Array<{ id: number; reason: string; components?: number[] }> = [];
  const core = (resolvedProfileBuild?.coreItemIds ?? []).filter((id) => !ownedIds.has(id));
  const coreEntries = core.map((id) => ({
    id,
    reason: ADC_ITEM_CATALOG[id]?.shortReason ?? 'Core ADC spike',
  }));

  // Never delay Core Item 1, and protect Core Item 2 against generic burst defensives
  // (only true suppression QSS or heavy anti-heal cuts ahead of Core 2).
  if (majorItems === 0 && coreEntries.length > 0) {
    queue.push(coreEntries[0]!, ...reactive, ...coreEntries.slice(1));
  } else if (majorItems === 1 && coreEntries.length > 0) {
    const urgentBeforeCore2 = reactive.filter((r) => r.urgentBeforeCore2);
    const afterCore2 = reactive.filter((r) => !r.urgentBeforeCore2);
    queue.push(...urgentBeforeCore2, coreEntries[0]!, ...afterCore2, ...coreEntries.slice(1));
  } else {
    queue.push(...reactive, ...coreEntries);
  }

  if (!ownsBoots) {
    let bootId: number = resolvedProfileBuild?.bootItemId ?? ADC_ITEM_IDS.berserkersGreaves;
    let bootReason = "Standard ADC boots: Berserker's Greaves attack speed";
    if (bootId === ADC_ITEM_IDS.bootsOfSwiftness) {
      bootReason = 'Boots of Swiftness for kiting tempo';
    } else if (bootId !== ADC_ITEM_IDS.berserkersGreaves) {
      bootReason = ADC_ITEM_CATALOG[bootId]?.shortReason ?? 'Champion-specific boots';
    }
    if (
      (threats.adThreat || threats.assassinCount >= 2) &&
      bootId === ADC_ITEM_IDS.berserkersGreaves &&
      isItemAvailableInLivePatch(ADC_ITEM_IDS.platedSteelcaps)
    ) {
      bootId = ADC_ITEM_IDS.platedSteelcaps;
      bootReason = 'Fed AD dive / multiple assassins -> Plated Steelcaps for survival';
    } else if (
      threats.ccThreat &&
      threats.apThreat &&
      bootId === ADC_ITEM_IDS.berserkersGreaves &&
      isItemAvailableInLivePatch(ADC_ITEM_IDS.mercurysTreads)
    ) {
      bootId = ADC_ITEM_IDS.mercurysTreads;
      bootReason = "Heavy AP + hard CC threat -> Mercury's Treads for Tenacity & MR";
    } else if (threats.ccThreat && bootId === ADC_ITEM_IDS.berserkersGreaves) {
      bootId = ADC_ITEM_IDS.bootsOfSwiftness;
      bootReason = 'Heavy slows/CC -> Boots of Swiftness fallback for slow resist & kiting';
    }
    if (isItemAvailableInLivePatch(bootId)) {
      queue.splice(Math.min(1, queue.length), 0, { id: bootId, reason: bootReason });
    }
  }

  for (const id of resolvedProfileBuild?.situationalItemIds ?? []) {
    if (!queue.some((q) => q.id === id)) {
      queue.push({ id, reason: ADC_ITEM_CATALOG[id]?.shortReason ?? 'Situational ADC item' });
    }
  }

  const seen = new Set<number>();
  const recommendations: ItemRecommendation[] = [];
  const reactiveIds = new Set(reactive.map((r) => r.id));
  const reactivePivots: ItemRecommendation[] = [];
  for (const entry of queue) {
    if (
      seen.has(entry.id) ||
      ownedIds.has(entry.id) ||
      hasExclusiveConflict(entry.id, ownedIds, { allowComponentUpgrade: true }) ||
      hasExclusiveConflict(entry.id, seen, { allowComponentUpgrade: false }) ||
      hasSpellbladeConflict(entry.id, ownedIds, { allowComponentUpgrade: true }) ||
      hasSpellbladeConflict(entry.id, seen, { allowComponentUpgrade: false })
    ) {
      continue;
    }
    seen.add(entry.id);
    const rec = makeRecommendation(
      entry.id,
      entry.reason,
      currentGold,
      entry.components,
      rawSelfItems
    );
    if (!rec) continue;
    recommendations.push(rec);
    if (reactiveIds.has(entry.id)) reactivePivots.push(rec);
  }

  // --- Trinket: Stealth Ward early, Farsight on reset after Lv9 / 15:00 ---
  const stealth = resolveItemMetadata(ADC_ITEM_IDS.stealthWard)!;
  const farsight = resolveItemMetadata(ADC_ITEM_IDS.farsightAlteration)!;
  const farsightTime = level >= 9 || gameTime >= 900;
  const trinketAdvice =
    ownedTrinketId === ADC_ITEM_IDS.farsightAlteration
      ? {
          item: farsight,
          reason: 'Farsight active — scout brushes and Baron/Elder from max range; never face-check.',
        }
      : farsightTime
        ? {
            item: farsight,
            reason:
              'Swap to Farsight Alteration on your next reset (Lv9+ / 15:00+): check fog from safety instead of face-checking.',
          }
        : {
            item: stealth,
            reason: 'Keep Stealth Ward for the tri-brush / river pixel before the 2:15–2:55 gank window.',
          };

  const consumableAdvice: AdaptiveBuildPlan['consumableAdvice'] = [];
  const controlWard = resolveItemMetadata(ADC_ITEM_IDS.controlWard);
  if (controlWard && inventory.length < 6 && currentGold >= controlWard.cost) {
    consumableAdvice.push({
      item: controlWard,
      reason: 'Buy a Control Ward for the bot lane brush or Dragon-side river.',
    });
  }

  const fullBuildAlternatives: AdaptiveBuildPlan['fullBuildAlternatives'] = [];
  if (
    isFullBuild &&
    !hasExclusiveConflict(ADC_ITEM_IDS.guardianAngel, ownedIds, { allowComponentUpgrade: true })
  ) {
    fullBuildAlternatives.push({
      replaceTarget: 'Lowest-impact situational item',
      recommendedItem: resolveAdcItem(ADC_ITEM_IDS.guardianAngel)!,
      reason: 'Full build: Guardian Angel keeps the carry alive through Baron/Elder fights.',
    });
  }

  return {
    threats,
    nextItem: recommendations[0] ?? null,
    upcomingQueue: recommendations.slice(1, 4),
    trinketAdvice,
    consumableAdvice,
    isFullBuild,
    fullBuildAlternatives,
    reactivePivots,
    gameStateTone: matchState.gameStateTone,
    teamItemGoldDelta: matchState.teamItemGoldDelta,
  };
}

// ---------------------------------------------------------------------------
// Riot-compliant live context
// ---------------------------------------------------------------------------

/**
 * Compile-time Riot compliance boundary for ADC live macro: ONLY public Live Client Data
 * (own scoreboard, clock, public events) may feed the engine — hidden game state is
 * statically forbidden via `never`.
 */
export interface AdcLiveContext {
  gameTime: number;
  currentGold: number;
  level: number;
  creepScore: number;
  wardScore: number;
  team: 'ORDER' | 'CHAOS' | null;
  /** From public `TurretKilled` events. */
  botTier1Destroyed: boolean;
  enemyCooldowns?: never;
  enemySpellTimers?: never;
  enemyPositions?: never;
  fogOfWarUnits?: never;
  enemyWardPositions?: never;
}

type TurretEvent = LiveEvent & { TurretKilled?: string };

/** Bot lane outer turrets: `Turret_T{1|2}_R_03_A` (R = bot lane). */
const BOT_TIER1_TURRET = /^Turret_T[12]_R_03_A$/i;

export function buildAdcLiveContext(liveData: LiveGameData): AdcLiveContext {
  const self = resolveSelfPlayer(liveData);
  const botTier1Destroyed = liveData.events.Events.some(
    (e) => e.EventName === 'TurretKilled' && BOT_TIER1_TURRET.test((e as TurretEvent).TurretKilled ?? '')
  );
  return {
    gameTime: liveData.gameData.gameTime,
    currentGold: Math.floor(liveData.activePlayer.currentGold),
    level: liveData.activePlayer.level,
    creepScore: self?.scores.creepScore ?? 0,
    wardScore: self?.scores.wardScore ?? 0,
    team: self?.team ?? null,
    botTier1Destroyed,
  };
}

// ---------------------------------------------------------------------------
// Macro guidance
// ---------------------------------------------------------------------------

/** ADC CS/min division priors (bot lane farms more than jungle). */
export const ADC_CS_PER_MIN_PRIORS: Record<DivisionTier, number> = {
  IRON: 5.2,
  BRONZE: 5.6,
  SILVER: 6.0,
  GOLD: 6.5,
  PLATINUM: 7.0,
  EMERALD: 7.4,
  DIAMOND: 7.8,
  MASTER: 8.3,
};

export interface AdcPersonalLearningSnapshot {
  adcMatchCount: number;
  /** Shrunk EWM CS/min baseline from your own ADC games. */
  csPerMinBaseline?: number;
  targetDivision?: DivisionTier | string;
  /** Signed patch-pack division benchmark, if available. */
  divisionBenchmark?: AdcDivisionBenchmark;
}

const MIN_PERSONAL_GAMES = 5;
const DEFAULT_CS_TARGET = 6.5;

export function resolveAdcCsTarget(
  personal?: AdcPersonalLearningSnapshot | null
): { target: number; source: 'personal' | 'division' | 'default' } {
  if (
    personal?.csPerMinBaseline !== undefined &&
    Number.isFinite(personal.csPerMinBaseline) &&
    personal.adcMatchCount >= MIN_PERSONAL_GAMES
  ) {
    return { target: personal.csPerMinBaseline, source: 'personal' };
  }
  if (personal?.divisionBenchmark) {
    return { target: personal.divisionBenchmark.csPerMin, source: 'division' };
  }
  const tier = personal?.targetDivision?.toUpperCase() as DivisionTier | undefined;
  if (tier && tier in ADC_CS_PER_MIN_PRIORS) {
    return { target: ADC_CS_PER_MIN_PRIORS[tier], source: 'division' };
  }
  return { target: DEFAULT_CS_TARGET, source: 'default' };
}

export function computeAdcMacroCues(
  ctx: AdcLiveContext,
  adcPlan: AdcWinConditionPlan | null,
  objectives: ObjectiveWindow[],
  personalLearning?: AdcPersonalLearningSnapshot | null,
  matchState?: LiveMatchState | null,
  nextItem?: ItemRecommendation | null
): MacroCue[] {
  const cues: MacroCue[] = [];
  const { gameTime, currentGold } = ctx;
  const topObjective = pickObjectiveTargetLabel(objectives) ?? objectives[0];

  // 0. Public live-activity tactical cues (when full LiveMatchState is provided)
  if (matchState) {
    if (matchState.recentAce) {
      cues.push({
        id: 'adc-recent-ace',
        category: 'objective',
        priority: 'urgent',
        score: 98,
        tag: 'ACE',
        source: 'standard',
        title:
          matchState.recentAce.team === 'ally'
            ? 'Ally Ace — neutral objectives & structures uncontested'
            : 'Enemy Ace — waveclear & respawn timer window',
        detail:
          matchState.recentAce.team === 'ally'
            ? 'All 5 enemies are on respawn timers; outer towers and objectives are open.'
            : 'Incoming enemy waves threaten turrets until allied respawn timers complete.',
      });
    }

    if (matchState.activeElderBuff) {
      const secs = matchState.activeElderBuff.secondsRemaining;
      cues.push({
        id: 'adc-baron-elder-buff',
        category: 'objective',
        priority: 'urgent',
        score: 95,
        tag: `ELDER ${secs}s`,
        source: 'standard',
        title:
          matchState.activeElderBuff.team === 'ally'
            ? `Ally Elder Buff active (${secs}s remaining)`
            : `Enemy Elder Buff active (${secs}s remaining)`,
        detail:
          matchState.activeElderBuff.team === 'ally'
            ? 'Aspect of the Dragon execute burn active on auto-attacks from max range.'
            : 'Enemy sub-20% execute threat remains active until Elder buff expires.',
      });
    } else if (matchState.activeBaronBuff) {
      const secs = matchState.activeBaronBuff.secondsRemaining;
      cues.push({
        id: 'adc-baron-elder-buff',
        category: 'push',
        priority: 'urgent',
        score: 94,
        tag: `BARON ${secs}s`,
        source: 'standard',
        title:
          matchState.activeBaronBuff.team === 'ally'
            ? `Ally Baron Buff active (${secs}s remaining)`
            : `Enemy Baron Buff active (${secs}s remaining)`,
        detail:
          matchState.activeBaronBuff.team === 'ally'
            ? 'Empowered allied cannon minions increase turret siege pressure.'
            : 'Empowered enemy waves push toward turrets across outer lanes.',
      });
    }

    if (matchState.deadEnemyJungler && matchState.deadEnemyJungler.player.respawnTimer >= 8) {
      const jgName = matchState.deadEnemyJungler.player.championName;
      const respawn = Math.ceil(matchState.deadEnemyJungler.player.respawnTimer);
      if (topObjective && (topObjective.status === 'live' || topObjective.secondsRemaining <= 25)) {
        cues.push({
          id: 'adc-enemy-jg-dead',
          category: 'objective',
          priority: 'urgent',
          score: 91,
          tag: `JG DOWN ${respawn}s`,
          source: 'standard',
          title: `Enemy ${jgName} down (${respawn}s) — Smite offline for ${topObjective.name}`,
          detail: `No enemy Smite pressure for ${respawn}s around ${topObjective.name}.`,
        });
      } else if (gameTime >= 150 && gameTime < 840 && respawn >= 10) {
        cues.push({
          id: 'adc-enemy-jg-dead-push',
          category: 'push',
          priority: 'high',
          score: 78,
          tag: `JG DOWN ${respawn}s`,
          source: 'standard',
          title: `Enemy ${jgName} down (${respawn}s) — lane gank threat offline`,
          detail: `${respawn}s window with enemy jungler off the map.`,
        });
      }
    }

    const teamNumDiff = matchState.aliveAllies - matchState.aliveEnemies;
    if (matchState.enemies.length >= 2 && matchState.allies.length >= 2) {
      if (
        teamNumDiff >= 1 &&
        !matchState.recentAce &&
        topObjective &&
        (topObjective.status === 'live' || topObjective.secondsRemaining <= 30)
      ) {
        const longestDead = matchState.deadEnemies[0];
        const deadNote = longestDead
          ? `${longestDead.player.championName} out ${Math.ceil(longestDead.player.respawnTimer)}s`
          : 'numbers advantage';
        cues.push({
          id: 'adc-man-advantage',
          category: 'objective',
          priority: 'urgent',
          score: 90,
          tag: `${matchState.aliveAllies}v${matchState.aliveEnemies}`,
          source: 'standard',
          title: `${matchState.aliveAllies}v${matchState.aliveEnemies} numbers edge near ${topObjective.name}`,
          detail: `Map status (${deadNote}) supports river priority around ${topObjective.name}.`,
        });
      } else if (
        (teamNumDiff <= -1 || matchState.deadAllyJungler) &&
        topObjective &&
        (topObjective.status === 'live' || topObjective.secondsRemaining <= 30)
      ) {
        cues.push({
          id: 'adc-outnumbered',
          category: 'objective',
          priority: 'urgent',
          score: 88,
          tag: `${matchState.aliveAllies}v${matchState.aliveEnemies}`,
          source: 'standard',
          title: matchState.deadAllyJungler
            ? `Ally JG down during ${topObjective.name} window`
            : `${matchState.aliveAllies}v${matchState.aliveEnemies} numbers deficit near ${topObjective.name}`,
          detail: 'Allied Smite or frontline numbers absent at pit; side waves remain uncontested.',
        });
      }
    }

    if (matchState.activeInhibDown) {
      const inhib = matchState.activeInhibDown;
      cues.push({
        id: 'adc-inhib-window',
        category: 'push',
        priority: 'high',
        score: 82,
        tag: `INHIB ${inhib.secondsRemaining}s`,
        source: 'standard',
        title:
          inhib.side === 'enemy'
            ? `Enemy ${inhib.lane.toUpperCase()} inhib down (${inhib.secondsRemaining}s)`
            : `Ally ${inhib.lane.toUpperCase()} inhib down (${inhib.secondsRemaining}s)`,
        detail:
          inhib.side === 'enemy'
            ? 'Super minions auto-pressure that lane without allied carry presence.'
            : 'Super-minion waves push toward allied base for farm.',
      });
    }

    if (
      !matchState.self?.player.isDead &&
      matchState.selfHpPct < 0.4 &&
      gameTime >= 150 &&
      topObjective &&
      topObjective.secondsRemaining <= 75
    ) {
      cues.push({
        id: 'adc-low-hp-reset',
        category: 'clear',
        priority: 'urgent',
        score: 85,
        tag: `${Math.round(matchState.selfHpPct * 100)}% HP`,
        source: 'standard',
        title: `Low HP (${Math.round(matchState.selfHpPct * 100)}%) ahead of ${topObjective.name}`,
        detail: `Recall window available before ${topObjective.name} spawn to reset HP and spend gold.`,
      });
    }

    if (matchState.counterpartItemDelta <= -1 && matchState.laneOpponent) {
      const opp = matchState.laneOpponent;
      cues.push({
        id: 'adc-item-spike-delta',
        category: 'gank',
        priority: 'high',
        score: 75,
        tag: 'ITEM GAP',
        source: 'standard',
        title: `${opp.player.championName} +${Math.abs(matchState.counterpartItemDelta)} completed item delta`,
        detail: `Item deficit noted until ${nextItem?.item.name ?? 'next core spike'} is completed.`,
      });
    } else if (matchState.counterpartItemDelta >= 1 && matchState.laneOpponent) {
      cues.push({
        id: 'adc-item-spike-delta',
        category: 'push',
        priority: 'high',
        score: 73,
        tag: '+ITEM LEAD',
        source: 'standard',
        title: `+${matchState.counterpartItemDelta} completed item lead vs ${matchState.laneOpponent.player.championName}`,
        detail: '2v2 stat advantage favors lane priority and river vision control.',
      });
    } else {
      const topFed = matchState.enemies
        .filter((e) => !e.player.isDead && e.threatScore >= 6.5)
        .sort((a, b) => b.threatScore - a.threatScore)[0];
      if (topFed) {
        cues.push({
          id: 'adc-fed-threat',
          category: 'vision',
          priority: 'high',
          score: 74,
          tag: 'THREAT',
          source: 'standard',
          title: `High-threat carry: ${topFed.player.championName} (${topFed.player.scores.kills}K · ${topFed.completedItems} items)`,
          detail: 'High burst/DPS profile on scoreboard; flank coverage matters before turret hits.',
        });
      }
    }
  }

  // 1. Objective setup
  if (topObjective && (topObjective.status === 'prep_vision' || topObjective.status === 'live')) {
    const secs = Math.max(0, Math.round(topObjective.secondsRemaining));
    const isDragon = topObjective.id === 'dragon';
    cues.push({
      id: 'adc-obj-setup',
      category: 'objective',
      priority: 'urgent',
      score: topObjective.status === 'live' ? 86 : 84,
      tag: topObjective.status === 'live' ? 'LIVE' : `${secs}s`,
      source: 'standard',
      title: `${topObjective.name} (${topObjective.status === 'live' ? 'LIVE' : `in ${secs}s`})`,
      detail: isDragon
        ? 'Bot wave state and river ward coverage shape early Dragon pit control.'
        : 'Mid wave state and frontline vision coverage shape river contest odds.',
    });
  }

  // 2. Gold-spike recall
  const canFinishNext = Boolean(nextItem && nextItem.affordableNow);
  if (canFinishNext && nextItem) {
    const objSoon = topObjective && topObjective.secondsRemaining > 0 && topObjective.secondsRemaining <= 30;
    if (!objSoon) {
      const aheadOf =
        topObjective && topObjective.secondsRemaining > 30 && topObjective.secondsRemaining <= 120
          ? ` ahead of ${topObjective.name} (${formatClock(topObjective.secondsRemaining)})`
          : '';
      cues.push({
        id: 'adc-recall-spike',
        category: 'clear',
        priority: 'high',
        score: 81,
        tag: 'SPIKE BUY',
        source: 'standard',
        title: `Recall spike ready: ${nextItem.item.name} (${currentGold}g)${aheadOf}`,
        detail: 'Banked gold completes next item spike ahead of upcoming fight window.',
      });
    }
  } else if (currentGold >= ADC_RECALL_SPIKE_GOLD) {
    const objSoon = topObjective && topObjective.secondsRemaining > 0 && topObjective.secondsRemaining <= 35;
    if (!objSoon) {
      const aheadOf =
        topObjective && topObjective.secondsRemaining > 35 && topObjective.secondsRemaining <= 120
          ? ` ahead of ${topObjective.name} (${formatClock(topObjective.secondsRemaining)})`
          : '';
      cues.push({
        id: 'adc-recall-spike',
        category: 'clear',
        priority: 'high',
        score: 79,
        source: 'standard',
        title: `Recall spike: ${currentGold}g${aheadOf}`,
        detail:
          currentGold >= 3000
            ? 'Banked gold threshold reached for a completed item purchase.'
            : '1300g B.F. Sword component threshold reached for reset timing.',
      });
    }
  }

  // 3. CS/min pace
  if (gameTime >= 240) {
    const csPerMin = ctx.creepScore / Math.max(1, gameTime / 60);
    const { target, source } = resolveAdcCsTarget(personalLearning);
    const gap = target - csPerMin;
    const label = source === 'personal' ? 'personal baseline' : source === 'division' ? 'division target' : 'target';
    cues.push({
      id: 'adc-cs-pace',
      category: 'clear',
      priority: gap >= 0.8 ? 'high' : 'normal',
      score: gap >= 0.8 ? 66 : 42,
      source: source === 'personal' ? 'personal_guardrail' : 'standard',
      title: `CS pace ${csPerMin.toFixed(1)}/min vs ${target.toFixed(1)} ${label}`,
      detail:
        gap >= 0.8
          ? 'Below target CS pace — next two waves & side-wave farm hold highest gold certainty.'
          : 'On target CS pace — steady wave collection between objective windows.',
    });
  }

  // 4. 14:00 plate deadline
  if (gameTime >= 300 && gameTime < 840) {
    const remaining = 840 - gameTime;
    cues.push({
      id: 'adc-plate-deadline',
      category: 'push',
      priority: remaining <= 120 ? 'urgent' : 'normal',
      score: remaining <= 120 ? 82 : 52,
      source: 'standard',
      title: `Plates fall at 14:00 (${formatClock(remaining)} left)`,
      detail: 'Uncontested wave crashes convert directly into turret plate gold until 14:00.',
    });
  }

  // 5. Bot → Mid swap
  if (ctx.botTier1Destroyed || gameTime >= 840) {
    cues.push({
      id: 'adc-mid-swap',
      category: 'push',
      priority: ctx.botTier1Destroyed ? 'high' : 'normal',
      score: ctx.botTier1Destroyed ? 70 : 48,
      source: 'standard',
      title: ctx.botTier1Destroyed ? 'Bot Tier-1 down — Mid assignment window' : 'Plates gone — Mid lane rotation window',
      detail:
        adcPlan?.midSwap.instruction ??
        'Mid lane assignment with Support keeps carry safe while solo laner covers Bot waves.',
    });
  }

  // 6. Phase reminder from the win plan
  if (adcPlan) {
    const phase = adcPlan.macroPhases.find(
      (p) => gameTime >= p.startSec && (p.endSec === null || gameTime < p.endSec)
    );
    if (phase) {
      cues.push({
        id: `adc-phase-${phase.id}`,
        category: phase.id === 'laning_lv2' ? 'gank' : 'push',
        priority: 'normal',
        score: 35,
        source: 'standard',
        title: `${phase.label} (${phase.timeWindow}): ${phase.focus}`,
        detail: phase.actions[0] ?? phase.focus,
      });
    }
  }

  // 7. Early gank window alert
  if (adcPlan && gameTime < adcPlan.enemyJunglerThreat.dangerWindow.endSec + 30) {
    const w = adcPlan.enemyJunglerThreat.dangerWindow;
    if (gameTime >= w.startSec - 20) {
      cues.push({
        id: 'adc-gank-window',
        category: 'vision',
        priority: adcPlan.enemyJunglerThreat.threatLevel === 'high' ? 'urgent' : 'high',
        score: adcPlan.enemyJunglerThreat.threatLevel === 'high' ? 84 : 72,
        tag: 'GANK RISK',
        source: 'standard',
        title: `Jungler danger: ${w.label}`,
        detail: adcPlan.enemyJunglerThreat.instruction,
      });
    }
  }

  return rankMacroCues(cues, { gameTime });
}

export function computeAdcMacroGuidance(
  liveData: LiveGameData,
  adcPlan: AdcWinConditionPlan | null,
  objectives: ObjectiveWindow[],
  personalLearning?: AdcPersonalLearningSnapshot | null,
  buildPlan?: AdaptiveBuildPlan | null
): MacroCue[] {
  const matchState = extractLiveMatchState(liveData);
  const resolvedNext = buildPlan ? buildPlan.nextItem : computeAdcAdaptiveBuild(liveData).nextItem;
  return computeAdcMacroCues(
    buildAdcLiveContext(liveData),
    adcPlan,
    objectives,
    personalLearning,
    matchState,
    resolvedNext
  );
}
