import { describe, expect, it } from 'vitest';
import { ADC_CHAMPIONS, ADC_ITEM_CATALOG } from '../data/adcKnowledgePack';
import { ITEM_CATALOG, JUNGLE_CHAMPIONS } from '../data/jungleKnowledgePack';
import { computeSkillOrderAdvice } from './skillOrderEngine';
import { generateWinConditionPlan } from './winConditionEngine';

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
});
