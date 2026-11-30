import { describe, expect, it } from 'vitest';
import { setActiveKnowledgePackPayload } from './patchKnowledgeEngine';
import { computeSkillOrderAdvice } from './skillOrderEngine';

describe('skillOrderEngine', () => {
  it('follows level 1-3 basic unlocks before maximizing primary skill (KaiSa & Lee Sin)', () => {
    const lv1 = computeSkillOrderAdvice("Kai'Sa", 1, {
      Q: { abilityLevel: 0 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 0 },
    });
    expect(lv1.nextSkill).toBe('Q');
    expect(lv1.unspentPoints).toBe(1);
    expect(lv1.promptLabel).toBe('LEVEL Q NOW');
    expect(lv1.maxOrderLabel).toBe('R > Q > E > W');

    const lv2 = computeSkillOrderAdvice("Kai'Sa", 2, {
      Q: { abilityLevel: 1 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 0 },
    });
    expect(lv2.nextSkill).toBe('W');
    expect(lv2.unspentPoints).toBe(1);

    const lv3 = computeSkillOrderAdvice('Lee Sin', 3, {
      Q: { abilityLevel: 1 },
      W: { abilityLevel: 1 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 0 },
    });
    expect(lv3.nextSkill).toBe('E');
    expect(lv3.maxOrderLabel).toBe('R > Q > W > E');
  });

  it('prioritizes R at levels 6, 11, and 16 and falls back to secondary when primary hits rank cap', () => {
    const lv6 = computeSkillOrderAdvice('Jinx', 6, {
      Q: { abilityLevel: 3 },
      W: { abilityLevel: 1 },
      E: { abilityLevel: 1 },
      R: { abilityLevel: 0 },
    });
    expect(lv6.nextSkill).toBe('R');
    expect(lv6.unspentPoints).toBe(1);

    // At level 8 (with Q already at rank 4 = cap for level 8), next legal point goes to secondary W!
    const lv8 = computeSkillOrderAdvice('Jinx', 8, {
      Q: { abilityLevel: 4 },
      W: { abilityLevel: 1 },
      E: { abilityLevel: 1 },
      R: { abilityLevel: 1 },
    });
    expect(lv8.nextSkill).toBe('W');

    // When 0 unspent points, previews the next level-up cleanly
    const spent = computeSkillOrderAdvice('Jinx', 9, {
      Q: { abilityLevel: 5 },
      W: { abilityLevel: 2 },
      E: { abilityLevel: 1 },
      R: { abilityLevel: 1 },
    });
    expect(spent.unspentPoints).toBe(0);
    expect(spent.nextSkill).toBe('W');
    expect(spent.promptLabel).toBe('NEXT: W');
  });

  it('returns MAXED at level 18 with all 18 points allocated', () => {
    const maxed = computeSkillOrderAdvice('Viego', 18, {
      Q: { abilityLevel: 5 },
      W: { abilityLevel: 5 },
      E: { abilityLevel: 5 },
      R: { abilityLevel: 3 },
    });
    expect(maxed.nextSkill).toBeNull();
    expect(maxed.unspentPoints).toBe(0);
    expect(maxed.promptLabel).toBe('MAXED');
  });

  it('honors active signed patch pack skillMaxOrder overrides when championId is provided', () => {
    try {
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
          '222': { skillMaxOrder: ['W', 'Q', 'E'] },
        },
      });
      const overridden = computeSkillOrderAdvice(
        'Jinx',
        4,
        {
          Q: { abilityLevel: 1 },
          W: { abilityLevel: 1 },
          E: { abilityLevel: 1 },
          R: { abilityLevel: 0 },
        },
        222
      );
      expect(overridden.maxOrderLabel).toBe('R > W > Q > E');
      expect(overridden.nextSkill).toBe('W');
    } finally {
      setActiveKnowledgePackPayload(null);
    }
  });

  it('preserves Kindred Lv1 W, supports Udyr 6-rank stances, innate-R champs (Elise), and Aphelios stats', () => {
    const kindred = computeSkillOrderAdvice('Kindred', 1, {
      Q: { abilityLevel: 0 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 0 },
    });
    expect(kindred.nextSkill).toBe('W');

    const khazix = computeSkillOrderAdvice("Kha'Zix", 4, {
      Q: { abilityLevel: 1 },
      W: { abilityLevel: 1 },
      E: { abilityLevel: 1 },
      R: { abilityLevel: 0 },
    });
    expect(khazix.maxOrderLabel).toBe('R > Q > W > E');

    const ekko = computeSkillOrderAdvice('Ekko', 1, {
      Q: { abilityLevel: 0 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 0 },
    });
    expect(ekko.nextSkill).toBe('Q');

    const udyrLv1 = computeSkillOrderAdvice('Udyr', 1, {
      Q: { abilityLevel: 0 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 0 },
    });
    expect(udyrLv1.nextSkill).toBe('R');
    const udyrLv11 = computeSkillOrderAdvice('Udyr', 11, {
      Q: { abilityLevel: 1 },
      W: { abilityLevel: 3 },
      E: { abilityLevel: 1 },
      R: { abilityLevel: 5 },
    });
    expect(udyrLv11.nextSkill).toBe('R');

    const eliseLv1 = computeSkillOrderAdvice('Elise', 1, {
      Q: { abilityLevel: 0 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 1 },
    });
    expect(eliseLv1.unspentPoints).toBe(1);
    expect(eliseLv1.nextSkill).toBe('W');

    const eliseLv6 = computeSkillOrderAdvice('Elise', 6, {
      Q: { abilityLevel: 3 },
      W: { abilityLevel: 1 },
      E: { abilityLevel: 1 },
      R: { abilityLevel: 1 },
    });
    expect(eliseLv6.nextSkill).toBe('R');

    const apheliosLv6 = computeSkillOrderAdvice('Aphelios', 6, {
      Q: { abilityLevel: 5 },
      W: { abilityLevel: 0 },
      E: { abilityLevel: 0 },
      R: { abilityLevel: 1 },
    });
    expect(apheliosLv6.unspentPoints).toBe(1);
    expect(apheliosLv6.nextSkill).toBe('Q');
    expect(apheliosLv6.maxOrderLabel).toContain('Q (AD)');
  });
});
