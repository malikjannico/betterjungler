import { ADC_ITEM_CATALOG, resolveAdcItem } from '../data/adcKnowledgePack';
import {
  CHAMPION_META_TABLE,
  ITEM_CATALOG,
  getHydratedDdragonCatalog,
  resolveItemMetadata,
} from '../data/jungleKnowledgePack';
import { isBootItem } from './itemDetection';
import type { ChampionMetaEntry, ItemMetadata, MacroCue, ObjectiveWindow } from '../types/coaching';
import type { LiveGameData, LiveItem, LivePlayer } from '../types/riot';

const JUNGLE_PET_IDS = new Set([1101, 1102, 1103]);
export const ANTI_HEAL_ITEM_IDS = new Set([3123, 3916, 3076, 3075, 6609, 3165, 3033]);
export const COMPLETED_ANTI_HEAL_ITEM_IDS = new Set([3075, 6609, 3165, 3033]);
export const ARMOR_SHRED_ITEM_IDS = new Set([3071, 3036, 3033, 6694, 3302]);
export const HEALING_THREAT_ITEM_IDS = new Set([3072, 6610, 4633, 6617, 3153, 3074, 3065]);
export const CRIT_THREAT_ITEM_IDS = new Set([
  3031, 3032, 6676, 3046, 3094, 3085, 3036, 3033, 6673, 6675, 3508, 2512, 2523,
]);
export const TANK_THREAT_ITEM_IDS = new Set([
  3068, 3084, 3075, 2504, 6665, 3110, 3143, 3742, 6664, 8020, 4401, 3065,
]);

/** Static champion-kit knowledge: champions whose ultimates apply true Suppression (QSS-cleansable). */
export const SUPPRESSION_CHAMPION_NAMES: ReadonlySet<string> = new Set([
  'malzahar',
  'warwick',
  'skarner',
  'urgot',
]);

/**
 * Static champion-kit knowledge: kits with high-impact QSS-cleansable lockdown (stuns, roots,
 * charms, fears, stasis-polymorph). Excludes pure knock-up kits (Malphite/Alistar/Yasuo) and
 * realm/stasis un-cleansable ults (Mordekaiser/Tahm Kench).
 */
export const CLEANSABLE_CC_CHAMPION_NAMES: ReadonlySet<string> = new Set([
  'ahri',
  'amumu',
  'annie',
  'ashe',
  'braum',
  'cassiopeia',
  'elise',
  'fiddlesticks',
  'irelia',
  'leona',
  'lissandra',
  'lux',
  'morgana',
  'nautilus',
  'pantheon',
  'renataglasc',
  'ryze',
  'sejuani',
  'seraphine',
  'swain',
  'syndra',
  'thresh',
  'twistedfate',
  'varus',
  'veigar',
  'vex',
  'zoe',
  'zyra',
]);

interface FallbackItemStats {
  armor?: number;
  mr?: number;
  ap?: number;
  ad?: number;
  crit?: boolean;
}

const FALLBACK_ITEM_STATS: Record<number, FallbackItemStats> = {
  // Armor / Defensive
  3047: { armor: 25 },
  3068: { armor: 50 },
  3075: { armor: 75 },
  3110: { armor: 65 },
  3143: { armor: 75 },
  3742: { armor: 45 },
  6333: { armor: 40, ad: 60 },
  3026: { armor: 45, ad: 55 },
  3157: { armor: 50, ap: 105 },
  3076: { armor: 30 },
  1029: { armor: 15 },
  1031: { armor: 40 },
  // Magic Resist / Hybrid Tank
  3111: { mr: 20 },
  2504: { mr: 80 },
  8020: { mr: 45 },
  6664: { mr: 40 },
  6665: { armor: 45, mr: 45 },
  3156: { mr: 40, ad: 60 },
  3155: { mr: 25, ad: 25 },
  3102: { mr: 40, ap: 105 },
  3065: { mr: 50 },
  3091: { mr: 45 },
  4401: { mr: 55 },
  3139: { mr: 40, ad: 40 },
  3140: { mr: 30 },
  3050: { armor: 25, mr: 25 },
  1033: { mr: 20 },
  1057: { mr: 45 },
  3211: { mr: 35 },
  // AP Damage
  3152: { ap: 70 },
  4645: { ap: 110 },
  3089: { ap: 130 },
  3135: { ap: 95 },
  6653: { ap: 60 },
  3115: { ap: 90 },
  3165: { ap: 75 },
  6655: { ap: 100 },
  4628: { ap: 75 },
  3100: { ap: 100 },
  4633: { ap: 70 },
  3116: { ap: 75 },
  3003: { ap: 70 },
  3040: { ap: 70 },
  6657: { ap: 45 },
  3020: {},
  // AD / Crit Damage
  6672: { ad: 45 },
  3078: { ad: 36 },
  6610: { ad: 40 },
  3071: { ad: 40 },
  3153: { ad: 40 },
  6692: { ad: 60 },
  6694: { ad: 45 },
  3036: { ad: 35, crit: true },
  3033: { ad: 35, crit: true },
  6609: { ad: 45 },
  3032: { ad: 55, crit: true },
  3031: { ad: 65, crit: true },
  3046: { crit: true },
  3085: { crit: true },
  3094: { crit: true },
  6675: { crit: true },
  6676: { ad: 50, crit: true },
  3072: { ad: 80 },
  6673: { ad: 55, crit: true },
  3508: { ad: 60, crit: true },
  3087: { ad: 45 },
  3124: { ad: 30, ap: 30 },
  3302: { ad: 30 },
  3004: { ad: 35 },
  3161: { ad: 45 },
  6697: { ad: 60 },
  3074: { ad: 65 },
  3053: {},
};

