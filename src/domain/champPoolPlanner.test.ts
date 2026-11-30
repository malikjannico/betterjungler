import { describe, expect, it } from 'vitest';
import type { MatchV5Detail } from '../types/riot';
import { buildChampionPoolPlan } from './champPoolPlanner';

function makeMatch(id: string, role: 'JUNGLE' | 'BOTTOM', champId: number, champName: string, win: boolean): MatchV5Detail {
  return {
    matchId: id,
    playedAt: '2026-11-30T18:00:00Z',
    durationSeconds: 1600,
    patch: '16.23.1',
    queueId: 420,
    role,
    win,
    mapSide: 'blue',
    playerParticipantId: 1,
    championId: champId,
    championName: champName,
    enemyJunglerChampionId: 64,
    enemyJunglerName: 'Lee Sin',
    kills: 7,
    deaths: 3,
    assists: 8,
    cs: role === 'BOTTOM' ? 210 : 180,
    visionScore: 28,
    controlWardsBought: 2,
    teamKills: 20,
    teamObjectives: 4,
    enemyObjectives: 2,
    items: [],
    frames: [],
    events: [],
  };
}

describe('champPoolPlanner', () => {
  it('builds a 3-slot Jungle champion pool anchored by player win rate and complementary damage', () => {
    const matches: MatchV5Detail[] = [
      makeMatch('M1', 'JUNGLE', 234, 'Viego', true),
      makeMatch('M2', 'JUNGLE', 234, 'Viego', true),
      makeMatch('M3', 'JUNGLE', 234, 'Viego', true),
      makeMatch('M4', 'JUNGLE', 234, 'Viego', true),
      makeMatch('M5', 'JUNGLE', 254, 'Vi', false),
      makeMatch('M6', 'BOTTOM', 145, "Kai'Sa", true),
    ];

    const plan = buildChampionPoolPlan(matches, 'jungle');
    expect(plan.role).toBe('jungle');
    expect(plan.totalRoleMatches).toBe(5);
    expect(plan.slots).toHaveLength(3);
    expect(plan.slots.map((s) => s.slot)).toEqual([
      'Primary Carry',
      'Blind Pick',
      'Counter / Flex',
    ]);
    expect(plan.slots[0]?.championName).toBe('Viego');
    expect(plan.slots[0]?.winRatePct).toBe(100);
  });

  it('builds a strictly ADC-isolated pool when active role is bottom', () => {
    const matches: MatchV5Detail[] = [
      makeMatch('A1', 'BOTTOM', 145, "Kai'Sa", true),
      makeMatch('A2', 'BOTTOM', 145, "Kai'Sa", true),
      makeMatch('J1', 'JUNGLE', 234, 'Viego', false),
    ];
    const plan = buildChampionPoolPlan(matches, 'bottom');
    expect(plan.role).toBe('bottom');
    expect(plan.totalRoleMatches).toBe(2);
    expect(plan.slots[0]?.championName).not.toBe('Viego');
  });
});
