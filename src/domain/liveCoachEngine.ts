import {
  ITEM_CATALOG,
  findJungleChampionByName,
  isItemAvailableInLivePatch,
  resolveItemMetadata,
} from '../data/jungleKnowledgePack';
import {
  SEASON_16_OBJECTIVE_TIMINGS,
  SEASON_16_SMITE_THRESHOLDS,
  getSeasonRules,
} from './gameRules';
import { findOwnedBootItem, getNonTrinketItems, hasCompletedBoots, isBootItem } from './itemDetection';
import { hasExclusiveConflict, hasSpellbladeConflict } from './itemExclusivity';
import {
  ANTI_HEAL_ITEM_IDS,
  TANK_THREAT_ITEM_IDS,
  analyzeLivePlayer,
  computeGoldToComplete,
  extractLiveMatchState,
  pickObjectiveTargetLabel,
  rankMacroCues,
  resolveComponentMetadata,
} from './liveMatchState';
import { resolveChampionBuildForProfile } from './patchKnowledgeEngine';
import type {
  AdaptiveBuildPlan,
  ItemMetadata,
  ItemRecommendation,
  JungleChampionProfile,
  MacroCue,
  ObjectiveTimingsConfig,
  ObjectiveWindow,
  PersonalLearningSnapshot,
  PersonalLiveGuardrailContext,
  SmiteThresholdsConfig,
  SmiteTierStatus,
  ThreatAssessment,
  WinConditionPlan,
} from '../types/coaching';
import type { LiveGameData, LiveItem, LivePlayer, LcuChampSelectSession } from '../types/riot';

export const DEFAULT_OBJECTIVE_TIMINGS: ObjectiveTimingsConfig = SEASON_16_OBJECTIVE_TIMINGS;

export const DEFAULT_SMITE_THRESHOLDS: SmiteThresholdsConfig = SEASON_16_SMITE_THRESHOLDS;

// Completed MR / Armor / Pen items (exclude components like Hexdrinker 3155 so finishing Maw 3156 still recommends)
const MR_ITEM_IDS = new Set([3111, 3156, 2504, 8020, 6664, 3102, 3065, 3190, 4401, 2525]);
const ARMOR_ITEM_IDS = new Set([
  3047, 3068, 3075, 3143, 3110, 6333, 3157, 3026, 3742, 6662, 3190, 2522, 3050,
]);
const ARMOR_PEN_ITEM_IDS = new Set([3071, 6694, 3036, 3033, 3302]);
const MAGIC_PEN_ITEM_IDS = new Set([3135, 3137, 8010]);
const KAYN_ASSASSIN_ITEM_IDS = new Set([3142, 6697, 6698, 3814, 2520, 3134, 2020]);
const KAYN_RHAAST_ITEM_IDS = new Set([6692, 6610, 3071, 3044]);
const WARD_HOP_CHAMPION_IDS = new Set([64, 24]); // Lee Sin, Jax keep Stealth Ward for W/Q hops

export function resolveSelfPlayer(liveData: LiveGameData): LivePlayer | null {
  const activeRiotId = (
    liveData.activePlayer.riotId ??
    (liveData.activePlayer.riotIdGameName && liveData.activePlayer.riotIdTagLine
      ? `${liveData.activePlayer.riotIdGameName}#${liveData.activePlayer.riotIdTagLine}`
      : '')
  )
    .trim()
    .toLowerCase();

  if (activeRiotId) {
    const byRiotId = liveData.allPlayers.find((p) => {
      const pRiotId = (
        p.riotId ??
        (p.riotIdGameName && p.riotIdTagLine ? `${p.riotIdGameName}#${p.riotIdTagLine}` : '')
      )
        .trim()
        .toLowerCase();
      return pRiotId === activeRiotId;
    });
    if (byRiotId) return byRiotId;
  }

  const activeName = liveData.activePlayer.summonerName.trim();
  if (activeName) {
    const byName = liveData.allPlayers.find((p) => p.summonerName.trim() === activeName);
    if (byName) return byName;
  }

  return null;
}

const JUNGLE_PET_ITEM_IDS = new Set([1101, 1102, 1103]);

function hasSmiteInLivePlayer(player: LivePlayer): boolean {
  const s1 = `${player.summonerSpells?.summonerSpellOne?.rawDisplayName ?? ''} ${player.summonerSpells?.summonerSpellOne?.displayName ?? ''}`;
  const s2 = `${player.summonerSpells?.summonerSpellTwo?.rawDisplayName ?? ''} ${player.summonerSpells?.summonerSpellTwo?.displayName ?? ''}`;
  if (/smite/i.test(s1) || /smite/i.test(s2)) {
    return true;
  }
  return player.items.some((i) => JUNGLE_PET_ITEM_IDS.has(i.itemID));
}

/**
 * Determines whether the local player is actively playing Jungle in a live game.
 * Checks Smite / jungle pet first (catches Champ Select role swaps), then explicit
 * live position or LCU assignedPosition, avoiding false-positive jungle items on off-role games.
 */
export function isSelfJungleInLiveGame(
  liveData: LiveGameData,
  champSelect?: LcuChampSelectSession | null
): boolean {
  const self = resolveSelfPlayer(liveData);
  const localSlot = champSelect?.myTeam.find((s) => s.isLocalPlayer);
  if (localSlot && (localSlot.spell1Id === 11 || localSlot.spell2Id === 11)) {
    return true;
  }
  if (self && hasSmiteInLivePlayer(self)) {
    return true;
  }

  const normalizedPos = self?.position?.trim().toUpperCase() ?? '';
  if (normalizedPos === 'JUNGLE') {
    return true;
  }
  if (
    normalizedPos === 'TOP' ||
    normalizedPos === 'MIDDLE' ||
    normalizedPos === 'MID' ||
    normalizedPos === 'BOTTOM' ||
    normalizedPos === 'BOT' ||
    normalizedPos === 'UTILITY' ||
    normalizedPos === 'SUPPORT'
  ) {
    return false;
  }

  if (localSlot && localSlot.assignedPosition !== 'unknown') {
    return localSlot.assignedPosition === 'jungle';
  }

  if (self?.summonerSpells?.summonerSpellOne || self?.summonerSpells?.summonerSpellTwo) {
    return false;
  }

  return Boolean(self && findJungleChampionByName(self.championName));
}

export function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Deterministic Summoner's Rift objective respawn & spawn window tracker
 * built strictly from public Live Client Data clock + public kill events.
 */