const COMPONENT_COSTS: Record<number, number> = {
  1001: 300,
  1011: 900,
  1018: 600,
  1026: 850,
  1027: 300,
  1028: 400,
  1029: 300,
  1031: 800,
  1033: 400,
  1036: 350,
  1037: 875,
  1038: 1300,
  1042: 250,
  1043: 700,
  1052: 400,
  1053: 900,
  1057: 850,
  1058: 1200,
  2020: 1337,
  2021: 1150,
  2022: 250,
  2420: 1600,
  2508: 900,
  3024: 900,
  3035: 1450,
  3044: 1100,
  3051: 1200,
  3057: 900,
  3067: 800,
  3070: 400,
  3076: 800,
  3077: 1200,
  3082: 1000,
  3086: 1200,
  3108: 850,
  3123: 800,
  3133: 1050,
  3134: 1000,
  3140: 1300,
  3144: 600,
  3145: 1100,
  3147: 1300,
  3155: 1300,
  3211: 1250,
  3801: 800,
  3802: 1200,
  3916: 800,
  4630: 1100,
  4632: 1600,
  6670: 1300,
  6690: 775,
};

const FALLBACK_RECIPES: Record<number, number[]> = {
  3031: [1038, 1037, 1018],
  3032: [1038, 3144, 1036],
  6672: [6690, 3051, 1043],
  3036: [3035, 6670],
  3033: [3123, 3035, 1018],
  3139: [3140, 1037, 1053],
  6673: [1037, 6670],
  3072: [1038, 1037, 1053],
  3046: [3086, 1042],
  3094: [3086, 3144],
  3085: [3086, 3144],
  6675: [1042, 3086, 1042],
  6676: [1037, 3134, 1018],
  3508: [3057, 3133, 1018],
  3124: [1052, 1043, 1037],
  3302: [3051, 1043],
  3071: [3044, 3067, 1036],
  3078: [3057, 3044, 3051],
  6610: [3044, 3133],
  3153: [1053, 1043, 1037],
  6692: [1037, 3133, 1036],
  6694: [3133, 3035],
  6609: [3123, 3067, 1036],
  3156: [3155, 3133],
  6333: [1037, 3133, 1031],
  3026: [1038, 1031],
  3053: [1037, 3044, 1028],
  3075: [3076, 1031, 1028],
  2504: [1057, 3211],
  3143: [3082, 1011],
  3135: [4630, 1026],
  3165: [3916, 3108],
  3157: [1058, 2420],
  3102: [1058, 4632],
  6653: [3147, 2508],
  // Season 2026 & expanded core/situational catalog
  2510: [3057, 1026, 3067, 1042],
  2512: [3086, 3144],
  2520: [2020, 3134],
  2523: [1037, 6670, 1036],
  2503: [3802, 2508],
  6631: [3077, 3044, 1042],
  3073: [2021, 1042, 3044],
  3161: [1037, 2021, 1028],
  3142: [3134, 6690, 1036],
  6697: [3134, 3133],
  6698: [3077, 2020],
  3814: [3134, 2021],
  4633: [3147, 3108],
  3137: [4630, 3108, 3108],
  8010: [3147, 3108],
  3084: [1011, 3801, 1011],
  2502: [1031, 3067, 1028],
  6665: [1011, 1031, 1057],
  3006: [1001, 1042],
  3009: [1001],
  3047: [1001, 1029],
  3111: [1001, 1033],
  3020: [1001],
  3158: [1001],
  3123: [1036],
  3916: [1052],
  3076: [1029],
  3035: [1036, 1036],
  3133: [1036],
  3044: [1036, 1028],
  6670: [1036, 1018],
  6690: [1036],
};

function normalizeChampKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function findLiveChampionMeta(
  championName: string,
  rawChampionName?: string
): ChampionMetaEntry | undefined {
  const candidates = [
    championName,
    rawChampionName?.replace(/^game_character_displayname_/i, ''),
  ]
    .filter((c): c is string => Boolean(c))
    .map(normalizeChampKey);

  return Object.values(CHAMPION_META_TABLE).find((entry) => {
    const entryName = normalizeChampKey(entry.name);
    const entryKey = normalizeChampKey(entry.key);
    return candidates.some((c) => c === entryName || c === entryKey);
  });
}

function readItemStats(itemId: number): FallbackItemStats {
  const ddStats = getHydratedDdragonCatalog()?.itemsById[itemId]?.stats;
  const ddTags = getHydratedDdragonCatalog()?.itemsById[itemId]?.tags;
  const fallback = FALLBACK_ITEM_STATS[itemId] ?? {};
  return {
    armor: ddStats?.FlatArmorMod ?? fallback.armor ?? 0,
    mr: ddStats?.FlatSpellBlockMod ?? fallback.mr ?? 0,
    ap: ddStats?.FlatMagicDamageMod ?? fallback.ap ?? 0,
    ad: ddStats?.FlatPhysicalDamageMod ?? fallback.ad ?? 0,
    crit:
      (ddStats?.FlatCritChanceMod ?? 0) > 0 ||
      Boolean(ddTags?.includes('CriticalStrike')) ||
      Boolean(fallback.crit) ||
      CRIT_THREAT_ITEM_IDS.has(itemId),
  };
}

export interface GoldToCompleteResult {
  ownedComponentGold: number;
  goldNeeded: number;
  missingComponentIds: number[];
}

const COMPONENT_NAMES: Record<number, string> = {
  1001: 'Boots',
  1018: 'Cloak of Agility',
  1026: 'Blasting Wand',
  1028: 'Ruby Crystal',
  1029: 'Cloth Armor',
  1031: 'Chain Vest',
  1033: 'Null-Magic Mantle',
  1036: 'Long Sword',
  1037: 'Pickaxe',
  1038: 'B.F. Sword',
  1042: 'Dagger',
  1043: 'Recurve Bow',
  1052: 'Amplifying Tome',
  1053: 'Vampiric Scepter',
  1057: 'Negatron Cloak',
  1058: 'Needlessly Large Rod',
  3024: 'Glacial Buckler',
  3035: 'Last Whisper',
  3044: 'Phage',
  3057: 'Sheen',
  3067: 'Kindlegem',
  3070: 'Tear of the Goddess',
  3076: 'Bramble Vest',
  3086: 'Zeal',
  3108: 'Fiendish Codex',
  3123: "Executioner's Calling",
  3133: "Caulfield's Warhammer",
  3134: 'Serrated Dirk',
  3140: 'Quicksilver Sash',
  3144: "Scout's Slingshot",
  3145: 'Hextech Alternator',
  3155: 'Hexdrinker',
  3211: "Spectre's Cowl",
  3802: 'Lost Chapter',
  3916: 'Oblivion Orb',
  4630: 'Blighting Jewel',
  6670: 'Noonquiver',
  6690: 'Rectrix',
};

export function resolveComponentMetadata(
  itemId: number,
  options?: { forbiddenIds?: ReadonlySet<number>; adcOnly?: boolean }
): ItemMetadata | undefined {
  if (options?.forbiddenIds?.has(itemId)) return undefined;
  const curated = options?.adcOnly
    ? resolveAdcItem(itemId)
    : resolveItemMetadata(itemId) ?? resolveAdcItem(itemId);
  if (curated) return curated;
  const name = COMPONENT_NAMES[itemId];
  const cost = COMPONENT_COSTS[itemId];
  if (!name || !cost) return undefined;
  return {
    id: itemId,
    name,
    cost,
    tags: [],
    shortReason: 'Build component',
  };
}

