import { describe, expect, it } from 'vitest';
import {
  JUNGLE_CHAMPIONS,
  getChampionMeta,
  hydrateDdragonCatalog,
  validateRunePage,
} from '../data/jungleKnowledgePack';
import {
  analyzeTeamComposition,
  computePersonalBanSuggestions,
  computePersonalChampStats,
  inferEnemyJunglerId,
  recommendJunglePicks,
  sanitizeChampSelectSession,
  scoreChampion,
} from './champSelectEngine';
import { DEMO_HIGH_ELO_SNAPSHOT } from './postGameFixtures';
import { DEMO_CHAMP_SELECT } from './simulationFixtures';

describe('champSelectEngine', () => {
  it('enforces Ranked Solo/Duo anonymity masking for non-local/non-party allies and masks enemies in all queues', () => {
    const sanitized = sanitizeChampSelectSession(DEMO_CHAMP_SELECT);
    expect(sanitized.myTeam[0]?.displayName).toBe('Ally 1');
    expect(sanitized.myTeam[1]?.displayName).toBe('Ally 2');
    expect(sanitized.myTeam[3]?.displayName).toBe('You (Jungler)');
    expect(sanitized.theirTeam[0]?.displayName).toBe('Enemy 1');
    expect(sanitized.theirTeam[4]?.displayName).toBe('Enemy 5');

    const nonRanked = sanitizeChampSelectSession({
      ...DEMO_CHAMP_SELECT,
      queueId: 400,
      isRankedSoloDuo: false,
      theirTeam: DEMO_CHAMP_SELECT.theirTeam.map((slot, i) => ({
        ...slot,
        displayName: `SecretEnemy${i + 1}`,
      })),
    });
    expect(nonRanked.theirTeam[0]?.displayName).toBe('Enemy 1');
    expect(nonRanked.theirTeam[4]?.displayName).toBe('Enemy 5');
  });

  it('detects full-AD team composition gaps', () => {
    // Renekton (58), Yasuo (157), Jinx (222), Pyke (555) -> 0 AP
    const analysis = analyzeTeamComposition([58, 157, 222, 555]);
    expect(analysis.apScore).toBe(0);
    expect(analysis.gaps).toContain('Needs AP threat (full AD risk)');
  });

  it('excludes banned/picked champions and prioritizes AP/frontline when allies are full AD', () => {
    const recs = recommendJunglePicks({
      allyChampionIds: [58, 157, 222, 555], // Full AD, low frontline
      enemyChampionIds: [266, 234, 517, 51, 16],
      bannedChampionIds: [876, 64], // Lillia & Lee Sin banned
      enemyJunglerId: 234, // Viego
      masteryChampionIds: [32], // Amumu mastery
    });

    expect(recs.length).toBe(5);
    const ids = recs.map((r) => r.champion.championId);
    expect(ids).not.toContain(234);
    expect(ids).not.toContain(876);
    expect(ids).not.toContain(64);
    // Amumu (32) fills AP, frontline, engage, CC, counters Viego, and matches mastery
    expect(recs[0]?.champion.championId).toBe(32);
  });

  it('blends High-Elo Match-V5 sample winrates into Champ Select rationale', () => {
    const recs = recommendJunglePicks({
      allyChampionIds: [58, 61, 145, 111],
      enemyChampionIds: [266, 56, 517, 222, 16],
      bannedChampionIds: [],
      highEloMeta: DEMO_HIGH_ELO_SNAPSHOT,
    });

    const sampled = recs.find((r) =>
      r.reasons.some((reason) => reason.includes('High-Elo Sample'))
    );
    expect(sampled).toBeDefined();
  });

  it('includes expanded 32-jungler roster and resolves dynamic Data Dragon metadata', () => {
    expect(JUNGLE_CHAMPIONS.length).toBeGreaterThanOrEqual(32);

    hydrateDdragonCatalog({
      patch: '16.1.1',
      championsById: {
        9999: { id: 9999, key: 'TestMage', name: 'Test Mage', tags: ['Mage'] },
      },
      itemsById: {},
    });

    const meta = getChampionMeta(9999);
    expect(meta.name).toBe('Test Mage');
    expect(meta.damageProfile).toBe('ap');
  });

  it('validates all 32 jungler rune pages contain zero removed Riot rune IDs and infers enemy jungler by Smite', () => {
    for (const champ of JUNGLE_CHAMPIONS) {
      const issues = validateRunePage(champ.recommendedRunes);
      expect(issues, `${champ.name} rune issues: ${issues.join(', ')}`).toEqual([]);
    }

    const smiteInferred = inferEnemyJunglerId([
      {
        cellId: 5,
        team: 'enemy',
        displayName: 'Enemy 1',
        championId: 86,
        assignedPosition: 'unknown',
        spell1Id: 4,
        spell2Id: 12,
        isLocalPlayer: false,
        isPartyMember: false,
        completed: true,
      },
      {
        cellId: 6,
        team: 'enemy',
        displayName: 'Enemy 2',
        championId: 64,
        assignedPosition: 'unknown',
        spell1Id: 11,
        spell2Id: 4,
        isLocalPlayer: false,
        isPartyMember: false,
        completed: true,
      },
    ]);
    expect(smiteInferred).toBe(64);

    const soloDuoHiddenInferred = inferEnemyJunglerId([
      {
        cellId: 5,
        team: 'enemy',
        displayName: 'Enemy 1',
        championId: 86, // Garen (top, not in JUNGLE_CHAMPIONS)
        assignedPosition: 'unknown',
        spell1Id: 0,
        spell2Id: 0,
        isLocalPlayer: false,
        isPartyMember: false,
        completed: true,
      },
      {
        cellId: 6,
        team: 'enemy',
        displayName: 'Enemy 2',
        championId: 234, // Viego (sole jungle pool pick)
        assignedPosition: 'unknown',
        spell1Id: 0,
        spell2Id: 0,
        isLocalPlayer: false,
        isPartyMember: false,
        completed: true,
      },
    ]);
    expect(soloDuoHiddenInferred).toBe(234);
  });

  it('weights personal rolling win rate via Bayesian shrinkage when a jungler has >= 3 games', () => {
    const personalStats = computePersonalChampStats([
      { championId: 234, win: true }, // Viego: 4G 100% WR -> (4 + 6)/16 = 62.5% shrunk
      { championId: 234, win: true },
      { championId: 234, win: true },
      { championId: 234, win: true },
      { championId: 121, win: true }, // Kha'Zix: 2G (below >= 3 threshold)
      { championId: 121, win: true },
      { championId: 64, win: false }, // Lee Sin: 4G 0% WR (negative bias warning)
      { championId: 64, win: false },
      { championId: 64, win: false },
      { championId: 64, win: false },
    ]);

    const recs = recommendJunglePicks({
      allyChampionIds: [58, 61, 145, 111],
      enemyChampionIds: [266, 56, 517, 222, 16],
      bannedChampionIds: [],
      masteryChampionIds: [234, 121, 64],
      personalStats,
    });

    const viego = recs.find((r) => r.champion.championId === 234);
    const khazix = recs.find((r) => r.champion.championId === 121);
    const leeSin = recs.find((r) => r.champion.championId === 64);
    expect(viego?.reasons.some((r) => r.includes('Your 100% WR (4G'))).toBe(true);
    expect(viego?.reasons.some((r) => r.includes('shrunk'))).toBe(true);
    if (khazix) {
      expect(khazix.reasons.some((r) => r.includes('Your '))).toBe(false);
    }
    if (leeSin) {
      expect(leeSin.warnings.some((w) => w.includes('Low personal WR: 0% (4G)'))).toBe(true);
    }
  });

  it('applies signed patch pack metaTierOverrides to scores and surfaces override reason', () => {
    const kha = JUNGLE_CHAMPIONS.find((c) => c.championId === 121)!;
    expect(kha).toBeDefined();

    const baseScore = scoreChampion(kha, {
      allyIds: [58, 61, 145, 111],
      enemyIds: [266, 56, 517, 222, 16],
      masterySet: new Set([121]),
    });
    const boostedScore = scoreChampion(kha, {
      allyIds: [58, 61, 145, 111],
      enemyIds: [266, 56, 517, 222, 16],
      masterySet: new Set([121]),
      metaTierOverrides: [
        {
          championId: 121,
          championName: "Kha'Zix",
          metaTier: 'S+',
          metaScore: 99,
        },
      ],
    });

    expect(boostedScore.breakdown.meta).toBeGreaterThan(baseScore.breakdown.meta);
    expect(boostedScore.totalScore).toBeGreaterThan(baseScore.totalScore);
    expect(boostedScore.reasons).toContain('Signed Patch Pack S+-tier override (99.0)');

    const recs = recommendJunglePicks({
      allyChampionIds: [58, 61, 145, 111],
      enemyChampionIds: [266, 56, 517, 222, 16],
      bannedChampionIds: [],
      masteryChampionIds: [121],
      metaTierOverrides: [
        {
          championId: 121,
          championName: "Kha'Zix",
          metaTier: 'S+',
          metaScore: 99,
        },
      ],
    });
    const topKha = recs.find((r) => r.champion.championId === 121);
    expect(topKha).toBeDefined();
    expect(topKha?.reasons).toContain('Signed Patch Pack S+-tier override (99.0)');
  });

  it('ignores stale High-Elo Meta Snapshot when patchVersion major.minor differs', () => {
    const recs = recommendJunglePicks({
      allyChampionIds: [58, 61, 145, 111],
      enemyChampionIds: [266, 56, 517, 222, 16],
      bannedChampionIds: [],
      highEloMeta: { ...DEMO_HIGH_ELO_SNAPSHOT, patch: '16.22.1' },
      patchVersion: '16.23.1',
    });

    const sampled = recs.find((r) =>
      r.reasons.some((reason) => reason.includes('High-Elo Sample'))
    );
    expect(sampled).toBeUndefined();
  });

  it('disambiguates enemy jungler from flex picks and names live matchup & ally synergy reasons', () => {
    const enemyJungler = inferEnemyJunglerId([
      {
        cellId: 5,
        team: 'enemy',
        displayName: 'Enemy 1',
        championId: 517, // Sylas (flex mid/jg)
        assignedPosition: 'unknown',
        spell1Id: 0,
        spell2Id: 0,
        isLocalPlayer: false,
        isPartyMember: false,
        completed: true,
      },
      {
        cellId: 6,
        team: 'enemy',
        displayName: 'Enemy 2',
        championId: 64, // Lee Sin (dedicated jungler)
        assignedPosition: 'unknown',
        spell1Id: 0,
        spell2Id: 0,
        isLocalPlayer: false,
        isPartyMember: false,
        completed: true,
      },
    ]);
    expect(enemyJungler).toBe(64);

    const amumu = JUNGLE_CHAMPIONS.find((c) => c.championId === 32)!;
    const scored = scoreChampion(amumu, {
      allyIds: [222, 111], // Jinx (synergy)
      enemyIds: [122, 64, 157, 51], // AD-heavy enemy team + Lee Sin
      enemyJunglerId: 64,
      masterySet: new Set(),
    });
    expect(scored.reasons.some((r) => r.includes('Favorable jungle matchup vs Lee Sin'))).toBe(
      true
    );
    expect(scored.reasons.some((r) => r.includes('Strong combo synergy with Jinx'))).toBe(true);
    expect(scored.reasons).toContain('Durable armor-scaling frontline vs AD-heavy enemies');
  });

  it('computes personal ban suggestions strictly from >=3 local matches below 50% WR', () => {
    const baseMatch = {
      matchId: 'EUW1_1',
      playedAt: '2026-11-30T10:00:00Z',
      durationSeconds: 1800,
      patch: '16.23.1',
      queueId: 420,
      role: 'JUNGLE',
      win: false,
      mapSide: 'blue' as const,
      playerParticipantId: 2,
      championId: 234,
      championName: 'Viego',
      enemyJunglerChampionId: 64,
      enemyJunglerName: 'LeeSin',
      kills: 2,
      deaths: 5,
      assists: 4,
      cs: 160,
      visionScore: 18,
      controlWardsBought: 2,
      teamKills: 14,
      teamObjectives: 2,
      enemyObjectives: 4,
      items: [],
      frames: [],
      events: [],
    };
    const matches = [
      baseMatch,
      { ...baseMatch, matchId: 'EUW1_2' },
      { ...baseMatch, matchId: 'EUW1_3' },
      { ...baseMatch, matchId: 'EUW1_4', enemyJunglerChampionId: 121, enemyJunglerName: 'Khazix', win: true },
    ];
    const bans = computePersonalBanSuggestions(matches, 'jungle');
    expect(bans).toHaveLength(1);
    expect(bans[0]!.championId).toBe(64);
    expect(bans[0]!.winRatePct).toBe(0);
  });
});