export function computeObjectiveWindows(
  gameTime: number,
  events: LiveGameData['events']['Events'],
  allPlayers?: LivePlayer[],
  timings: ObjectiveTimingsConfig = getSeasonRules().objectiveTimings
): ObjectiveWindow[] {
  const windows: ObjectiveWindow[] = [];

  // 1. Scuttle Crab
  if (gameTime < timings.scuttleInitialSec + 30) {
    const remaining = Math.max(0, timings.scuttleInitialSec - gameTime);
    const scuttleClock = formatClock(timings.scuttleInitialSec);
    windows.push({
      id: 'scuttle',
      name: 'Rift Scuttler',
      status: remaining === 0 ? 'live' : remaining <= 30 ? 'prep_vision' : 'upcoming',
      secondsRemaining: remaining,
      nextSpawnFormatted: scuttleClock,
      priority: remaining <= 30 ? 'high' : 'medium',
      actionText:
        remaining === 0
          ? 'Scuttle is LIVE — contest with lane priority or trade opposite crab.'
          : `Finish clear with 1 Smite charge saved for ${scuttleClock} Scuttle.`,
    });
  }

  // 2. Dragon
  const dragonKills = events.filter((e) => e.EventName === 'DragonKill');
  const lastDragonKill =
    dragonKills.length > 0
      ? dragonKills.reduce((latest, cur) => (cur.EventTime > latest.EventTime ? cur : latest))
      : null;

  let orderDragons = 0;
  let chaosDragons = 0;
  if (allPlayers && allPlayers.length > 0) {
    const teamByKiller = new Map<string, 'ORDER' | 'CHAOS'>();
    for (const p of allPlayers) {
      if (p.summonerName) teamByKiller.set(p.summonerName, p.team);
      if (p.riotIdGameName) teamByKiller.set(p.riotIdGameName, p.team);
      if (p.riotId) teamByKiller.set(p.riotId, p.team);
    }
    for (const dk of dragonKills) {
      const killerTeam = dk.KillerName ? teamByKiller.get(dk.KillerName) : undefined;
      if (killerTeam === 'ORDER') orderDragons += 1;
      else if (killerTeam === 'CHAOS') chaosDragons += 1;
    }
  }
  const hasExplicitElderKill = dragonKills.some(
    (d) => d.DragonType?.toLowerCase() === 'elder'
  );
  const maxTeamDragons = Math.max(orderDragons, chaosDragons);
  const isElderCandidate =
    hasExplicitElderKill ||
    (maxTeamDragons > 0 ? maxTeamDragons >= 4 : dragonKills.length >= 7);
  const isSoulPoint = !isElderCandidate && maxTeamDragons === 3;
  const dragonRespawnSec =
    lastDragonKill?.DragonType?.toLowerCase() === 'elder' || isElderCandidate
      ? timings.elderRespawnSec
      : timings.dragonRespawnSec;
  const nextDragonSpawn =
    lastDragonKill !== null
      ? lastDragonKill.EventTime + dragonRespawnSec
      : timings.dragonFirstSpawnSec;
  const dragonRem = Math.max(0, nextDragonSpawn - gameTime);

  windows.push({
    id: 'dragon',
    name: isElderCandidate
      ? 'Elder Dragon'
      : isSoulPoint
        ? 'Soul Point Dragon'
        : 'Elemental Dragon',
    status: dragonRem === 0 ? 'live' : dragonRem <= 60 ? 'prep_vision' : 'upcoming',
    secondsRemaining: dragonRem,
    nextSpawnFormatted: formatClock(nextDragonSpawn),
    priority: dragonRem <= 60 || isElderCandidate ? 'critical' : 'high',
    actionText:
      dragonRem === 0
        ? 'Dragon is UP — check bot/mid wave push before starting.'
        : dragonRem <= 60
          ? 'Recall, buy Control Ward, sweep pit & river 45s early.'
          : 'Cycle camps toward bot side ahead of Dragon spawn.',
  });

  // 2. Top River Objective Progression: Voidgrubs (8:00–14:45) -> Rift Herald (15:00–19:45) -> Baron Nashor (20:00+)
  const voidgrubKills = events.filter((e) => e.EventName === 'HordeKill');
  const heraldKills = events.filter((e) => e.EventName === 'HeraldKill');
  const baronKills = events.filter((e) => e.EventName === 'BaronKill');
  const voidgrubsDespawnSec =
    timings.voidgrubsDespawnSec ??
    Math.max(timings.voidgrubsSpawnSec + 60, timings.heraldSpawnSec - 15);

  if (gameTime < timings.heraldSpawnSec) {
    const grubsSpawn = timings.voidgrubsSpawnSec;
    const grubRem = Math.max(0, grubsSpawn - gameTime);
    const grubsClock = formatClock(grubsSpawn);
    if (gameTime < voidgrubsDespawnSec && voidgrubKills.length < 3) {
      windows.push({
        id: 'voidgrubs',
        name: 'Voidgrubs',
        status: grubRem === 0 ? 'live' : grubRem <= 50 ? 'prep_vision' : 'upcoming',
        secondsRemaining: grubRem,
        nextSpawnFormatted: grubsClock,
        priority: grubRem <= 50 ? 'high' : 'medium',
        actionText:
          grubRem === 0
            ? `Voidgrubs LIVE (despawn ${formatClock(voidgrubsDespawnSec)}) — secure all 3 grubs for turret siege.`
            : `Path top-side with top/mid prio before ${grubsClock} Voidgrubs.`,
      });
    } else {
      const heraldRem = Math.max(0, timings.heraldSpawnSec - gameTime);
      const heraldClock = formatClock(timings.heraldSpawnSec);
      windows.push({
        id: 'herald',
        name: 'Rift Herald',
        status: heraldRem <= 60 ? 'prep_vision' : 'upcoming',
        secondsRemaining: heraldRem,
        nextSpawnFormatted: heraldClock,
        priority: heraldRem <= 60 ? 'high' : 'medium',
        actionText: `Prepare Top river vision for ${heraldClock} Rift Herald spawn.`,
      });
    }
  } else if (gameTime < timings.heraldDespawnSec && heraldKills.length === 0) {
    windows.push({
      id: 'herald',
      name: 'Rift Herald',
      status: 'live',
      secondsRemaining: 0,
      nextSpawnFormatted: formatClock(timings.heraldSpawnSec),
      priority: 'high',
      actionText: `Rift Herald LIVE (despawns ${formatClock(timings.heraldDespawnSec)}) — use to crack Mid Tier-1 turret.`,
    });
  } else {
    const lastBaron =
      baronKills.length > 0 ? Math.max(...baronKills.map((e) => e.EventTime)) : null;
    const nextBaron =
      lastBaron !== null
        ? Math.max(timings.baronSpawnSec, lastBaron + timings.baronRespawnSec)
        : timings.baronSpawnSec;
    const baronRem = Math.max(0, nextBaron - gameTime);
    windows.push({
      id: 'baron',
      name: 'Baron Nashor',
      status: baronRem === 0 ? 'live' : baronRem <= 65 ? 'prep_vision' : 'upcoming',
      secondsRemaining: baronRem,
      nextSpawnFormatted: formatClock(nextBaron),
      priority: baronRem <= 65 ? 'critical' : 'high',
      actionText:
        baronRem === 0
          ? 'Baron is LIVE — sweep pit, bait or take after a pick / TP disadvantage.'
          : baronRem <= 65
            ? 'Clear Baron river vision & hold Control Ward + Smite.'
            : 'Keep top-side waves pushed while Baron timer winds down.',
    });
  }

  return windows.sort((a, b) => a.secondsRemaining - b.secondsRemaining);
}