function lookupComponentIds(itemId: number): number[] {
  const ddFrom = getHydratedDdragonCatalog()?.itemsById[itemId]?.from;
  if (ddFrom && ddFrom.length > 0) return ddFrom;
  const fallback = FALLBACK_RECIPES[itemId];
  if (fallback && fallback.length > 0) return fallback;
  const curated = ITEM_CATALOG[itemId]?.buildsFromIds ?? ADC_ITEM_CATALOG[itemId]?.buildsFromIds;
  return curated ?? [];
}

function lookupItemCost(itemId: number): number {
  return (
    resolveItemMetadata(itemId)?.cost ??
    resolveAdcItem(itemId)?.cost ??
    getHydratedDdragonCatalog()?.itemsById[itemId]?.cost ??
    COMPONENT_COSTS[itemId] ??
    0
  );
}

/**
 * Computes remaining gold needed to finish `itemId` after subtracting any already-owned components
 * in `ownedItems` (matched recursively across the build tree without double-counting).
 */
export function computeGoldToComplete(
  itemId: number,
  ownedItems: ReadonlyArray<LiveItem>,
  currentGold: number,
  options?: { forbiddenIds?: ReadonlySet<number> }
): GoldToCompleteResult {
  const totalCost = lookupItemCost(itemId);
  const availablePool = new Map<number, { count: number; price: number }>();
  for (const item of ownedItems) {
    if (item.slot === 6 || item.itemID <= 0) continue;
    const prev = availablePool.get(item.itemID);
    const unitPrice = item.price > 0 ? item.price : lookupItemCost(item.itemID);
    availablePool.set(item.itemID, {
      count: (prev?.count ?? 0) + Math.max(1, item.count || 1),
      price: unitPrice,
    });
  }

  const consumeIfOwned = (id: number): number => {
    const entry = availablePool.get(id);
    if (!entry || entry.count <= 0) return 0;
    entry.count -= 1;
    return entry.price > 0 ? entry.price : lookupItemCost(id);
  };

  if ((availablePool.get(itemId)?.count ?? 0) > 0) {
    return { ownedComponentGold: totalCost, goldNeeded: 0, missingComponentIds: [] };
  }

  const topComponents = lookupComponentIds(itemId);
  const missingComponentIds: number[] = [];

  const visitComponent = (
    compId: number,
    depth: number
  ): { gold: number; buyIds: number[] } => {
    if (depth > 3) return { gold: 0, buyIds: [] };
    const credited = consumeIfOwned(compId);
    if (credited > 0) {
      return { gold: credited, buyIds: [] };
    }
    const subParts = lookupComponentIds(compId);
    const forbidden = Boolean(options?.forbiddenIds?.has(compId));
    if (subParts.length === 0) {
      return { gold: 0, buyIds: forbidden ? [] : [compId] };
    }

    let subGold = 0;
    const subBuyIds: number[] = [];
    for (const subId of subParts) {
      const res = visitComponent(subId, depth + 1);
      subGold += res.gold;
      for (const id of res.buyIds) {
        if (!subBuyIds.includes(id)) subBuyIds.push(id);
      }
    }

    const compCost = lookupItemCost(compId);
    if (!forbidden && subGold === 0 && compCost > 0 && compCost <= currentGold) {
      return { gold: 0, buyIds: [compId] };
    }
    return { gold: subGold, buyIds: subBuyIds };
  };

  let ownedComponentGold = 0;
  for (const compId of topComponents) {
    const res = visitComponent(compId, 1);
    ownedComponentGold += res.gold;
    for (const id of res.buyIds) {
      if (!missingComponentIds.includes(id)) missingComponentIds.push(id);
    }
  }

  const boundedOwned = Math.min(totalCost, ownedComponentGold);
  const remainingCost = Math.max(0, totalCost - boundedOwned);
  const goldNeeded = Math.max(0, remainingCost - Math.floor(Math.max(0, currentGold)));

  return {
    ownedComponentGold: boundedOwned,
    goldNeeded,
    missingComponentIds,
  };
}

export interface LivePlayerIntel {
  player: LivePlayer;
  championKey: string;
  meta?: ChampionMetaEntry;
  completedItems: number;
  itemGold: number;
  bonusArmor: number;
  bonusMr: number;
  bonusAp: number;
  bonusAd: number;
  hasCrit: boolean;
  hasHealingItem: boolean;
  hasAntiHealItem: boolean;
  hasCompletedAntiHealItem: boolean;
  hasArmorShredItem: boolean;
  isJungler: boolean;
  threatScore: number;
  damageType: 'ad' | 'ap' | 'hybrid' | 'tank';
  isSuppressionChamp: boolean;
  isCleansableLockdownChamp: boolean;
}

