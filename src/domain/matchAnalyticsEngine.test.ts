import { describe, expect, it } from 'vitest';
import type { MatchV5Detail } from '../types/riot';
import {
  buildAnonymizedCoachDigest,
  computeAdcRecallAudit,
  computeJungleTempoIndex,
  computeObjectiveSetupScore,
} from './matchAnalyticsEngine';

function makeBaseMatch(overrides: Partial<MatchV5Detail> = {}): MatchV5Detail {
  return {
    matchId: 'EUW1_999001',
    playedAt: '2026-11-30T18:00:00Z',
    durationSeconds: 1680, // 28 min
    patch: '16.23.1',
    queueId: 420,
    role: 'JUNGLE',
    win: true,
    mapSide: 'blue',
    playerParticipantId: 2,
    championId: 234,
    championName: 'Viego',
    enemyJunglerChampionId: 64,
    enemyJunglerName: 'Lee Sin',
    kills: 8,
    deaths: 3,
    assists: 7,
    cs: 196,
    visionScore: 34,
    controlWardsBought: 4,
    teamKills: 22,
    teamObjectives: 5,
    enemyObjectives: 2,
    items: [3153, 3053, 3047],
    frames: [
      {
        minute: 10,
        position: { x: 4200, y: 4600 },
        totalGold: 3900,
        currentGold: 750,
        xp: 4800,
        cs: 68,
        jungleMinionsKilled: 56,
        enemyJunglerGold: 3300,
        enemyJunglerXp: 4200,
        enemyJunglerCs: 58,
        allyPositions: [{ x: 4500, y: 4900 }],
      },
      {
        minute: 15,
        position: { x: 9500, y: 4200 },
        totalGold: 6600,
        currentGold: 1100,
        xp: 7700,
        cs: 108,
        jungleMinionsKilled: 86,
        enemyJunglerGold: 5500,
        enemyJunglerXp: 6800,
        enemyJunglerCs: 92,
      },
    ],
    events: [
      { type: 'WARD_PLACED', timestampSec: 495, creatorId: 2 },
      { type: 'ELITE_MONSTER_KILL', timestampSec: 540, monsterType: 'DRAGON', killerTeamId: 100 },
      { type: 'WARD_PLACED', timestampSec: 840, creatorId: 2 },
      { type: 'ELITE_MONSTER_KILL', timestampSec: 885, monsterType: 'RIFTHERALD', killerTeamId: 100 },
    ],
    ...overrides,
  };
}

describe('matchAnalyticsEngine', () => {
  it('scores strong Jungle tempo with new Match-V5 fields and handles missing optional fields cleanly', () => {
    const rich = computeJungleTempoIndex(makeBaseMatch());
    expect(rich.grade).toBe('S');
    expect(rich.score).toBeGreaterThanOrEqual(85);
    expect(rich.jungleCsAt10).toBe(56);
    expect(rich.goldDiff15).toBe(1100);

    const legacy = computeJungleTempoIndex(
      makeBaseMatch({
        cs: 140,
        frames: [
          {
            minute: 10,
            position: { x: 4200, y: 4600 },
            totalGold: 3200,
            xp: 4100,
            cs: 50,
            enemyJunglerGold: 3300,
            enemyJunglerXp: 4200,
            enemyJunglerCs: 52,
          },
        ],
      })
    );
    expect(legacy.jungleCsAt10).toBe(36);
    expect(legacy.score).toBeGreaterThanOrEqual(0);
    expect(legacy.score).toBeLessThanOrEqual(100);
  });

  it('penalizes pre-objective deaths and rewards setup wards in computeObjectiveSetupScore', () => {
    const clean = computeObjectiveSetupScore(makeBaseMatch());
    expect(clean.preObjDeaths).toBe(0);
    expect(clean.setupWards).toBe(2);
    expect(clean.score).toBeGreaterThanOrEqual(78);

    const threw = computeObjectiveSetupScore(
      makeBaseMatch({
        events: [
          { type: 'CHAMPION_KILL', timestampSec: 515, victimId: 2 },
          { type: 'ELITE_MONSTER_KILL', timestampSec: 540, monsterType: 'DRAGON', killerTeamId: 200 },
        ],
        teamObjectives: 1,
        enemyObjectives: 5,
      })
    );
    expect(threw.preObjDeaths).toBe(1);
    expect(threw.score).toBeLessThan(clean.score - 20);
  });

  it('audits ADC unspent gold & greedy deaths before reset', () => {
    const greedyMatch = makeBaseMatch({
      role: 'BOTTOM',
      championId: 145,
      championName: "Kai'Sa",
      laneOpponentName: 'Jinx',
      frames: [
        {
          minute: 10,
          position: { x: 11000, y: 2000 },
          totalGold: 3900,
          currentGold: 1680,
          xp: 4400,
          cs: 82,
          enemyJunglerGold: 3500,
          enemyJunglerXp: 4200,
          enemyJunglerCs: 60,
        },
        {
          minute: 15,
          position: { x: 11000, y: 2000 },
          totalGold: 5600,
          currentGold: 1550,
          xp: 6600,
          cs: 118,
          enemyJunglerGold: 5200,
          enemyJunglerXp: 6400,
          enemyJunglerCs: 95,
        },
      ],
      events: [{ type: 'CHAMPION_KILL', timestampSec: 630, victimId: 2 }],
    });
    const audit = computeAdcRecallAudit(greedyMatch);
    expect(audit.greedyRecallCount).toBe(1);
    expect(audit.highUnspentFrames).toBe(2);
    expect(audit.score).toBeLessThan(75);
  });

  it('produces an anonymized coach digest free of personal Riot IDs or PUUIDs', () => {
    const match = makeBaseMatch();
    const tempo = computeJungleTempoIndex(match);
    const setup = computeObjectiveSetupScore(match);
    const digest = buildAnonymizedCoachDigest(match, 'jungle', { tempo, setup });
    expect(digest).toContain('Viego vs Lee Sin');
    expect(digest).toContain('Jungle Tempo Index');
    expect(digest).not.toMatch(/puuid|#/i);
  });
});
