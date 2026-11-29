import { describe, expect, it } from 'vitest';
import { ADC_CHAMPIONS } from '../data/adcKnowledgePack';
import { JUNGLE_CHAMPIONS } from '../data/jungleKnowledgePack';
import {
  areItemsMutuallyExclusive,
  findConflictingPairs,
  getExclusiveGroupsForItem,
  hasExclusiveConflict,
} from './itemExclusivity';

describe('itemExclusivity', () => {
  it('detects all official mutually exclusive item groups', () => {
    // Fatality (% Armor Pen): LDR, Mortal Reminder, Serylda's, Black Cleaver, Terminus
    expect(areItemsMutuallyExclusive(3036, 3033)).toBe(true);
    expect(areItemsMutuallyExclusive(3036, 3302)).toBe(true);
    expect(areItemsMutuallyExclusive(3033, 3302)).toBe(true);
    expect(areItemsMutuallyExclusive(3071, 6694)).toBe(true);
    expect(areItemsMutuallyExclusive(3071, 3036)).toBe(true);
    expect(areItemsMutuallyExclusive(3071, 3302)).toBe(true);

    // Blight (% Magic Pen): Void Staff, Cryptbloom, Terminus, Bloodletter's Curse
    expect(areItemsMutuallyExclusive(3135, 3137)).toBe(true);
    expect(areItemsMutuallyExclusive(3135, 3302)).toBe(true);
    expect(areItemsMutuallyExclusive(3135, 8010)).toBe(true);
    expect(getExclusiveGroupsForItem(3302)).toEqual(['fatality', 'blight']);

    // Abyssal Mask (8020) was removed from Blight in Patch 15.1 and CAN combine with Void Staff
    expect(areItemsMutuallyExclusive(8020, 3135)).toBe(false);

    // Lifeline: Maw, Sterak's, Immortal Shieldbow, Protoplasm Harness (2525), Archangel's/Seraph's
    expect(areItemsMutuallyExclusive(3156, 3053)).toBe(true);
    expect(areItemsMutuallyExclusive(3156, 6673)).toBe(true);
    expect(areItemsMutuallyExclusive(3053, 6673)).toBe(true);
    expect(areItemsMutuallyExclusive(3053, 2525)).toBe(true);
    expect(areItemsMutuallyExclusive(3040, 3156)).toBe(true);

    // Immolate: Sunfire Aegis + Hollow Radiance
    expect(areItemsMutuallyExclusive(3068, 6664)).toBe(true);

    // Hydra: Tiamat upgrades + Stridebreaker
    expect(areItemsMutuallyExclusive(3074, 3748)).toBe(true);
    expect(areItemsMutuallyExclusive(6698, 6631)).toBe(true);

    // Manaflow / Tear: Muramana, Seraph's, Fimbulwinter, Whispering Circlet (2526) / Diadem of Songs (2530)
    expect(areItemsMutuallyExclusive(3004, 3042)).toBe(true);
    expect(areItemsMutuallyExclusive(3042, 3040)).toBe(true);
    expect(areItemsMutuallyExclusive(3121, 3042)).toBe(true);
    expect(areItemsMutuallyExclusive(2526, 3004)).toBe(true);
    expect(areItemsMutuallyExclusive(2530, 3040)).toBe(true);

    // Quicksilver: QSS + Mercurial Scimitar
    expect(areItemsMutuallyExclusive(3140, 3139)).toBe(true);

    // Annul: Banshee's Veil + Edge of Night
    expect(areItemsMutuallyExclusive(3102, 3814)).toBe(true);

    // Boots: Berserker's Greaves + Plated Steelcaps + Role Quest / Tier-3 boots
    expect(areItemsMutuallyExclusive(3006, 3047)).toBe(true);
    expect(areItemsMutuallyExclusive(3006, 3172)).toBe(true);
  });

  it('allows upgrading owned components while blocking competing group items and duplicate queue proposals', () => {
    // Hexdrinker (3155) upgrades into Maw (3156) ONLY — blocks Sterak's (3053) & Shieldbow (6673)
    expect(hasExclusiveConflict(3156, [3155], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3053, [3155], { allowComponentUpgrade: true })).toBe(true);
    expect(hasExclusiveConflict(6673, [3155], { allowComponentUpgrade: true })).toBe(true);

    // Last Whisper (3035) upgrades into LDR/Mortal/Serylda's — NOT Black Cleaver (3071) or Terminus (3302)
    expect(hasExclusiveConflict(3036, [3035], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3033, [3035], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(6694, [3035], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3071, [3035], { allowComponentUpgrade: true })).toBe(true);
    expect(hasExclusiveConflict(3302, [3035], { allowComponentUpgrade: true })).toBe(true);

    // QSS (3140) upgrades into Mercurial Scimitar (3139), while owning Mercurial blocks QSS
    expect(hasExclusiveConflict(3139, [3140], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3140, [3139], { allowComponentUpgrade: true })).toBe(true);

    // Tear (3070) upgrades into Manamune (3004) & Whispering Circlet (2526); transformed 3042/2530 block Tear items
    expect(hasExclusiveConflict(3004, [3070], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(2526, [3070], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3004, [3042], { allowComponentUpgrade: true })).toBe(true);
    expect(hasExclusiveConflict(3004, [2530], { allowComponentUpgrade: true })).toBe(true);

    // Tier-2 boots upgrade into matching Tier-3 Feats boots ONLY (never competing Tier-3 boots)
    expect(hasExclusiveConflict(3172, [3006], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3174, [3047], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3013, [3010], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(3174, [3006], { allowComponentUpgrade: true })).toBe(true);

    // Bami's Cinder (6660) upgrades into Sunfire (3068) or Hollow Radiance (6664), which conflict with each other
    expect(hasExclusiveConflict(3068, [6660], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(6664, [6660], { allowComponentUpgrade: true })).toBe(false);
    expect(hasExclusiveConflict(6664, [3068], { allowComponentUpgrade: true })).toBe(true);
    expect(hasExclusiveConflict(3068, [6664], { allowComponentUpgrade: true })).toBe(true);

    // Symmetric queue check (allowComponentUpgrade: false) catches both [3140, 3139] and [3155, 3156]
    expect(findConflictingPairs([3140, 3139])).toHaveLength(1);
    expect(findConflictingPairs([3155, 3156])).toHaveLength(1);
    expect(findConflictingPairs([3053, 3156])).toHaveLength(1);
    expect(findConflictingPairs([3302, 3036])).toHaveLength(1);
  });

  it('enforces zero mutually exclusive core items across every Jungle and ADC profile', () => {
    for (const champ of JUNGLE_CHAMPIONS) {
      expect(findConflictingPairs([champ.bootItemId, ...champ.coreItemIds])).toEqual([]);
    }
    for (const champ of ADC_CHAMPIONS) {
      expect(findConflictingPairs([champ.bootItemId, ...champ.coreItemIds])).toEqual([]);
    }
  });
});