export interface LiveMatchState {
  gameTime: number;
  self: LivePlayerIntel | null;
  allies: LivePlayerIntel[];
  enemies: LivePlayerIntel[];
  enemyJungler: LivePlayerIntel | null;
  allyJungler: LivePlayerIntel | null;
  laneOpponent: LivePlayerIntel | null;
  aliveAllies: number;
  aliveEnemies: number;
  deadEnemies: LivePlayerIntel[];
  deadEnemyJungler: LivePlayerIntel | null;
  deadAllyJungler: LivePlayerIntel | null;
  allyAntiHealCount: number;
  allyArmorShredCount: number;
  teamItemGoldDelta: number;
  counterpartItemDelta: number;
  counterpartLevelDelta: number;
  gameStateTone: 'ahead' | 'even' | 'behind';
  selfHpPct: number;
  activeBaronBuff: { team: 'ally' | 'enemy'; secondsRemaining: number } | null;
  activeElderBuff: { team: 'ally' | 'enemy'; secondsRemaining: number } | null;
  recentAce: { team: 'ally' | 'enemy'; secondsAgo: number } | null;
  activeInhibDown: {
    side: 'ally' | 'enemy';
    lane: 'top' | 'mid' | 'bot' | 'unknown';
    secondsRemaining: number;
  } | null;
  // Riot Developer Policy compile-time boundary: hidden telemetry is strictly forbidden.
  enemyCooldowns?: never;
  enemySpellTimers?: never;
  enemyPositions?: never;
  fogOfWarUnits?: never;
  enemyWardPositions?: never;
}

function isPlayerJungler(player: LivePlayer): boolean {
  const s1 = `${player.summonerSpells?.summonerSpellOne?.rawDisplayName ?? ''} ${player.summonerSpells?.summonerSpellOne?.displayName ?? ''}`;
  const s2 = `${player.summonerSpells?.summonerSpellTwo?.rawDisplayName ?? ''} ${player.summonerSpells?.summonerSpellTwo?.displayName ?? ''}`;
  if (/smite/i.test(s1) || /smite/i.test(s2)) return true;
  if (player.position.trim().toUpperCase() === 'JUNGLE') return true;
  return player.items.some((i) => JUNGLE_PET_IDS.has(i.itemID));
}

function normalizePositionKey(pos: string): string {
  const up = pos.trim().toUpperCase();
  if (up === 'MID') return 'MIDDLE';
  if (up === 'BOT') return 'BOTTOM';
  if (up === 'SUPPORT') return 'UTILITY';
  return up;
}

function isSamePlayer(a: LivePlayer, active: LiveGameData['activePlayer']): boolean {
  const activeRiotId = (
    active.riotId ??
    (active.riotIdGameName && active.riotIdTagLine
      ? `${active.riotIdGameName}#${active.riotIdTagLine}`
      : '')
  )
    .trim()
    .toLowerCase();
  if (activeRiotId) {
    const pRiotId = (
      a.riotId ?? (a.riotIdGameName && a.riotIdTagLine ? `${a.riotIdGameName}#${a.riotIdTagLine}` : '')
    )
      .trim()
      .toLowerCase();
    if (pRiotId && pRiotId === activeRiotId) return true;
  }
  const activeName = active.summonerName.trim();
  return Boolean(activeName && a.summonerName.trim() === activeName);
}

