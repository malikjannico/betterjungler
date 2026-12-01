import exclusiveGroupsData from '../data/exclusiveItemGroups.json';
import { ALL_BOOT_ITEM_IDS, TIER2_OR_3_BOOT_ITEM_IDS } from './itemDetection';

/**
 * Official League of Legends (Patch 16.23.1 / Season 2026) shop-enforced
 * mutually exclusive item groups. Items sharing any group cannot be
 * purchased/held together (except when upgrading an owned component directly
 * into an item that consumes that component).
 */
export type ItemExclusiveGroup =
  | 'fatality'
  | 'blight'
  | 'lifeline'
  | 'immolate'
  | 'hydra'
  | 'manaflow'
  | 'quicksilver'
  | 'annul'
  | 'boots'
  | 'jungle_pet'
  | 'support_quest';

export const EXCLUSIVE_ITEM_GROUPS: Readonly<Record<ItemExclusiveGroup, ReadonlySet<number>>> = {
  /** % Armor Penetration / Armor Shred (Last Whisper, Black Cleaver, Terminus). */
  fatality: new Set(exclusiveGroupsData.fatality),
  /** % Magic Penetration (Blighting Jewel, Void Staff, Cryptbloom, Terminus, Bloodletter's Curse). Abyssal Mask (8020) is excluded per Patch 15.1+. */
  blight: new Set(exclusiveGroupsData.blight),
  /** Lifeline shield items & Tear-transform Archangel's (Hexdrinker, Maw, Sterak's, Shieldbow, Protoplasm Harness, Archangel's/Seraph's). */
  lifeline: new Set(exclusiveGroupsData.lifeline),
  /** Immolate burn items (Bami's Cinder, Sunfire Aegis, Hollow Radiance). */
  immolate: new Set(exclusiveGroupsData.immolate),
  /** Hydra cleave items (Tiamat, Ravenous, Titanic, Profane, Stridebreaker). */
  hydra: new Set(exclusiveGroupsData.hydra),
  /** Tear / Manaflow stacking items (Tear, Manamune/Muramana, Archangel's/Seraph's, Winter's/Fimbulwinter, Whispering Circlet/Diadem). */
  manaflow: new Set(exclusiveGroupsData.manaflow),
  /** Quicksilver cleanse active items (QSS, Mercurial Scimitar). */
  quicksilver: new Set(exclusiveGroupsData.quicksilver),
  /** Annul spell-shield items (Verdant Barrier, Banshee's Veil, Edge of Night). */
  annul: new Set(exclusiveGroupsData.annul),
  /** Tier 1/2/3 Boots (one pair per inventory/boot slot). */
  boots: new Set(ALL_BOOT_ITEM_IDS),
  /** Starting Jungle Pets (Scorchclaw, Gustwalker, Mosstomper). */
  jungle_pet: new Set(exclusiveGroupsData.jungle_pet),
  /** Support World Atlas upgrade line. */
  support_quest: new Set(exclusiveGroupsData.support_quest),
};

/**
 * Maps an owned component (or Tier-2 boot) ID to the purchasable upgrade items
 * it builds into (consuming the component on purchase). Owning a component must
 * NOT block recommending its own upgrade, while blocking competing group items.
 * Transformed Tear items (3042/3040/3121/2530) are transform-only and never block-exempted.
 */
const COMPONENT_UPGRADE_PARENTS: Readonly<Record<number, ReadonlySet<number>>> = {
  3035: new Set([3036, 3033, 6694]), // Last Whisper -> LDR / Mortal Reminder / Serylda's (NOT Cleaver 3071 or Terminus 3302)
  4630: new Set([3135, 3137]), // Blighting Jewel -> Void Staff / Cryptbloom
  3155: new Set([3156]), // Hexdrinker -> Maw of Malmortius (NOT Sterak's 3053, Shieldbow 6673, or Protoplasm 2525)
  6660: new Set([3068, 6664]), // Bami's Cinder -> Sunfire / Hollow Radiance
  3077: new Set([3074, 3748, 6698, 6631]), // Tiamat -> Hydras / Stridebreaker
  3070: new Set([3004, 3003, 3119, 2526]), // Tear -> Manamune / Archangel's / Winter's Approach / Whispering Circlet
  3140: new Set([3139]), // QSS -> Mercurial Scimitar
  4632: new Set([3102]), // Verdant Barrier -> Banshee's Veil (NOT Edge of Night 3814)
  1001: TIER2_OR_3_BOOT_ITEM_IDS, // Boots -> Tier 2/3 boots
  2422: TIER2_OR_3_BOOT_ITEM_IDS, // Slightly Magical Footwear -> Tier 2/3 boots
  // Tier-2 -> Season 2026 Role-Quest Tier-3 upgrades
  3006: new Set([3172]), // Berserker's Greaves -> Gunmetal Greaves
  3008: new Set([3168]), // Gluttonous Greaves -> Immortal Path
  3009: new Set([3170]), // Boots of Swiftness -> Swiftmarch
  3010: new Set([3013, 3176]), // Symbiotic Soles -> Synchronized Souls / Forever Forward
  3013: new Set([3176]), // Synchronized Souls -> Forever Forward
  3020: new Set([3175]), // Sorcerer's Shoes -> Spellslinger's Shoes
  3047: new Set([3174]), // Plated Steelcaps -> Armored Advance
  3111: new Set([3173]), // Mercury's Treads -> Chainlaced Crushers
  3158: new Set([3171]), // Ionian Boots -> Crimson Lucidity
};

