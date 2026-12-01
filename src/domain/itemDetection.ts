import type { InferredOwnedBoot, LiveGameData, LiveItem, LivePlayer } from '../types/riot';

/**
 * Tier-2 and Season 2026 Role-Quest upgraded Tier-3 boots on Summoner's Rift.
 * Covers standard inventory slots (`0..5`) AND Season 2026 Role Quest / 7th-8th boot slots.
 */
export const TIER2_OR_3_BOOT_ITEM_IDS: ReadonlySet<number> = new Set([
  3006, // Berserker's Greaves
  3008, // Gluttonous Greaves
  3009, // Boots of Swiftness
  3010, // Symbiotic Soles
  3013, // Synchronized Souls
  3020, // Sorcerer's Shoes
  3047, // Plated Steelcaps
  3111, // Mercury's Treads
  3117, // Mobility Boots
  3158, // Ionian Boots of Lucidity
  3168, // Immortal Path
  // Role-Quest / Tier-3 boot upgrades (or legacy pack upgrades)
  3170, // Swiftmarch
  3171, // Crimson Lucidity
  3172, // Gunmetal Greaves
  3173, // Chainlaced Crushers
  3174, // Armored Advance
  3175, // Spellslinger's Shoes
  3176, // Forever Forward
]);

export const ALL_BOOT_ITEM_IDS: ReadonlySet<number> = new Set([
  1001, // Boots
  2422, // Slightly Magical Footwear
  ...TIER2_OR_3_BOOT_ITEM_IDS,
]);

const TRINKET_ITEM_IDS: ReadonlySet<number> = new Set([3340, 3363, 3364]);

const COMPLETED_BOOT_NAME_RE =
  /\b(greaves|gluttonous|treads|steelcaps|swiftness|lucidity|sorcerer'?s shoes|symbiotic|synchronized|mobility|immortal path|swiftmarch|crimson lucidity|gunmetal|chainlaced|armored advance|spellslinger|forever forward|role quest boots)\b/i;

const ANY_BOOT_NAME_RE =
  /\b(boots|magical footwear|greaves|gluttonous|treads|steelcaps|swiftness|lucidity|sorcerer'?s shoes|symbiotic|synchronized|mobility|immortal path|swiftmarch|crimson lucidity|gunmetal|chainlaced|armored advance|spellslinger|forever forward|role quest boots)\b/i;

const ADC_BASE_MOVESPEED: Record<string, number> = {
  ashe: 325,
  aphelios: 325,
  caitlyn: 325,
  corki: 325,
  ezreal: 325,
  jinx: 325,
  missfortune: 325,
  tristana: 325,
  yunara: 325,
  senna: 325,
  draven: 330,
  jhin: 330,
  kalista: 330,
  kogmaw: 330,
  smolder: 330,
  twitch: 330,
  varus: 330,
  vayne: 330,
  xayah: 330,
  zeri: 330,
  kaisa: 335,
  lucian: 335,
  samira: 335,
  sivir: 335,
  nilah: 340,
};

function getItemPctMoveSpeed(itemId: number): number {
  if (itemId === 3046) return 0.1;
  if ([3086, 6672, 3087, 3094, 3085, 6675, 2512, 3142, 6701, 3100, 3066, 3181].includes(itemId)) {
    return 0.04;
  }
  return 0;
}

/**
 * Returns all non-trinket items (`slot !== 6` unless a boot is in slot 6), excluding standard wards/trinkets.
 */
export function getNonTrinketItems(items: readonly LiveItem[] | undefined | null): LiveItem[] {
  if (!items || items.length === 0) return [];
  return items.filter(
    (item) => !TRINKET_ITEM_IDS.has(item.itemID) && (item.slot !== 6 || isBootItem(item))
  );
}

export function isBootItem(item: Pick<LiveItem, 'itemID' | 'displayName'>): boolean {
  return ALL_BOOT_ITEM_IDS.has(item.itemID) || ANY_BOOT_NAME_RE.test(item.displayName ?? '');
}

export function isCompletedBootItem(item: Pick<LiveItem, 'itemID' | 'displayName'>): boolean {
  return (
    TIER2_OR_3_BOOT_ITEM_IDS.has(item.itemID) ||
    COMPLETED_BOOT_NAME_RE.test(item.displayName ?? '')
  );
}

/** True when player owns completed Tier-2 or Tier-3 boots in any slot OR latched/inferred Role Quest slot 8. */
export function hasCompletedBoots(
  items: readonly LiveItem[] | undefined | null,
  inferredBoot?: InferredOwnedBoot | null
): boolean {
  if (inferredBoot && isCompletedBootItem(inferredBoot)) return true;
  return getNonTrinketItems(items).some(isCompletedBootItem);
}

/** Returns the first owned boot item found across inventory or inferred Role Quest slot 8. */
export function findOwnedBootItem(
  items: readonly LiveItem[] | undefined | null,
  inferredBoot?: InferredOwnedBoot | null
): LiveItem | undefined {
  const nonTrinket = getNonTrinketItems(items);
  const direct = nonTrinket.find(isCompletedBootItem) ?? nonTrinket.find(isBootItem);
  if (direct) return direct;
  if (inferredBoot && isCompletedBootItem(inferredBoot)) {
    return {
      itemID: inferredBoot.itemID,
      displayName: inferredBoot.displayName,
      count: 1,
      slot: inferredBoot.slot,
      price: 1100,
    };
  }
  return undefined;
}

/**
 * Stateless fallback for detecting completed boots moved into Season 2026 Bot Quest Slot 8
 * (which Riot's Live Client Data API omits from `items[]`), using either Rust's `inferredOwnedBoot`
 * or clear sustained move-speed elevation above unbooted baseline + items.
 */
export function hasInferredRoleQuestBoots(
  liveData: LiveGameData,
  self: LivePlayer | null
): boolean {
  if (liveData.inferredOwnedBoot && isCompletedBootItem(liveData.inferredOwnedBoot)) {
    return true;
  }
  if (!self) return false;
  const gameTime = liveData.gameData.gameTime;
  const stats = liveData.activePlayer.championStats;
  if (gameTime < 600 || !stats || stats.currentHealth <= 0) return false;

  const cleanChamp = self.championName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (cleanChamp === 'cassiopeia' || cleanChamp === 'missfortune') return false;

  const nonTrinket = getNonTrinketItems(self.items);
  if (nonTrinket.some(isBootItem)) return false;
  const majorItems = nonTrinket.filter((i) => i.price >= 2400).length;
  if (majorItems < 1) return false;

  const baseMs = ADC_BASE_MOVESPEED[cleanChamp] ?? 335;
  let flatBonus = 0;
  let pctMs = 0;
  for (const item of nonTrinket) {
    if (item.itemID === 3078 || item.itemID === 3142) flatBonus += 20;
    pctMs += getItemPctMoveSpeed(item.itemID);
  }
  const expectedNoBootsMs = (baseMs + flatBonus) * (1 + pctMs + 0.02);
  return stats.moveSpeed >= expectedNoBootsMs + 32;
}