export function analyzeLivePlayer(player: LivePlayer, teamAvgLevel: number): LivePlayerIntel {
  const meta = findLiveChampionMeta(player.championName, player.rawChampionName);
  const championKey = normalizeChampKey(player.championName);
  const nonTrinket = player.items.filter((i) => i.slot !== 6 && i.itemID > 0);
  let itemGold = 0;
  let completedItems = 0;
  let bonusArmor = 0;
  let bonusMr = 0;
  let bonusAp = 0;
  let bonusAd = 0;
  let hasCrit = false;
  let hasHealingItem = false;
  let hasAntiHealItem = false;
  let hasCompletedAntiHealItem = false;
  let hasArmorShredItem = false;

  for (const item of nonTrinket) {
    const cost = item.price > 0 ? item.price : lookupItemCost(item.itemID);
    itemGold += cost * Math.max(1, item.count || 1);
    if (cost >= 2400 && !isBootItem(item)) {
      completedItems += 1;
    }
    const stats = readItemStats(item.itemID);
    bonusArmor += stats.armor ?? 0;
    bonusMr += stats.mr ?? 0;
    bonusAp += stats.ap ?? 0;
    bonusAd += stats.ad ?? 0;
    if (stats.crit) hasCrit = true;
    if (HEALING_THREAT_ITEM_IDS.has(item.itemID)) hasHealingItem = true;
    if (ANTI_HEAL_ITEM_IDS.has(item.itemID)) hasAntiHealItem = true;
    if (COMPLETED_ANTI_HEAL_ITEM_IDS.has(item.itemID)) hasCompletedAntiHealItem = true;
    if (ARMOR_SHRED_ITEM_IDS.has(item.itemID)) hasArmorShredItem = true;
  }

  let damageType: LivePlayerIntel['damageType'] = meta?.damageProfile ?? 'ad';
  if (bonusAp >= 60 && bonusAd >= 60) {
    damageType = 'hybrid';
  } else if (bonusAp >= 60 && bonusAd < 45) {
    damageType = 'ap';
  } else if (bonusArmor + bonusMr >= 75 && bonusAd < 50 && bonusAp < 50) {
    damageType = 'tank';
  } else if ((bonusAd >= 55 || hasCrit) && bonusAp < 45) {
    damageType = 'ad';
  }

  const levelLead = Math.max(0, player.level - teamAvgLevel);
  const rawScore =
    completedItems * 2.2 +
    player.scores.kills * 0.9 +
    player.scores.assists * 0.3 -
    player.scores.deaths * 0.45 +
    levelLead * 1.1;
  const threatScore = Math.round(Math.max(0, rawScore) * 10) / 10;

  return {
    player,
    championKey,
    meta,
    completedItems,
    itemGold,
    bonusArmor,
    bonusMr,
    bonusAp,
    bonusAd,
    hasCrit,
    hasHealingItem,
    hasAntiHealItem,
    hasCompletedAntiHealItem,
    hasArmorShredItem,
    isJungler: isPlayerJungler(player),
    threatScore,
    damageType,
    isSuppressionChamp: SUPPRESSION_CHAMPION_NAMES.has(championKey),
    isCleansableLockdownChamp: CLEANSABLE_CC_CHAMPION_NAMES.has(championKey),
  };
}

function buildNameTeamLookup(players: LivePlayer[]): Map<string, 'ORDER' | 'CHAOS'> {
  const map = new Map<string, 'ORDER' | 'CHAOS'>();
  for (const p of players) {
    if (p.summonerName) map.set(p.summonerName, p.team);
    if (p.riotId) map.set(p.riotId, p.team);
    if (p.riotIdGameName) map.set(p.riotIdGameName, p.team);
  }
  return map;
}

