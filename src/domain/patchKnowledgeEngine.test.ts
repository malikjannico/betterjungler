import { describe, expect, it } from 'vitest';
import {
  ADC_CHAMPIONS,
  ADC_VERIFIED_PERK_IDS,
  resolveAdcItem,
} from '../data/adcKnowledgePack';
import {
  JUNGLE_CHAMPIONS,
  hydrateDdragonCatalog,
  isItemAvailableInLivePatch,
  validateRunePage,
} from '../data/jungleKnowledgePack';
import {
  isPackStale,
  isSamePatchMajorMinor,
  mergeChampionBuildOverride,
  parseMajorMinor,
  resolveChampionBuildForProfile,
  resolveChampionRunesForProfile,
  resolveChampionSkillMaxOverride,
  resolveChampionSpellsForProfile,
  setActiveKnowledgePackPayload,
} from './patchKnowledgeEngine';
import type { DdragonItemLite, RunePageSpec } from '../types/coaching';

describe('patchKnowledgeEngine & Data Dragon patch safeguards', () => {
  it('detects pack staleness accurately by major.minor version', () => {
    expect(parseMajorMinor('16.23.1')).toEqual([16, 23]);
    expect(isPackStale('16.24.1', '16.23.1')).toBe(true);
    expect(isPackStale('17.1.1', '16.24.1')).toBe(true);
    // Hotfix bumps on the same major.minor stay fresh
    expect(isPackStale('16.23.2', '16.23.1')).toBe(false);
    expect(isPackStale('16.23.1', '16.23.1')).toBe(false);
    expect(isPackStale('invalid', '16.23.1')).toBe(false);
  });

  it('merges championOverrides with itemRemap, removedItemIds, and Data Dragon item filtering', () => {
    const itemsById: Record<number, DdragonItemLite> = {};
    for (let i = 0; i < 60; i++) {
      itemsById[1000 + i] = { id: 1000 + i, name: `Dummy ${i}`, cost: 400 };
    }
    itemsById[3006] = { id: 3006, name: "Berserker's Greaves", cost: 1100 };
    itemsById[3032] = { id: 3032, name: 'Yun Tal Wildarrows', cost: 2950 };
    itemsById[3031] = { id: 3031, name: 'Infinity Edge', cost: 3450 };
    itemsById[3094] = { id: 3094, name: 'Rapid Firecannon', cost: 2650, availableOnRift: true };
    // Item present in item.json but retired on Summoner's Rift (`availableOnRift: false`)
    itemsById[3085] = { id: 3085, name: "Runaan's (Retired Test)", cost: 2650, availableOnRift: false };
    // Notice Kraken Slayer (6672) is intentionally omitted to simulate Riot removing an item

    try {
      hydrateDdragonCatalog({
        patch: '16.24.1',
        championsById: {},
        itemsById,
        runeIds: [8000, 8200, 8008, 9111, 9104, 8014, 8226, 8236],
      });

      expect(isItemAvailableInLivePatch(3032)).toBe(true);
      expect(isItemAvailableInLivePatch(6672)).toBe(false);
      expect(isItemAvailableInLivePatch(3085)).toBe(false);
      // ADC item hydration picks up live Data Dragon gold cost update (3000 -> 2950)
      expect(resolveAdcItem(3032)?.cost).toBe(2950);

      setActiveKnowledgePackPayload({
        objectiveTimings: {
          scuttleInitialSec: 175,
          dragonFirstSpawnSec: 300,
          dragonRespawnSec: 300,
          elderRespawnSec: 360,
          voidgrubsSpawnSec: 480,
          voidgrubsDespawnSec: 885,
          heraldSpawnSec: 900,
          heraldDespawnSec: 1185,
          baronSpawnSec: 1200,
          baronRespawnSec: 360,
        },
        smiteThresholds: {
          baseDamage: 600,
          unleashedDamage: 1000,
          primalDamage: 1400,
          unleashedStacks: 20,
          primalStacks: 35,
        },
        metaTierOverrides: [],
        removedItemIds: [3094],
        championOverrides: {
          '222': {
            coreItemIds: [3032, 3031],
            notes: 'Prioritize Yun Tal first after Kraken removal.',
          },
        },
      });

      const resolved = resolveChampionBuildForProfile(222, {
        bootItemId: 3006,
        coreItemIds: [6672, 3085],
        situationalItemIds: [3094, 3031],
      });
      expect(resolved.coreItemIds).toEqual([3032, 3031]);
      expect(resolved.situationalItemIds).toEqual([]);
      expect(resolved.bootItemId).toBe(3006);
      expect(resolved.notes).toMatch(/Yun Tal/i);

      const merged = mergeChampionBuildOverride(
        {
          bootItemId: 3006,
          coreItemIds: [6672, 3032, 3031],
          situationalItemIds: [3094, 6672, 3031],
        },
        {
          notes: 'Prioritize Yun Tal first after Kraken removal.',
        },
        {
          itemRemap: { '3094': 3094 },
        }
      );

      expect(merged.coreItemIds).toEqual([3032, 3031]);
      expect(merged.situationalItemIds).toEqual([3094]);
      expect(merged.bootItemId).toBe(3006);
      expect(merged.filteredItemIds).toContain(6672);
      expect(merged.notes).toMatch(/Yun Tal/i);

      // Rune validation catches perks missing from live Data Dragon runesReforged
      const sampleAdc = ADC_CHAMPIONS[0]!;
      const issuesWithMissingPerk = validateRunePage(
        sampleAdc.recommendedRunes,
        new Set([8000, 8200, 8008, 9111, 8014])
      );
      expect(issuesWithMissingPerk.length).toBeGreaterThan(0);

      // Jungle pack rune lists stay non-empty
      expect(JUNGLE_CHAMPIONS.length).toBeGreaterThan(20);
      expect(ADC_VERIFIED_PERK_IDS.size).toBeGreaterThan(20);

      // Signed rune, spell & skill-order overrides apply when valid and fall back when invalid
      expect(isSamePatchMajorMinor('16.24.1', '16.24.3')).toBe(true);
      expect(isSamePatchMajorMinor('16.24.1', '16.23.1')).toBe(false);

      const baseJinx = ADC_CHAMPIONS.find((c) => c.championId === 222)!;
      const validOverrideRunes: RunePageSpec = {
        ...baseJinx.recommendedRunes,
        name: 'Signed 16.24 Fleet',
        selectedPerkIds: [8021, 9111, 9104, 8014, 8226, 8236, 5005, 5008, 5001] as [
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
          number,
        ],
        summaryLabels: ['Fleet Footwork', 'Triumph', 'Alacrity', 'Coup', 'Manaflow', 'Gathering'],
      };
      // Include 8021 in live runeIds for validation
      hydrateDdragonCatalog({
        patch: '16.24.1',
        championsById: {},
        itemsById,
        runeIds: [8000, 8200, 8008, 8021, 9111, 9104, 8014, 8226, 8236],
      });
      setActiveKnowledgePackPayload({
        objectiveTimings: {
          scuttleInitialSec: 175,
          dragonFirstSpawnSec: 300,
          dragonRespawnSec: 300,
          elderRespawnSec: 360,
          voidgrubsSpawnSec: 480,
          voidgrubsDespawnSec: 885,
          heraldSpawnSec: 900,
          heraldDespawnSec: 1185,
          baronSpawnSec: 1200,
          baronRespawnSec: 360,
        },
        smiteThresholds: {
          baseDamage: 600,
          unleashedDamage: 1000,
          primalDamage: 1400,
          unleashedStacks: 20,
          primalStacks: 35,
        },
        metaTierOverrides: [],
        championOverrides: {
          '222:BOTTOM': {
            role: 'BOTTOM',
            runes: validOverrideRunes,
            summonerSpells: [4, 7],
            skillMaxOrder: ['W', 'Q', 'E'],
          },
          '222:JUNGLE': {
            role: 'JUNGLE',
            summonerSpells: [4, 7], // Missing Smite (11) -> rejected for JUNGLE
          },
          '234': {
            runes: {
              ...baseJinx.recommendedRunes,
              selectedPerkIds: [999999, 9111, 9104, 8014, 8226, 8236, 5005, 5008, 5001],
            },
            summonerSpells: ['4', '11'] as unknown as [number, number],
          },
        },
      });
      expect(resolveChampionRunesForProfile(222, baseJinx.recommendedRunes, 'BOTTOM').name).toBe('Signed 16.24 Fleet');
      // Role isolation: BOTTOM override must not bleed into JUNGLE
      expect(resolveChampionRunesForProfile(222, baseJinx.recommendedRunes, 'JUNGLE').name).toBe(
        baseJinx.recommendedRunes.name
      );
      expect(resolveChampionSpellsForProfile(222, [4, 21], 'BOTTOM')).toEqual([4, 7]);
      // JUNGLE spell overrides without Smite (11) or with string IDs fall back safely
      expect(resolveChampionSpellsForProfile(222, [4, 11], 'JUNGLE')).toEqual([4, 11]);
      expect(resolveChampionSpellsForProfile(234, [4, 11], 'JUNGLE')).toEqual([4, 11]);
      expect(resolveChampionSkillMaxOverride(222, 'BOTTOM')).toEqual(['W', 'Q', 'E']);
      expect(resolveChampionSkillMaxOverride(222, 'JUNGLE')).toBeNull();
      // Invalid keystone falls back safely to base rune page
      expect(resolveChampionRunesForProfile(234, baseJinx.recommendedRunes).name).toBe(
        baseJinx.recommendedRunes.name
      );

      // Mutually exclusive core items & conflicting situational items in overrides are filtered cleanly
      const mergedExclusive = mergeChampionBuildOverride(
        {
          bootItemId: 3006,
          coreItemIds: [6692, 6610, 3071],
          situationalItemIds: [3053],
        },
        {
          bootItemId: 3006,
          coreItemIds: [3032, 3071, 6694],
          situationalItemIds: [6694, 3009, 3026],
        },
        {
          isItemAvailable: () => true,
        }
      );
      expect(mergedExclusive.coreItemIds).toEqual([3032, 3071]);
      expect(mergedExclusive.situationalItemIds).toEqual([3026]);
      expect(mergedExclusive.filteredItemIds).toContain(6694);
      expect(mergedExclusive.filteredItemIds).toContain(3009);
    } finally {
      setActiveKnowledgePackPayload(null);
      hydrateDdragonCatalog({ patch: '16.23.1', championsById: {}, itemsById: {} });
    }
  });
});