export function assessLiveThreats(
  enemies: LivePlayer[],
  allies: LivePlayer[] = [],
  selfPlayer?: LivePlayer | null
): ThreatAssessment {
  let healingSources = 0;
  let apCarryScore = 0;
  let adCarryScore = 0;
  let critUsers = 0;
  let tankCount = 0;
  let armorStackerCount = 0;
  let mrStackerCount = 0;
  let totalEnemyBonusArmor = 0;
  let totalEnemyBonusMr = 0;
  let heavyCcCount = 0;
  let suppressionCount = 0;
  let singleFedApCarry: string | null = null;
  let singleFedAdCarry: string | null = null;

  const avgLevel =
    enemies.length > 0
      ? enemies.reduce((sum, p) => sum + p.level, 0) / enemies.length
      : 1;

  const analyzedEnemies = enemies
    .map((e) => analyzeLivePlayer(e, avgLevel))
    .sort((a, b) => b.threatScore - a.threatScore);
  const reasons: string[] = [];

  for (const intel of analyzedEnemies) {
    const enemy = intel.player;
    const meta = intel.meta;
    const kills = enemy.scores.kills;
    const itemIds = enemy.items.map((i) => i.itemID);

    if (meta?.hasHeavyHealing || intel.hasHealingItem) {
      healingSources += 1;
    }

    const isHyperFed =
      (intel.threatScore >= 6.5 && (kills >= 4 || intel.completedItems >= 2)) || kills >= 6;

    if (intel.damageType === 'ap') {
      apCarryScore += 1 + (intel.completedItems >= 2 ? 0.5 : 0) + (kills >= 4 ? 1.5 : 0);
      if (isHyperFed && !singleFedApCarry) {
        singleFedApCarry = enemy.championName;
      }
    } else if (intel.damageType === 'ad') {
      adCarryScore += 1 + (intel.completedItems >= 2 ? 0.5 : 0) + (kills >= 4 ? 1.5 : 0);
      if (isHyperFed && !singleFedAdCarry) {
        singleFedAdCarry = enemy.championName;
      }
    } else if (intel.damageType === 'hybrid') {
      apCarryScore += 0.8 + (intel.completedItems >= 2 ? 0.4 : 0);
      adCarryScore += 0.8 + (intel.completedItems >= 2 ? 0.4 : 0);
      if (isHyperFed) {
        if (intel.bonusAp >= intel.bonusAd && !singleFedApCarry) {
          singleFedApCarry = enemy.championName;
        } else if (intel.bonusAd > intel.bonusAp && !singleFedAdCarry) {
          singleFedAdCarry = enemy.championName;
        }
      }
    }

    if (intel.hasCrit || meta?.championClass === 'marksman') {
      critUsers += kills >= 3 || intel.completedItems >= 2 ? 2 : 1;
    }

    totalEnemyBonusArmor += intel.bonusArmor;
    totalEnemyBonusMr += intel.bonusMr;
    if (intel.bonusArmor >= 75 || (meta?.championClass === 'tank' && intel.bonusArmor >= 40)) {
      armorStackerCount += 1;
    }
    if (intel.bonusMr >= 65) {
      mrStackerCount += 1;
    }

    if (
      meta?.championClass === 'tank' ||
      itemIds.some((id) => TANK_THREAT_ITEM_IDS.has(id))
    ) {
      tankCount += 1;
    }

    if ((meta?.hardCcScore ?? 0) >= 7) {
      heavyCcCount += 1;
    }
    if (intel.isSuppressionChamp) {
      suppressionCount += 1;
    }
  }

  const otherAllies = allies
    .filter((a) => a !== selfPlayer)
    .map((a) => analyzeLivePlayer(a, avgLevel));
  const allyAntiHealCount = otherAllies.filter((a) => a.hasAntiHealItem).length;
  const allyShredCount = otherAllies.filter((a) => a.hasArmorShredItem).length;

  const healingThreat = healingSources >= 2;
  const apThreat = apCarryScore >= 3 || singleFedApCarry !== null;
  const adThreat = adCarryScore >= 3 || singleFedAdCarry !== null;
  const critThreat = critUsers >= 3;
  const armorStackingThreat = armorStackerCount >= 2 || totalEnemyBonusArmor >= 150;
  const mrStackingThreat = mrStackerCount >= 2 || totalEnemyBonusMr >= 120;
  const tankThreat = tankCount >= 2 || armorStackingThreat;
  const ccThreat = heavyCcCount >= 2;
  const suppressionThreat = suppressionCount >= 1;

  if (healingThreat) {
    reasons.push(
      allyAntiHealCount >= 1 && healingSources < 3
        ? 'Heavy healing enemies (ally already holds Anti-Heal)'
        : 'Multiple heavy-healing enemies detected -> Anti-Heal value high'
    );
  }
  if (apThreat) {
    reasons.push(
      singleFedApCarry
        ? `Fed AP carry (${singleFedApCarry}) -> Prioritize Magic Resist`
        : 'High/fed enemy AP damage -> Prioritize Magic Resist'
    );
  }
  if (adThreat) {
    reasons.push(
      singleFedAdCarry
        ? `Fed AD carry (${singleFedAdCarry}) -> Prioritize Armor / Anti-Burst`
        : 'High/fed enemy AD damage -> Prioritize Armor / Anti-Burst'
    );
  }
  if (critThreat) reasons.push('Fed Crit threats -> Randuin’s Omen / Plated Steelcaps value');
  if (armorStackingThreat) {
    reasons.push('Enemy armor stacking -> Percent Armor Pen needed');
  } else if (tankThreat) {
    reasons.push('2+ frontline tanks -> Percent Armor/Magic Pen needed');
  }
  if (mrStackingThreat) reasons.push('Enemy MR stacking -> Magic Penetration / Void Staff value');
  if (ccThreat) reasons.push('Heavy hard CC -> Mercury’s Treads / Tenacity recommended');

  if (reasons.length === 0) {
    reasons.push('Balanced enemy threat profile -> Follow optimal core scaling path');
  }

  const topThreats = analyzedEnemies
    .filter((i) => i.threatScore >= 2.5 || i.completedItems >= 1)
    .sort((a, b) => b.threatScore - a.threatScore)
    .slice(0, 2)
    .map((i) => ({
      championName: i.player.championName,
      threatScore: i.threatScore,
      damageType: i.damageType,
      completedItems: i.completedItems,
      level: i.player.level,
      kda: `${i.player.scores.kills}/${i.player.scores.deaths}/${i.player.scores.assists}`,
    }));

  return {
    healingThreat,
    apThreat,
    adThreat,
    critThreat,
    tankThreat,
    ccThreat,
    armorStackingThreat,
    mrStackingThreat,
    suppressionThreat,
    allyAntiHealCount,
    allyShredCount,
    topThreats,
    reasons,
  };
}

function makeRecommendation(
  itemId: number,
  reason: string,
  currentGold: number,
  ownedItems: ReadonlyArray<LiveItem> = []
): ItemRecommendation | null {
  const item = resolveItemMetadata(itemId);
  if (!item) return null;
  const goldCalc = computeGoldToComplete(itemId, ownedItems, currentGold);
  const affordableComponents = goldCalc.missingComponentIds
    .map((id) => resolveComponentMetadata(id))
    .filter(
      (comp): comp is ItemMetadata => comp !== undefined && comp.cost <= currentGold
    );

  return {
    item,
    reason,
    affordableNow: item.cost > 0 ? goldCalc.goldNeeded === 0 : currentGold >= item.cost,
    goldNeeded: goldCalc.goldNeeded,
    ownedComponentGold: goldCalc.ownedComponentGold,
    affordableComponents,
  };
}