export function extractLiveMatchState(liveData: LiveGameData): LiveMatchState {
  const gameTime = liveData.gameData.gameTime;
  const selfRaw = liveData.allPlayers.find((p) => isSamePlayer(p, liveData.activePlayer)) ?? null;
  const selfTeam = selfRaw?.team ?? null;

  const avgLevel =
    liveData.allPlayers.length > 0
      ? liveData.allPlayers.reduce((sum, p) => sum + p.level, 0) / liveData.allPlayers.length
      : liveData.activePlayer.level;

  const analyzed = liveData.allPlayers.map((p) => analyzeLivePlayer(p, avgLevel));
  const self = selfRaw
    ? analyzed.find((a) => a.player === selfRaw) ?? null
    : null;
  const allies = selfTeam ? analyzed.filter((a) => a.player.team === selfTeam) : [];
  const enemies = selfTeam ? analyzed.filter((a) => a.player.team !== selfTeam) : [];

  const selfPos = self ? normalizePositionKey(self.player.position) : '';
  const laneOpponent =
    selfPos !== ''
      ? enemies.find((e) => normalizePositionKey(e.player.position) === selfPos) ?? null
      : null;
  const enemyJungler = enemies.find((e) => e.isJungler) ?? null;
  const allyJungler = allies.find((a) => a.isJungler) ?? null;

  const aliveAllies = allies.filter((a) => !a.player.isDead).length;
  const aliveEnemies = enemies.filter((e) => !e.player.isDead).length;
  const deadEnemies = enemies
    .filter((e) => e.player.isDead)
    .sort((a, b) => b.player.respawnTimer - a.player.respawnTimer);
  const deadEnemyJungler = enemyJungler?.player.isDead ? enemyJungler : null;
  const deadAllyJungler = allyJungler?.player.isDead ? allyJungler : null;

  const otherAllies = allies.filter((a) => a !== self);
  const allyAntiHealCount = otherAllies.filter((a) => a.hasAntiHealItem).length;
  const allyArmorShredCount = otherAllies.filter((a) => a.hasArmorShredItem).length;

  const allyItemGold = allies.reduce((sum, a) => sum + a.itemGold, 0);
  const enemyItemGold = enemies.reduce((sum, e) => sum + e.itemGold, 0);
  const teamItemGoldDelta = allyItemGold - enemyItemGold;
  const counterpartItemDelta =
    self && laneOpponent ? self.completedItems - laneOpponent.completedItems : 0;
  const counterpartLevelDelta =
    self && laneOpponent ? self.player.level - laneOpponent.player.level : 0;

  let gameStateTone: LiveMatchState['gameStateTone'] = 'even';
  if (teamItemGoldDelta >= 1500 || counterpartItemDelta >= 1) {
    gameStateTone = 'ahead';
  } else if (teamItemGoldDelta <= -1500 || counterpartItemDelta <= -1) {
    gameStateTone = 'behind';
  }

  const maxHp = Math.max(1, liveData.activePlayer.championStats.maxHealth || 1);
  const selfHpPct = Math.max(
    0,
    Math.min(1, liveData.activePlayer.championStats.currentHealth / maxHp)
  );

  const nameTeamMap = buildNameTeamLookup(liveData.allPlayers);
  const events = liveData.events.Events ?? [];

  let activeBaronBuff: LiveMatchState['activeBaronBuff'] = null;
  const lastBaron = events
    .filter((e) => e.EventName === 'BaronKill')
    .reduce<(typeof events)[number] | null>(
      (latest, cur) => (!latest || cur.EventTime > latest.EventTime ? cur : latest),
      null
    );
  if (lastBaron && gameTime >= lastBaron.EventTime && gameTime - lastBaron.EventTime <= 180) {
    const killerTeam = lastBaron.KillerName ? nameTeamMap.get(lastBaron.KillerName) : undefined;
    if (killerTeam && selfTeam) {
      activeBaronBuff = {
        team: killerTeam === selfTeam ? 'ally' : 'enemy',
        secondsRemaining: Math.round(180 - (gameTime - lastBaron.EventTime)),
      };
    }
  }

  let activeElderBuff: LiveMatchState['activeElderBuff'] = null;
  const lastElder = events
    .filter((e) => e.EventName === 'DragonKill' && e.DragonType?.toLowerCase() === 'elder')
    .reduce<(typeof events)[number] | null>(
      (latest, cur) => (!latest || cur.EventTime > latest.EventTime ? cur : latest),
      null
    );
  if (lastElder && gameTime >= lastElder.EventTime && gameTime - lastElder.EventTime <= 150) {
    const killerTeam = lastElder.KillerName ? nameTeamMap.get(lastElder.KillerName) : undefined;
    if (killerTeam && selfTeam) {
      activeElderBuff = {
        team: killerTeam === selfTeam ? 'ally' : 'enemy',
        secondsRemaining: Math.round(150 - (gameTime - lastElder.EventTime)),
      };
    }
  }

  let recentAce: LiveMatchState['recentAce'] = null;
  const lastAce = events
    .filter((e) => e.EventName === 'Ace')
    .reduce<(typeof events)[number] | null>(
      (latest, cur) => (!latest || cur.EventTime > latest.EventTime ? cur : latest),
      null
    );
  if (lastAce && gameTime >= lastAce.EventTime && gameTime - lastAce.EventTime <= 25) {
    const acingTeamRaw = lastAce.AcingTeam;
    const acerTeam =
      acingTeamRaw === 'ORDER' || acingTeamRaw === 'CHAOS'
        ? acingTeamRaw
        : lastAce.Acer
          ? nameTeamMap.get(lastAce.Acer)
          : undefined;
    if (acerTeam && selfTeam) {
      recentAce = {
        team: acerTeam === selfTeam ? 'ally' : 'enemy',
        secondsAgo: Math.round(gameTime - lastAce.EventTime),
      };
    }
  } else if (enemies.length >= 4 && aliveEnemies === 0 && aliveAllies >= 1) {
    recentAce = { team: 'ally', secondsAgo: 0 };
  }

  let activeInhibDown: LiveMatchState['activeInhibDown'] = null;
  const lastInhib = events
    .filter((e) => e.EventName === 'InhibKilled')
    .reduce<(typeof events)[number] | null>(
      (latest, cur) => (!latest || cur.EventTime > latest.EventTime ? cur : latest),
      null
    );
  if (lastInhib && gameTime >= lastInhib.EventTime && gameTime - lastInhib.EventTime <= 300) {
    const raw = lastInhib.InhibKilled ?? '';
    const isOrderStruct = /_T1_/i.test(raw);
    const isChaosStruct = /_T2_/i.test(raw);
    const side: 'ally' | 'enemy' =
      selfTeam && (isOrderStruct || isChaosStruct)
        ? (isOrderStruct && selfTeam === 'ORDER') || (isChaosStruct && selfTeam === 'CHAOS')
          ? 'ally'
          : 'enemy'
        : 'enemy';
    const lane: 'top' | 'mid' | 'bot' | 'unknown' = /_L\d/i.test(raw)
      ? 'top'
      : /_C\d/i.test(raw)
        ? 'mid'
        : /_R\d/i.test(raw)
          ? 'bot'
          : 'unknown';
    activeInhibDown = {
      side,
      lane,
      secondsRemaining: Math.round(300 - (gameTime - lastInhib.EventTime)),
    };
  }

  return {
    gameTime,
    self,
    allies,
    enemies,
    enemyJungler,
    allyJungler,
    laneOpponent,
    aliveAllies,
    aliveEnemies,
    deadEnemies,
    deadEnemyJungler,
    deadAllyJungler,
    allyAntiHealCount,
    allyArmorShredCount,
    teamItemGoldDelta,
    counterpartItemDelta,
    counterpartLevelDelta,
    gameStateTone,
    selfHpPct,
    activeBaronBuff,
    activeElderBuff,
    recentAce,
    activeInhibDown,
  };
}

