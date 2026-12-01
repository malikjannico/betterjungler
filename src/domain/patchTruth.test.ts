import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADC_CHAMPIONS, ADC_ITEM_CATALOG } from '../data/adcKnowledgePack';
import { ITEM_CATALOG, JUNGLE_CHAMPIONS, validateRunePage } from '../data/jungleKnowledgePack';
import { getSeasonRules } from './gameRules';
import { findConflictingPairs, hasSpellbladeConflict } from './itemExclusivity';
import { computeSmiteProgression } from './liveCoachEngine';
import { computeSkillOrderAdvice } from './skillOrderEngine';
import { generateWinConditionPlan } from './winConditionEngine';
import type { LiveGameData } from '../types/riot';

/**
 * Patch 16.23.1 ground-truth regression checks.
 * Prevents reintroducing removed/unavailable items, mis-tagged penetration items,
 * or outdated objective/clear timings.
 */
describe('Patch 16.23.1 ground-truth integrity', () => {
  it('never recommends unavailable/removed item 6701 (Opportunity) in Jungle or ADC catalogs', () => {
    expect(ITEM_CATALOG[6701]).toBeUndefined();
    expect(ADC_ITEM_CATALOG[6701]).toBeUndefined();
    for (const jg of JUNGLE_CHAMPIONS) {
      expect(jg.coreItemIds).not.toContain(6701);
      expect(jg.situationalItemIds).not.toContain(6701);
      for (const variant of jg.formVariants ?? []) {
        expect(variant.coreItemIds).not.toContain(6701);
        expect(variant.situationalItemIds).not.toContain(6701);
      }
    }
    for (const adc of ADC_CHAMPIONS) {
      expect(adc.coreItemIds).not.toContain(6701);
      expect(adc.situationalItemIds).not.toContain(6701);
    }
  });

  it('never tags BotRK (3153) or Liandry’s Torment (6653) as armor/magic penetration', () => {
    expect(ITEM_CATALOG[3153]?.tags).not.toContain('armor-pen');
    expect(ADC_ITEM_CATALOG[3153]?.tags).not.toContain('armor-pen');
    expect(ITEM_CATALOG[6653]?.tags).not.toContain('magic-pen');
    expect(ADC_ITEM_CATALOG[6653]?.tags).not.toContain('magic-pen');
  });

  it('keeps verified skill logic (Kindred Lv1 W, Udyr 6-rank stances, Elise innate R, Aphelios stats)', () => {
    expect(
      computeSkillOrderAdvice('Kindred', 1, {
        Q: { abilityLevel: 0 },
        W: { abilityLevel: 0 },
        E: { abilityLevel: 0 },
        R: { abilityLevel: 0 },
      }).nextSkill
    ).toBe('W');

    expect(
      computeSkillOrderAdvice('Udyr', 1, {
        Q: { abilityLevel: 0 },
        W: { abilityLevel: 0 },
        E: { abilityLevel: 0 },
        R: { abilityLevel: 0 },
      }).nextSkill
    ).toBe('R');

    expect(
      computeSkillOrderAdvice('Elise', 1, {
        Q: { abilityLevel: 0 },
        W: { abilityLevel: 0 },
        E: { abilityLevel: 0 },
        R: { abilityLevel: 1 },
      }).unspentPoints
    ).toBe(1);

    expect(
      computeSkillOrderAdvice('Aphelios', 6, {
        Q: { abilityLevel: 5 },
        W: { abilityLevel: 0 },
        E: { abilityLevel: 0 },
        R: { abilityLevel: 1 },
      }).nextSkill
    ).toBe('Q');
  });

  it('references 8:00 Voidgrubs in top-lane win condition tips rather than 6:00', () => {
    const plan = generateWinConditionPlan({
      allyRoles: { top: 58, jungle: 234, middle: 61, bottom: 145, utility: 111 },
      enemyRoles: { top: 266, jungle: 56, middle: 517, bottom: 222, utility: 16 },
      playerChampionId: 234,
      mapSide: 'blue',
    });
    expect(plan.laneGankability[0]!.tip).toContain('8:00 Voidgrubs');
    expect(plan.laneGankability[0]!.tip).not.toContain('6:00 Voidgrubs');
  });

  it('reconciles Season 16 item gold prices across Jungle and ADC catalogs and validates all champion profiles', () => {
    expect(ITEM_CATALOG[6672]?.cost).toBe(3000);
    expect(ADC_ITEM_CATALOG[6672]?.cost).toBe(3000);
    expect(ITEM_CATALOG[3036]?.cost).toBe(3300);
    expect(ADC_ITEM_CATALOG[3036]?.cost).toBe(3300);
    expect(ITEM_CATALOG[3089]?.cost).toBe(3500);
    expect(ADC_ITEM_CATALOG[3089]?.cost).toBe(3500);
    expect(ITEM_CATALOG[2520]?.cost).toBe(3200);
    expect(ITEM_CATALOG[6676]?.cost).toBe(3000);
    expect(ITEM_CATALOG[3033]?.cost).toBe(3000);
    expect(ADC_ITEM_CATALOG[3123]?.cost).toBe(800);

    for (const [idStr, jgItem] of Object.entries(ITEM_CATALOG)) {
      const adcItem = ADC_ITEM_CATALOG[Number(idStr)];
      if (adcItem) {
        expect(jgItem.cost).toBe(adcItem.cost);
      }
    }

    for (const jg of JUNGLE_CHAMPIONS) {
      expect(validateRunePage(jg.recommendedRunes)).toEqual([]);
      expect(findConflictingPairs([...jg.coreItemIds, jg.bootItemId])).toEqual([]);
      const seenCore: number[] = [];
      for (const id of jg.coreItemIds) {
        expect(hasSpellbladeConflict(id, seenCore)).toBe(false);
        seenCore.push(id);
      }
      for (const variant of jg.formVariants ?? []) {
        expect(validateRunePage(variant.recommendedRunes)).toEqual([]);
        expect(findConflictingPairs([...variant.coreItemIds, variant.bootItemId])).toEqual([]);
      }
    }

    for (const adc of ADC_CHAMPIONS) {
      expect(validateRunePage(adc.recommendedRunes)).toEqual([]);
      expect(findConflictingPairs([...adc.coreItemIds, adc.bootItemId])).toEqual([]);
      const seenCore: number[] = [];
      for (const id of adc.coreItemIds) {
        expect(hasSpellbladeConflict(id, seenCore)).toBe(false);
        seenCore.push(id);
      }
    }
  });

  it('uses gameRules.ts Season 16 timings as single source of truth and reads live Smite spell names', () => {
    const rules = getSeasonRules();
    expect(rules.minionSpawnSec).toBe(30);
    expect(rules.buffWolvesRaptorsSpawnSec).toBe(55);
    expect(rules.grompKrugsSpawnSec).toBe(67);
    expect(rules.turretPlatesFallSec).toBe(840);
    expect(rules.objectiveTimings.scuttleInitialSec).toBe(175);
    expect(rules.objectiveTimings.dragonFirstSpawnSec).toBe(300);
    expect(rules.objectiveTimings.voidgrubsSpawnSec).toBe(480);
    expect(rules.objectiveTimings.heraldSpawnSec).toBe(900);
    expect(rules.objectiveTimings.baronSpawnSec).toBe(1200);
    expect(rules.smiteThresholds).toEqual({
      baseDamage: 600,
      unleashedDamage: 1000,
      primalDamage: 1400,
      unleashedStacks: 20,
      primalStacks: 35,
    });

    const baseGame: LiveGameData = {
      activePlayer: {
        summonerName: 'Jungler',
        level: 6,
        currentGold: 500,
        championStats: {
          attackDamage: 90,
          abilityPower: 0,
          armor: 45,
          magicResist: 35,
          currentHealth: 1100,
          maxHealth: 1100,
          moveSpeed: 345,
        },
      },
      allPlayers: [
        {
          summonerName: 'Jungler',
          championName: 'Viego',
          team: 'ORDER',
          position: 'JUNGLE',
          level: 6,
          isDead: false,
          respawnTimer: 0,
          items: [],
          scores: { kills: 0, deaths: 0, assists: 0, creepScore: 20, wardScore: 2 },
          summonerSpells: {
            summonerSpellOne: { displayName: 'Flash' },
            summonerSpellTwo: { displayName: 'Unleashed Smite' },
          },
        },
      ],
      events: { Events: [] },
      gameData: { gameMode: 'CLASSIC', gameTime: 400, mapName: 'Map11', mapNumber: 11 },
    };
    expect(computeSmiteProgression(baseGame).tierName).toBe('Unleashed');
    baseGame.allPlayers[0]!.summonerSpells!.summonerSpellTwo!.displayName = 'Primal Smite';
    expect(computeSmiteProgression(baseGame).tierName).toBe('Primal');

    const guardedFiles = [
      'src/domain/liveCoachEngine.ts',
      'src/domain/postGameReviewEngine.ts',
      'src/domain/personalLearningEngine.ts',
    ];
    for (const rel of guardedFiles) {
      const text = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(text).toContain("from './gameRules'");
      expect(text).not.toMatch(/spawnWindows\s*=\s*\[\s*300/);
      expect(text).not.toMatch(/KEY_SPAWN_SECONDS\s*=/);
    }
  });
});