export function computeAdaptiveBuild(
  liveData: LiveGameData,
  profileOverride?: JungleChampionProfile
): AdaptiveBuildPlan {
  const selfPlayer = resolveSelfPlayer(liveData);
  const matchState = extractLiveMatchState(liveData);

  const profile =
    profileOverride ??
    (selfPlayer
      ? findJungleChampionByName(selfPlayer.championName) ??
        (selfPlayer.rawChampionName
          ? findJungleChampionByName(
              selfPlayer.rawChampionName.replace(/^game_character_displayname_/i, '')
            )
          : undefined)
      : undefined);

  const allies = selfPlayer
    ? liveData.allPlayers.filter((p) => p.team === selfPlayer.team)
    : [];
  const enemies = selfPlayer
    ? liveData.allPlayers.filter((p) => p.team !== selfPlayer.team)
    : [];
  const threats = assessLiveThreats(enemies, allies, selfPlayer);

  const rawSelfItems = selfPlayer?.items ?? [];
  const nonTrinketItems = getNonTrinketItems(selfPlayer?.items);
  const ownedIds = new Set(nonTrinketItems.map((i) => i.itemID));
  if (liveData.inferredOwnedBoot?.itemID && liveData.inferredOwnedBoot.itemID > 0) {
    ownedIds.add(liveData.inferredOwnedBoot.itemID);
  }
  const ownedTrinketId = rawSelfItems.find((i) => i.slot === 6)?.itemID;
  const currentGold = Math.floor(liveData.activePlayer.currentGold);
  const gameTime = liveData.gameData.gameTime;

  const isAp = profile?.damageProfile === 'ap';
  const isTank = profile?.damageProfile === 'tank';

  // Count completed non-boot, non-consumable items (~>= 2400g)
  const completedMajorItems = nonTrinketItems.filter(
    (item) =>
      item.price >= 2400 &&
      !isBootItem(item) &&
      !ITEM_CATALOG[item.itemID]?.tags.includes('boots')
  ).length;
  const ownedBoots =
    findOwnedBootItem(selfPlayer?.items, liveData.inferredOwnedBoot) ??
    nonTrinketItems.find((item) => ITEM_CATALOG[item.itemID]?.tags.includes('boots'));
  const ownsCompletedBoots =
    hasCompletedBoots(selfPlayer?.items, liveData.inferredOwnedBoot) ||
    nonTrinketItems.some(
      (item) => ITEM_CATALOG[item.itemID]?.tags.includes('boots') && item.itemID !== 1001 && item.itemID !== 2422
    );
  const occupiedSlots = nonTrinketItems.length;
  const isFullBuild =
    completedMajorItems >= 5 && (occupiedSlots >= 6 || Boolean(ownedBoots));

  // Build adaptive candidate queue
  const queueIds: Array<{ id: number; reason: string }> = [];

  let resolvedProfileBuild = profile
    ? resolveChampionBuildForProfile(profile.championId, profile, 'JUNGLE')
    : null;

  // Select Kayn form variant (Shadow Assassin vs Rhaast) from live runes, items, or enemy comp
  if (profile?.championId === 141 && profile.formVariants && profile.formVariants.length >= 2) {
    const keystoneId = liveData.activePlayer.fullRunes?.keystone?.id;
    const hasAssassinItems = [...ownedIds].some((id) => KAYN_ASSASSIN_ITEM_IDS.has(id));
    const hasRhaastItems = [...ownedIds].some((id) => KAYN_RHAAST_ITEM_IDS.has(id));
    const wantsAssassin =
      keystoneId === 8128 ||
      (hasAssassinItems && !hasRhaastItems) ||
      (!hasRhaastItems && !threats.tankThreat && !threats.armorStackingThreat);
    const chosenVariant = profile.formVariants.find((v) =>
      wantsAssassin ? v.id === 'shadow_assassin' : v.id === 'rhaast'
    );
    if (chosenVariant) {
      resolvedProfileBuild = {
        coreItemIds: chosenVariant.coreItemIds,
        situationalItemIds: chosenVariant.situationalItemIds,
        bootItemId: chosenVariant.bootItemId,
        filteredItemIds: resolvedProfileBuild?.filteredItemIds ?? [],
      };
    }
  }

  if (resolvedProfileBuild) {
    // Core items first (filtered against active patch-pack overrides & live Data Dragon availability)
    for (const coreId of resolvedProfileBuild.coreItemIds) {
      if (!ownedIds.has(coreId)) {
        queueIds.push({
          id: coreId,
          reason: ITEM_CATALOG[coreId]?.shortReason ?? 'Core jungle spike',
        });
      }
    }

    // Boot choice reacts to threats
    if (!ownsCompletedBoots) {
      let bootId = resolvedProfileBuild.bootItemId;
      let bootReason = 'Recommended mobility & spike boots';
      if (threats.ccThreat || threats.apThreat) {
        bootId = 3111;
        bootReason = 'Enemy heavy CC / AP -> Mercury’s Treads for Tenacity & MR';
      } else if (threats.adThreat || threats.critThreat) {
        bootId = 3047;
        bootReason = 'Fed AD / Auto-attackers -> Plated Steelcaps';
      }
      if (isItemAvailableInLivePatch(bootId)) {
        queueIds.splice(1, 0, { id: bootId, reason: bootReason });
      }
    }
  }

  // Threat-reactive situational injections
  const hasAntiHeal = [...ownedIds].some((id) => ANTI_HEAL_ITEM_IDS.has(id));
  const allyCoversAntiHeal = (threats.allyAntiHealCount ?? 0) >= 1;
  if (threats.healingThreat && !hasAntiHeal) {
    const antiHealId = isTank ? 3075 : isAp ? 3165 : 6609;
    if (completedMajorItems >= 1 && !allyCoversAntiHeal) {
      queueIds.unshift({
        id: antiHealId,
        reason: 'Reactive pivot: Enemy comp has heavy healing/sustain',
      });
    } else if (allyCoversAntiHeal) {
      const compId = isTank ? 3076 : isAp ? 3916 : 3123;
      queueIds.push({
        id: compId,
        reason: 'Ally already holds Anti-Heal -> cheap GW component suffices',
      });
    } else {
      // Never rush full Anti-Heal ahead of Core Item 1
      queueIds.splice(Math.min(1, queueIds.length), 0, {
        id: antiHealId,
        reason: 'After Core 1: Enemy comp has heavy healing/sustain',
      });
    }
  }

  const defensivePivots: Array<{ id: number; reason: string }> = [];
  const hasMr = [...ownedIds].some((id) => MR_ITEM_IDS.has(id));
  if (threats.apThreat && !hasMr) {
    let mrId = 2504;
    let mrReason = 'Reactive pivot: Enemy AP carries are fed';
    if (isAp) {
      if (!hasExclusiveConflict(3102, ownedIds, { allowComponentUpgrade: true })) {
        mrId = 3102;
      } else if (!hasExclusiveConflict(8020, ownedIds, { allowComponentUpgrade: true })) {
        mrId = 8020;
        mrReason = 'Reactive pivot: Enemy AP carries are fed (Abyssal avoids Annul conflict)';
      }
    } else if (!isTank) {
      if (!hasExclusiveConflict(3156, ownedIds, { allowComponentUpgrade: true })) {
        mrId = 3156;
        // Replace any queued conflicting Lifeline core (e.g. Sterak's 3053) with Maw vs fed AP
        for (let i = queueIds.length - 1; i >= 0; i--) {
          if (hasExclusiveConflict(queueIds[i]!.id, [3156], { allowComponentUpgrade: false })) {
            queueIds.splice(i, 1);
          }
        }
      } else {
        mrId = 2504;
        mrReason = 'Reactive pivot: Fed AP threat (Kaenic avoids Lifeline conflict)';
      }
    }
    if (!hasExclusiveConflict(mrId, ownedIds, { allowComponentUpgrade: true })) {
      defensivePivots.push({
        id: mrId,
        reason: mrReason,
      });
    }
  }

  const hasArmor = [...ownedIds].some((id) => ARMOR_ITEM_IDS.has(id));
  if ((threats.adThreat || threats.critThreat) && !hasArmor) {
    const armorId = threats.critThreat || isTank ? 3143 : isAp ? 3157 : 6333;
    if (!hasExclusiveConflict(armorId, ownedIds, { allowComponentUpgrade: true })) {
      defensivePivots.push({
        id: armorId,
        reason: threats.critThreat
          ? 'Reactive pivot: Reduce fed enemy Crit damage'
          : 'Reactive pivot: Survive fed AD burst',
      });
    }
  }

  if (matchState.gameStateTone === 'behind' && completedMajorItems >= 1 && defensivePivots.length > 0) {
    queueIds.unshift(...defensivePivots);
  } else {
    queueIds.push(...defensivePivots);
  }

  const hasPen = [...ownedIds].some((id) =>
    isAp ? MAGIC_PEN_ITEM_IDS.has(id) : ARMOR_PEN_ITEM_IDS.has(id)
  );
  if (!hasPen) {
    let penPivot: { id: number; reason: string } | null = null;
    if (isAp && threats.mrStackingThreat) {
      if (!hasExclusiveConflict(3135, ownedIds, { allowComponentUpgrade: true })) {
        penPivot = {
          id: 3135,
          reason: 'Reactive pivot: Void Staff shreds enemy MR stacking',
        };
      }
    } else if (!isAp && (threats.tankThreat || threats.armorStackingThreat)) {
      const preferSerylda =
        ((threats.allyShredCount ?? 0) >= 1 || ownedIds.has(3035)) &&
        isItemAvailableInLivePatch(6694);
      const penId = preferSerylda ? 6694 : 3071;
      if (!hasExclusiveConflict(penId, ownedIds, { allowComponentUpgrade: true })) {
        penPivot = {
          id: penId,
          reason:
            penId === 6694
              ? ownedIds.has(3035)
                ? 'Last Whisper owned -> upgrade to Serylda’s Grudge for % Armor Pen'
                : 'Ally owns Cleaver -> Serylda’s Grudge adds personal % Armor Pen'
              : 'Reactive pivot: Shred stacking enemy armor tanks',
        };
      }
    }
    if (penPivot) {
      const insertAt =
        threats.armorStackingThreat || threats.mrStackingThreat
          ? Math.min(3, queueIds.length)
          : queueIds.length;
      queueIds.splice(insertAt, 0, penPivot);
    }
  }

  if (resolvedProfileBuild) {
    for (const sitId of resolvedProfileBuild.situationalItemIds) {
      if (!ownedIds.has(sitId) && !queueIds.some((q) => q.id === sitId)) {
        queueIds.push({
          id: sitId,
          reason: ITEM_CATALOG[sitId]?.shortReason ?? 'Situational late-game power',
        });
      }
    }
  }

  // Deduplicate & enforce shop-group mutual exclusivity & Spellblade non-stacking
  const seen = new Set<number>();
  const recommendations: ItemRecommendation[] = [];
  for (const entry of queueIds) {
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
    const rec = makeRecommendation(entry.id, entry.reason, currentGold, rawSelfItems);
    if (rec) recommendations.push(rec);
  }

  // Trinket advice
  const oracle = ITEM_CATALOG[3364]!;
  const stealth = ITEM_CATALOG[3340]!;
  const farsight = ITEM_CATALOG[3363]!;

  const selfTeam = selfPlayer?.team;
  const allyKills = liveData.allPlayers
    .filter((p) => p.team === selfTeam)
    .reduce((sum, p) => sum + p.scores.kills, 0);
  const enemyKills = enemies.reduce((sum, p) => sum + p.scores.kills, 0);

  const keepsWardForHop = profile ? WARD_HOP_CHAMPION_IDS.has(profile.championId) : false;

  let trinketAdvice = {
    item: stealth,
    reason: keepsWardForHop
      ? 'Keep Stealth Ward for W/Q ward-hop mobility and escapes; clear vision with Control Wards.'
      : 'Keep Stealth Ward for 1:15 tracking & early river protection.',
  };
  if (
    !keepsWardForHop &&
    gameTime >= 260 &&
    ownedTrinketId !== 3364 &&
    !(gameTime > 1500 && enemyKills - allyKills >= 8)
  ) {
    trinketAdvice = {
      item: oracle,
      reason: 'Switch to Oracle Lens to sweep gank bushes and deny Dragon/Baron pit vision.',
    };
  } else if (!keepsWardForHop && gameTime > 1500 && enemyKills - allyKills >= 8) {
    trinketAdvice = {
      item: farsight,
      reason: 'Behind late-game: Farsight checks Baron/Elder safely without face-checking.',
    };
  } else if (!keepsWardForHop && ownedTrinketId === 3364) {
    trinketAdvice = {
      item: oracle,
      reason: 'Oracle Lens active — sweep before every objective and lane flank.',
    };
  }

  // Consumable advice
  const consumableAdvice: AdaptiveBuildPlan['consumableAdvice'] = [];
  if (gameTime < 450 && occupiedSlots < 6) {
    consumableAdvice.push({
      item: ITEM_CATALOG[2003]!,
      reason: 'Keep HP topped for early river skirmishes.',
    });
  }
  if (occupiedSlots < 6 && currentGold >= 75) {
    consumableAdvice.push({
      item: ITEM_CATALOG[2055]!,
      reason: 'Buy a Control Ward before recalling for Dragon/Grubs/Baron setup.',
    });
  }
  if (isFullBuild || gameTime >= 1800) {
    const elixirId = isTank ? 2138 : isAp ? 2139 : 2140;
    consumableAdvice.push({
      item: ITEM_CATALOG[elixirId]!,
      reason: 'Pop an Elixir before decisive Baron/Elder teamfights.',
    });
  }

  // Full build alternative swaps (respecting exclusive item groups against kept items)
  const fullBuildAlternatives: AdaptiveBuildPlan['fullBuildAlternatives'] = [];
  if (isFullBuild) {
    if (ownedBoots) {
      const afterBootSale = new Set([...ownedIds].filter((id) => id !== ownedBoots.itemID));
      const bootSwapCandidates = [
        profile?.fullBuildBootReplacementId,
        ...(isAp ? [3089, 3102, 3157] : isTank ? [3742, 3143, 2504] : [3742, 3181, 6333, 3026]),
      ].filter((id): id is number => typeof id === 'number');
      const bootSwapId = bootSwapCandidates.find(
        (id) =>
          Boolean(ITEM_CATALOG[id]) &&
          isItemAvailableInLivePatch(id) &&
          !hasExclusiveConflict(id, afterBootSale, { allowComponentUpgrade: true })
      );
      if (bootSwapId !== undefined) {
        fullBuildAlternatives.push({
          replaceTarget: ownedBoots.displayName,
          recommendedItem: ITEM_CATALOG[bootSwapId]!,
          reason:
            'At 6 items + excess gold: swap Boots for a Move-Speed + combat legendary item.',
        });
      }
    }
    if (ownedIds.has(3026)) {
      const afterGaSale = new Set([...ownedIds].filter((id) => id !== 3026));
      const gaSwapCandidates = threats.apThreat
        ? [3156, 2504, 6333, 3053, 3143]
        : [3053, 6333, 3143, 2504, 3156];
      const gaSwapId = gaSwapCandidates.find(
        (id) =>
          Boolean(ITEM_CATALOG[id]) &&
          isItemAvailableInLivePatch(id) &&
          !hasExclusiveConflict(id, afterGaSale, { allowComponentUpgrade: true })
      );
      if (gaSwapId !== undefined) {
        fullBuildAlternatives.push({
          replaceTarget: 'Guardian Angel (if on 5m cooldown)',
          recommendedItem: ITEM_CATALOG[gaSwapId]!,
          reason: 'While GA revive is on cooldown, swap to a defensive item for the final fight.',
        });
      }
    } else if (
      !ownedIds.has(3026) &&
      !isAp &&
      !isTank &&
      !hasExclusiveConflict(3026, ownedIds, { allowComponentUpgrade: true })
    ) {
      fullBuildAlternatives.push({
        replaceTarget: 'Lowest-impact situational item',
        recommendedItem: ITEM_CATALOG[3026]!,
        reason: 'Consider Guardian Angel for game-deciding Elder/Baron teamfights.',
      });
    }
  }

  const recommendedPetItem =
    profile?.recommendedJunglePet !== undefined
      ? ITEM_CATALOG[profile.recommendedJunglePet]
      : undefined;
  const ownsPetItem = ownedIds.has(1101) || ownedIds.has(1102) || ownedIds.has(1103);
  const primalTreats = getSeasonRules().smiteThresholds.primalStacks;
  const junglePetAdvice = recommendedPetItem
    ? {
        item: recommendedPetItem,
        reason: ownsPetItem
          ? `Jungle companion equipped — farm ${primalTreats} treats for evolved Smite upgrade.`
          : 'Recommended starter companion at 0:00 for optimal clear tempo & teamfights.',
      }
    : undefined;

  return {
    threats,
    nextItem: recommendations[0] ?? null,
    upcomingQueue: recommendations.slice(1, 4),
    junglePetAdvice,
    trinketAdvice,
    consumableAdvice,
    isFullBuild,
    fullBuildAlternatives,
    gameStateTone: matchState.gameStateTone,
    teamItemGoldDelta: matchState.teamItemGoldDelta,
  };
}