export function deriveCueDefaultScore(priority: MacroCue['priority']): number {
  if (priority === 'urgent') return 85;
  if (priority === 'high') return 65;
  return 40;
}

const TACTICAL_OBJ_IDS = new Set([
  'enemy-jg-dead-obj',
  'man-advantage-obj',
  'outnumbered-caution',
  'adc-enemy-jg-dead',
  'adc-man-advantage',
  'adc-outnumbered',
]);

/**
 * Normalizes cue scores, filters expired cues, suppresses redundant plain objective setup
 * when a live tactical advantage/disadvantage cue covers the same objective, caps personal
 * guardrails at 2, and sorts descending so `result[0]` is always the most urgent HUD call.
 */
export function rankMacroCues(
  cues: MacroCue[],
  options?: { gameTime?: number; maxCount?: number }
): MacroCue[] {
  const gameTime = options?.gameTime;
  const normalized = cues
    .filter(
      (c) =>
        gameTime === undefined ||
        c.expiresAtSec === undefined ||
        gameTime <= c.expiresAtSec
    )
    .map((c) => ({
      ...c,
      score: c.score ?? deriveCueDefaultScore(c.priority),
    }));

  const hasTacticalObjective = normalized.some((c) => TACTICAL_OBJ_IDS.has(c.id));
  const filtered = hasTacticalObjective
    ? normalized.filter((c) => c.id !== 'obj-setup' && c.id !== 'adc-obj-setup')
    : normalized;

  const seenIds = new Set<string>();
  const deduped: MacroCue[] = [];
  for (const cue of filtered) {
    if (seenIds.has(cue.id)) continue;
    seenIds.add(cue.id);
    deduped.push(cue);
  }

  deduped.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  let guardrailCount = 0;
  const finalCues: MacroCue[] = [];
  for (const cue of deduped) {
    if (cue.source === 'personal_guardrail') {
      if (guardrailCount >= 2) continue;
      guardrailCount += 1;
    }
    finalCues.push(cue);
    if (options?.maxCount !== undefined && finalCues.length >= options.maxCount) {
      break;
    }
  }

  return finalCues;
}

export function pickObjectiveTargetLabel(objectives: ObjectiveWindow[]): ObjectiveWindow | null {
  return objectives.find((o) => o.status === 'live' || o.secondsRemaining <= 45) ?? objectives[0] ?? null;
}