const ALL_GROUP_ENTRIES = Object.entries(EXCLUSIVE_ITEM_GROUPS) as Array<
  [ItemExclusiveGroup, ReadonlySet<number>]
>;

/** Returns all exclusive shop groups that `itemId` belongs to. */
export function getExclusiveGroupsForItem(itemId: number): readonly ItemExclusiveGroup[] {
  const groups: ItemExclusiveGroup[] = [];
  for (const [group, ids] of ALL_GROUP_ENTRIES) {
    if (ids.has(itemId)) {
      groups.push(group);
    }
  }
  return groups;
}

/**
 * Returns true if `ownedId` is a component that directly upgrades into `candidateId`
 * (consuming `ownedId` so both do not coexist after purchase).
 */
export function isComponentUpgradeOf(ownedId: number, candidateId: number): boolean {
  return COMPONENT_UPGRADE_PARENTS[ownedId]?.has(candidateId) ?? false;
}

/**
 * Returns true if `candidateId` cannot be combined with `existingId`.
 * When `allowComponentUpgrade` is true (checking against already-owned inventory),
 * upgrading an owned component into its completed parent is permitted.
 */
export function areItemsMutuallyExclusive(
  candidateId: number,
  existingId: number,
  options?: { allowComponentUpgrade?: boolean }
): boolean {
  if (candidateId === existingId) return true;
  if (options?.allowComponentUpgrade && isComponentUpgradeOf(existingId, candidateId)) {
    return false;
  }
  for (const [, ids] of ALL_GROUP_ENTRIES) {
    if (ids.has(candidateId) && ids.has(existingId)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if `candidateId` conflicts with any item in `existingIds`.
 */
export function hasExclusiveConflict(
  candidateId: number,
  existingIds: Iterable<number>,
  options?: { allowComponentUpgrade?: boolean }
): boolean {
  for (const existingId of existingIds) {
    if (areItemsMutuallyExclusive(candidateId, existingId, options)) {
      return true;
    }
  }
  return false;
}

export const SPELLBLADE_COMPONENT_ID = 3057; // Sheen

/** Spellblade passive items (Sheen upgrades do not stack Spellblade damage procs). */
export const SPELLBLADE_LEGENDARY_IDS: ReadonlySet<number> = new Set([
  3078, // Trinity Force
  6662, // Iceborn Gauntlet
  3100, // Lich Bane
  3876, // Bloodsong
  2510, // Dusk and Dawn
]);

/**
 * Returns true if `candidateId` would stack a redundant completed Spellblade passive
 * alongside an already owned/queued Spellblade item. Upgrading Sheen (3057) into
 * its first Spellblade legendary is permitted when `allowComponentUpgrade` is true.
 */
export function hasSpellbladeConflict(
  candidateId: number,
  existingIds: Iterable<number>,
  options?: { allowComponentUpgrade?: boolean }
): boolean {
  const candidateIsLegend = SPELLBLADE_LEGENDARY_IDS.has(candidateId);
  const candidateIsSheen = candidateId === SPELLBLADE_COMPONENT_ID;
  if (!candidateIsLegend && !candidateIsSheen) return false;

  for (const existingId of existingIds) {
    if (existingId === candidateId) return true;
    if (SPELLBLADE_LEGENDARY_IDS.has(existingId)) {
      if (candidateIsLegend || candidateIsSheen) return true;
    }
    if (existingId === SPELLBLADE_COMPONENT_ID && candidateIsLegend) {
      if (!options?.allowComponentUpgrade) return true;
    }
  }
  return false;
}

/**
 * Finds all mutually exclusive (or duplicate) item pairs in a list symmetrically,
 * without component-upgrade exemptions (useful for build queues and static validation).
 */
export function findConflictingPairs(
  itemIds: readonly number[]
): Array<{ a: number; b: number; group: ItemExclusiveGroup }> {
  const conflicts: Array<{ a: number; b: number; group: ItemExclusiveGroup }> = [];
  for (let i = 0; i < itemIds.length; i++) {
    for (let j = i + 1; j < itemIds.length; j++) {
      const a = itemIds[i]!;
      const b = itemIds[j]!;
      for (const [group, ids] of ALL_GROUP_ENTRIES) {
        if (ids.has(a) && ids.has(b)) {
          conflicts.push({ a, b, group });
        }
      }
    }
  }
  return conflicts;
}