/**
 * Evaluates up to 2 capped personalized live guardrails strictly from public
 * Live Client scoreboard metrics paired with Confirmed personal EWM weaknesses.
 */
export function computePersonalizedLiveGuardrails(
  ctx: PersonalLiveGuardrailContext,
  maxGuardrails = 2
): MacroCue[] {
  const learning = ctx.personalLearning;
  const cap = Math.max(0, Math.min(2, maxGuardrails));
  if (!learning || cap <= 0) return [];
  const confirmedSet = new Set(
    learning.signatures.filter((s) => s.status === 'confirmed').map((s) => s.detectorId)
  );
  if (confirmedSet.size === 0) return [];

  const guardrails: MacroCue[] = [];
  const nextObj = ctx.objectives.find((o) => o.secondsRemaining > 0);

  if (
    confirmedSet.has('pre_obj_death') &&
    nextObj &&
    nextObj.secondsRemaining <= 90
  ) {
    const secs = Math.round(nextObj.secondsRemaining);
    guardrails.push({
      id: 'personal-pre-obj-guard',
      category: 'objective',
      priority: 'urgent',
      score: 84,
      tag: 'GUARDRAIL',
      source: 'personal_guardrail',
      title: `Guardrail: Hold flash/position before ${nextObj.name} (${secs}s)`,
      detail: `Confirmed pre-objective death pattern (${learning.baselines.preObjectiveDeaths.shrunkBaseline}/g EWM). Reset early with Support before entering fog.`,
    });
  }

  if (confirmedSet.has('blind_river_vision') && ctx.gameTime >= 420) {
    const wardPerMin = ctx.wardScore / Math.max(1, ctx.gameTime / 60);
    if (wardPerMin < 0.75) {
      guardrails.push({
        id: 'personal-vision-guard',
        category: 'vision',
        priority: 'high',
        score: 72,
        tag: 'GUARDRAIL',
        source: 'personal_guardrail',
        title: `Guardrail: River setup behind (${wardPerMin.toFixed(2)} ward/min)`,
        detail:
          'Confirmed blind-river leak: pick up 1 Control Ward on base and sweep pit approach first.',
      });
    }
  }

  if (confirmedSet.has('midgame_farm_drop') && ctx.gameTime >= 600) {
    const csPerMin = ctx.creepScore / Math.max(1, ctx.gameTime / 60);
    const farmFloor = Math.max(5.7, learning.baselines.csPerMin.priorTarget - 0.5);
    if (csPerMin < farmFloor) {
      guardrails.push({
        id: 'personal-farm-guard',
        category: 'clear',
        priority: 'high',
        score: 69,
        tag: 'GUARDRAIL',
        source: 'personal_guardrail',
        title: `Guardrail: Rebuild camp tempo (${csPerMin.toFixed(1)} CS/min)`,
        detail:
          'Confirmed mid-game farm drop: cycle spawned quadrant camps before shadowing even skirmishes.',
      });
    }
  }

  return guardrails.slice(0, cap);
}

export function computeMacroGuidance(
  liveData: LiveGameData,
  winPlan: WinConditionPlan | null,
  objectives: ObjectiveWindow[],
  personalLearning?: PersonalLearningSnapshot | null,
  buildPlan?: AdaptiveBuildPlan | null
): MacroCue[] {
  const gameTime = liveData.gameData.gameTime;
  const selfPlayer = resolveSelfPlayer(liveData);
  const currentGold = Math.floor(liveData.activePlayer.currentGold);
  const matchState = extractLiveMatchState(liveData);
  const resolvedBuild = buildPlan ?? computeAdaptiveBuild(liveData);
  const cues: MacroCue[] = [];
  const topObjective = pickObjectiveTargetLabel(objectives) ?? objectives[0];

  // 1. High-leverage public live-activity windows (Ace, Baron/Elder buff, JG dead, numbers)
  if (matchState.recentAce) {
    cues.push({
      id: 'recent-ace',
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
          ? 'All 5 enemy champs are on respawn timers; map objectives and open turrets are exposed.'
          : 'Incoming waves threaten outer turrets until allied respawn timers complete.',
    });
  }

  if (matchState.activeElderBuff) {
    const secs = matchState.activeElderBuff.secondsRemaining;
    cues.push({
      id: 'active-elder-buff',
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
          ? 'Aspect of the Dragon execute burn favors 5v5 Baron or base sieges during buff duration.'
          : 'Sub-20% execute threat active against your team while Elder buff remains.',
    });
  } else if (matchState.activeBaronBuff) {
    const secs = matchState.activeBaronBuff.secondsRemaining;
    cues.push({
      id: 'active-baron-buff',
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
          ? 'Empowered allied cannon waves accelerate tier-2 and inhibitor siege pacing.'
          : 'Empowered enemy waves push lanes while vision around outer fog is contested.',
    });
  }

  if (matchState.deadEnemyJungler && matchState.deadEnemyJungler.player.respawnTimer >= 8) {
    const jgName = matchState.deadEnemyJungler.player.championName;
    const respawn = Math.ceil(matchState.deadEnemyJungler.player.respawnTimer);
    if (topObjective && (topObjective.status === 'live' || topObjective.secondsRemaining <= 25)) {
      cues.push({
        id: 'enemy-jg-dead-obj',
        category: 'objective',
        priority: 'urgent',
        score: 92,
        tag: `JG DOWN ${respawn}s`,
        source: 'standard',
        title: `Enemy ${jgName} down (${respawn}s) — Smite offline for ${topObjective.name}`,
        detail: `No enemy Smite contest window for ${respawn}s while allied lanes hold wave priority.`,
      });
    } else if (respawn >= 12) {
      cues.push({
        id: 'enemy-jg-dead-invade',
        category: 'invade',
        priority: 'high',
        score: 76,
        tag: `JG DOWN ${respawn}s`,
        source: 'standard',
        title: `Enemy ${jgName} down (${respawn}s) — jungle presence offline`,
        detail: `${respawn}s window without enemy jungle counter-gank or quadrant contest threat.`,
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
      const respawnNote = longestDead
        ? `${longestDead.player.championName} out ${Math.ceil(longestDead.player.respawnTimer)}s`
        : 'numbers edge';
      cues.push({
        id: 'man-advantage-obj',
        category: 'objective',
        priority: 'urgent',
        score: 90,
        tag: `${matchState.aliveAllies}v${matchState.aliveEnemies}`,
        source: 'standard',
        title: `${matchState.aliveAllies}v${matchState.aliveEnemies} numbers advantage around ${topObjective.name}`,
        detail: `Map state (${respawnNote}) favors wave priority and vision control around pit.`,
      });
    } else if (
      (teamNumDiff <= -1 || matchState.deadAllyJungler) &&
      topObjective &&
      (topObjective.status === 'live' || topObjective.secondsRemaining <= 30)
    ) {
      cues.push({
        id: 'outnumbered-caution',
        category: 'objective',
        priority: 'urgent',
        score: 88,
        tag: `${matchState.aliveAllies}v${matchState.aliveEnemies}`,
        source: 'standard',
        title: `${matchState.aliveAllies}v${matchState.aliveEnemies} numbers deficit near ${topObjective.name}`,
        detail: 'Low-odds 50/50 pit contest; cross-map camp/wave trades preserve steady income.',
      });
    }
  }

  if (matchState.activeInhibDown) {
    const inhib = matchState.activeInhibDown;
    cues.push({
      id: 'inhib-window',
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
          ? 'Super minions auto-pressure that lane, drawing defender tempo away from neutral pits.'
          : 'Super-minion pressure in base requires waveclear balance before river contests.',
    });
  }

  // 2. Low-HP reset warning before objective (skip when already dead with 0 HP)
  if (
    !matchState.self?.player.isDead &&
    matchState.selfHpPct < 0.42 &&
    gameTime >= 150 &&
    topObjective &&
    topObjective.secondsRemaining <= 75
  ) {
    cues.push({
      id: 'low-hp-reset',
      category: 'clear',
      priority: 'urgent',
      score: 86,
      tag: `${Math.round(matchState.selfHpPct * 100)}% HP`,
      source: 'standard',
      title: `Low HP (${Math.round(matchState.selfHpPct * 100)}%) ahead of ${topObjective.name}`,
      detail: `Reset window available before ${topObjective.name} (${Math.round(topObjective.secondsRemaining)}s) to spend gold and restore HP.`,
    });
  }

  // 3. Objective & Vision cue
  if (topObjective && (topObjective.status === 'prep_vision' || topObjective.status === 'live')) {
    const secs = Math.max(0, Math.round(topObjective.secondsRemaining));
    cues.push({
      id: 'obj-setup',
      category: 'objective',
      priority: 'urgent',
      score: topObjective.status === 'live' ? 86 : 84,
      tag: topObjective.status === 'live' ? 'LIVE' : `${secs}s`,
      source: 'standard',
      title: `${topObjective.name} (${topObjective.status === 'live' ? 'LIVE' : `in ${secs}s`})`,
      detail: topObjective.actionText,
    });
  }

  // 4. Recall / Item-Completion / Tempo cue
  const nextItem = resolvedBuild.nextItem;
  if (
    nextItem &&
    nextItem.affordableNow &&
    topObjective &&
    topObjective.secondsRemaining > 30
  ) {
    cues.push({
      id: 'recall-spike',
      category: 'clear',
      priority: 'high',
      score: 81,
      tag: 'SPIKE BUY',
      source: 'standard',
      title: `Recall spike ready: ${nextItem.item.name} (${currentGold}g)`,
      detail: `Sufficient gold banked for ${nextItem.item.name} (${Math.round(topObjective.secondsRemaining)}s to ${topObjective.name}).`,
    });
  } else if (currentGold >= 1300 && topObjective && topObjective.secondsRemaining > 35) {
    cues.push({
      id: 'recall-spike',
      category: 'clear',
      priority: 'high',
      score: 79,
      source: 'standard',
      title: `Unspent gold threshold (${currentGold}g) before ${topObjective.name}`,
      detail: `Base timing available with ${Math.round(topObjective.secondsRemaining)}s until ${topObjective.name} spawn.`,
    });
  } else if (gameTime < 190) {
    cues.push({
      id: 'first-clear',
      category: 'clear',
      priority: 'high',
      score: 68,
      source: 'standard',
      title: winPlan
        ? `Opening clear telemetry · ${winPlan.strongSide.toUpperCase()} focus`
        : 'Opening clear · 2:55 Scuttle benchmark',
      detail: 'Standard opening clear pacing preserves HP and Smite charge for 2:55 Scuttle spawn.',
    });
  } else {
    cues.push({
      id: 'camp-sequencing',
      category: 'clear',
      priority: 'normal',
      score: 50,
      source: 'standard',
      title: winPlan
        ? `Camp respawn pacing toward ${winPlan.strongSide.toUpperCase()}`
        : 'Camp respawn & objective alignment',
      detail: winPlan
        ? `Clear flow from ${winPlan.weakSide.toUpperCase()} toward ${winPlan.strongSide.toUpperCase()} aligns camp timers with strong side.`
        : 'Full quadrant clears maintain XP/gold floor ahead of neutral spawn timers.',
    });
  }

  // 5. Counterpart item-spike / fed carry warning
  const jgCounterpart = matchState.enemyJungler ?? matchState.laneOpponent;
  const jgItemDelta =
    matchState.self && jgCounterpart
      ? matchState.self.completedItems - jgCounterpart.completedItems
      : matchState.counterpartItemDelta;
  if (jgItemDelta <= -1 && jgCounterpart) {
    cues.push({
      id: 'counterpart-spike',
      category: 'invade',
      priority: 'high',
      score: 74,
      tag: 'ITEM GAP',
      source: 'standard',
      title: `${jgCounterpart.player.championName} up ${Math.abs(jgItemDelta)} completed item — avoid solo 1v1s`,
      detail: `Play around lane prio and cross-map plays until you finish ${nextItem?.item.name ?? 'your next spike'}.`,
    });
  } else {
    const topFed = matchState.enemies
      .filter((e) => !e.player.isDead && e.threatScore >= 6.5)
      .sort((a, b) => b.threatScore - a.threatScore)[0];
    if (topFed) {
      cues.push({
        id: 'fed-enemy-respect',
        category: 'gank',
        priority: 'high',
        score: 73,
        tag: 'THREAT',
        source: 'standard',
        title: `High threat: ${topFed.player.championName} (${topFed.player.scores.kills}K · ${topFed.completedItems} items)`,
        detail: 'Minimap lane pressure & carry peel take priority over deep chases.',
      });
    }
  }

  // 6. Gank / Invade / Lane Push cue
  if (gameTime >= 200 && gameTime < 900) {
    cues.push({
      id: 'gank-push',
      category: 'gank',
      priority: 'high',
      score: 66,
      source: 'standard',
      title: winPlan
        ? `${winPlan.strongSide.toUpperCase()} strong-side wave & plate window`
        : 'Post-gank wave shove & tower plate window',
      detail:
        'Wave crash after enemy recall or pick opens tower plates and clean reset timing.',
    });
  } else if (gameTime >= 900) {
    cues.push({
      id: 'cross-map',
      category: 'invade',
      priority: 'normal',
      score: 58,
      source: 'standard',
      title: 'Opposite quadrant open · cross-map window',
      detail:
        'When enemy jungler shows opposite map, opposite quadrant camps and lane towers are uncontested.',
    });
  }

  // 7. Vision control cue
  const wardScorePerMin =
    gameTime > 60 && selfPlayer ? (selfPlayer.scores.wardScore / (gameTime / 60)).toFixed(1) : '0.0';
  const lowVision = Number(wardScorePerMin) < 0.8 && gameTime > 360;
  cues.push({
    id: 'vision-habit',
    category: 'vision',
    priority: lowVision ? 'high' : 'normal',
    score: lowVision ? 64 : 38,
    source: 'standard',
    title: `Vision Pace (${wardScorePerMin} ward score/min)`,
    detail:
      'River & pit Control Ward window opens 45s prior to Dragon/Baron alongside Oracle Lens sweep.',
  });

  // 8. Push lanes reminder late
  if (gameTime >= 1100) {
    cues.push({
      id: 'wave-before-obj',
      category: 'push',
      priority: 'normal',
      score: 54,
      source: 'standard',
      title: 'Side & mid wave priority before objective spawn',
      detail: 'Advancing waves past river anchors minimap vision before Dragon/Baron contests.',
    });
  }

  // 9. Capped (<= 2) personalized guardrails grounded in confirmed habits + public scoreboard
  if (selfPlayer) {
    const guardrails = computePersonalizedLiveGuardrails(
      {
        gameTime,
        wardScore: selfPlayer.scores.wardScore,
        creepScore: selfPlayer.scores.creepScore,
        objectives,
        personalLearning,
      },
      2
    );
    cues.push(...guardrails);
  }

  return rankMacroCues(cues, { gameTime });
}

/**
 * Estimates jungle companion / Smite damage progression from live match clock and
 * jungle CS tempo using embedded or hot-swapped signed patch-pack thresholds.
 */
export function computeSmiteProgression(
  liveData: LiveGameData,
  thresholds: SmiteThresholdsConfig = getSeasonRules().smiteThresholds
): SmiteTierStatus {
  const selfPlayer = resolveSelfPlayer(liveData);
  const spellNames = [
    selfPlayer?.summonerSpells?.summonerSpellOne?.displayName ?? '',
    selfPlayer?.summonerSpells?.summonerSpellOne?.rawDisplayName ?? '',
    selfPlayer?.summonerSpells?.summonerSpellTwo?.displayName ?? '',
    selfPlayer?.summonerSpells?.summonerSpellTwo?.rawDisplayName ?? '',
  ]
    .join(' ')
    .toLowerCase();

  if (spellNames.includes('primal')) {
    return {
      tierName: 'Primal',
      damage: thresholds.primalDamage,
      estimatedStacksRemaining: 0,
      note: `Primal Smite active (${thresholds.primalDamage} true damage) — pair burst spells cleanly at ${thresholds.primalDamage} HP.`,
    };
  }
  if (spellNames.includes('unleashed')) {
    const rawCs = selfPlayer?.scores.creepScore ?? 0;
    const rawGameTime = liveData.gameData.gameTime;
    const cs = Number.isFinite(rawCs) ? Math.max(0, rawCs) : 0;
    const mins = Number.isFinite(rawGameTime) ? Math.max(0, rawGameTime / 60) : 0;
    const estimatedTreats = Math.max(
      thresholds.unleashedStacks,
      Math.min(thresholds.primalStacks - 1, Math.floor(cs / 3.6) + Math.floor(mins / 1.5))
    );
    const remaining = Math.max(1, thresholds.primalStacks - estimatedTreats);
    return {
      tierName: 'Unleashed',
      damage: thresholds.unleashedDamage,
      estimatedStacksRemaining: remaining,
      note: `Unleashed Smite active (~${remaining} treats left until ${thresholds.primalDamage} Primal Smite).`,
    };
  }

  const rawCs = selfPlayer?.scores.creepScore ?? 0;
  const rawGameTime = liveData.gameData.gameTime;
  const cs = Number.isFinite(rawCs) ? Math.max(0, rawCs) : 0;
  const mins = Number.isFinite(rawGameTime) ? Math.max(0, rawGameTime / 60) : 0;
  const estimatedTreats = Math.min(
    thresholds.primalStacks,
    Math.floor(cs / 3.6) + Math.floor(mins / 1.5)
  );

  if (estimatedTreats >= thresholds.primalStacks || (mins >= 18 && cs >= 105)) {
    return {
      tierName: 'Primal',
      damage: thresholds.primalDamage,
      estimatedStacksRemaining: 0,
      note: `Primal Smite active (${thresholds.primalDamage} true damage) — pair burst spells cleanly at ${thresholds.primalDamage} HP.`,
    };
  }
  if (estimatedTreats >= thresholds.unleashedStacks || (mins >= 10 && cs >= 55)) {
    const remaining = Math.max(1, thresholds.primalStacks - estimatedTreats);
    return {
      tierName: 'Unleashed',
      damage: thresholds.unleashedDamage,
      estimatedStacksRemaining: remaining,
      note: `~${remaining} companion treats left until ${thresholds.primalDamage} Primal Smite.`,
    };
  }
  const remaining = Math.max(1, thresholds.unleashedStacks - estimatedTreats);
  return {
    tierName: 'Base',
    damage: thresholds.baseDamage,
    estimatedStacksRemaining: remaining,
    note: `Keep cycling camps (~${remaining} treats left for ${thresholds.unleashedDamage} Unleashed Smite).`,
  };
}
