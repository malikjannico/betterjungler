import { describe, expect, it } from 'vitest';
import { getHydratedDdragonCatalog, hydrateDdragonCatalog } from '../data/jungleKnowledgePack';
import { ADC_FORBIDDEN_ITEM_IDS } from './adc/adcLiveEngine';
import {
  computeGoldToComplete,
  extractLiveMatchState,
  rankMacroCues,
  type LiveMatchState,
} from './liveMatchState';
import type { LiveGameData, LivePlayer } from '../types/riot';

function makePlayer(
  championName: string,
  team: 'ORDER' | 'CHAOS',
  opts: Partial<LivePlayer> & { items?: LivePlayer['items']; kills?: number; deaths?: number } = {}
): LivePlayer {
  return {
    summonerName: opts.summonerName ?? `${championName}-${team}`,
    championName,
    team,
    position: opts.position ?? '',
    level: opts.level ?? 11,
    isDead: opts.isDead ?? false,
    respawnTimer: opts.respawnTimer ?? 0,
    items: opts.items ?? [],
    scores: {
      kills: opts.kills ?? opts.scores?.kills ?? 0,
      deaths: opts.deaths ?? opts.scores?.deaths ?? 0,
      assists: opts.scores?.assists ?? 2,
      creepScore: opts.scores?.creepScore ?? 120,
      wardScore: opts.scores?.wardScore ?? 10,
    },
    summonerSpells: opts.summonerSpells,
  };
}

function makeLiveGame(overrides: Partial<LiveGameData> = {}): LiveGameData {
  return {
    activePlayer: {
      summonerName: 'You',
      level: 11,
      currentGold: 800,
      championStats: {
        attackDamage: 180,
        abilityPower: 0,
        armor: 70,
        magicResist: 45,
        currentHealth: 1500,
        maxHealth: 2000,
        moveSpeed: 390,
      },
      ...overrides.activePlayer,
    },
    allPlayers: overrides.allPlayers ?? [
      makePlayer('Viego', 'ORDER', {
        summonerName: 'You',
        position: 'JUNGLE',
        summonerSpells: { summonerSpellOne: { displayName: 'Smite' } },
      }),
    ],
    events: overrides.events ?? { Events: [] },
    gameData: {
      gameMode: 'CLASSIC',
      gameTime: 1000,
      mapName: 'Map11',
      mapNumber: 11,
      ...overrides.gameData,
    },
  };
}

describe('liveMatchState', () => {
  it('enforces compile-time Riot compliance boundary against hidden enemy telemetry', () => {
    const state = extractLiveMatchState(makeLiveGame());
    const allowedTopKeys = [
      'activeBaronBuff',
      'activeElderBuff',
      'activeInhibDown',
      'aliveAllies',
      'aliveEnemies',
      'allies',
      'allyAntiHealCount',
      'allyArmorShredCount',
      'allyJungler',
      'counterpartItemDelta',
      'counterpartLevelDelta',
      'deadAllyJungler',
      'deadEnemies',
      'deadEnemyJungler',
      'enemies',
      'enemyJungler',
      'gameStateTone',
      'gameTime',
      'laneOpponent',
      'recentAce',
      'self',
      'selfHpPct',
      'teamItemGoldDelta',
    ].sort();
    expect(Object.keys(state).sort()).toEqual(allowedTopKeys);

    // @ts-expect-error enemyCooldowns is statically banned by LiveMatchState
    const invalidA: LiveMatchState = { ...state, enemyCooldowns: {} };
    // @ts-expect-error enemyPositions is statically banned by LiveMatchState
    const invalidB: LiveMatchState = { ...state, enemyPositions: [] };
    expect([invalidA, invalidB]).toHaveLength(2);
  });

  it('subtracts owned component gold recursively without double counting or leaking forbidden ADC items', () => {
    // Infinity Edge (3031, 3500g) builds from B.F. Sword (1300g) + Pickaxe (875g) + Cloak of Agility (600g)
    const result = computeGoldToComplete(
      3031,
      [
        { itemID: 1038, displayName: 'B.F. Sword', count: 1, slot: 0, price: 1300 },
        { itemID: 1037, displayName: 'Pickaxe', count: 1, slot: 1, price: 875 },
      ],
      600,
      { forbiddenIds: ADC_FORBIDDEN_ITEM_IDS }
    );
    expect(result.ownedComponentGold).toBe(2175);
    expect(result.goldNeeded).toBe(725); // 3500 - 2175 - 600
    expect(result.missingComponentIds).toContain(1018);

    // Holding 1x Long Sword (350g) when recipe needs 2x (Last Whisper 3035) only credits it once
    const lwResult = computeGoldToComplete(
      3035,
      [{ itemID: 1036, displayName: 'Long Sword', count: 1, slot: 0, price: 350 }],
      500
    );
    expect(lwResult.ownedComponentGold).toBe(350);
  });

  it('reads item armor/MR from hydrated DDragon stats and tracks Baron/Elder/Ace/Inhib windows', () => {
    const prevCatalog = getHydratedDdragonCatalog();
    hydrateDdragonCatalog({
      patch: '16.23.1',
      championsById: {},
      itemsById: {
        3068: { id: 3068, name: 'Sunfire Aegis', cost: 2700, stats: { FlatArmorMod: 50 } },
        2504: { id: 2504, name: 'Kaenic Rookern', cost: 2900, stats: { FlatSpellBlockMod: 80 } },
      },
    });
    try {
      const state = extractLiveMatchState(
        makeLiveGame({
          gameData: { gameMode: 'CLASSIC', gameTime: 1320, mapName: 'Map11', mapNumber: 11 },
          allPlayers: [
            makePlayer('Viego', 'ORDER', {
              summonerName: 'You',
              position: 'JUNGLE',
              summonerSpells: { summonerSpellOne: { displayName: 'Smite' } },
              items: [{ itemID: 6672, displayName: 'Kraken Slayer', count: 1, slot: 0, price: 3100 }],
            }),
            makePlayer('Leona', 'ORDER', {
              position: 'UTILITY',
              items: [{ itemID: 3075, displayName: 'Thornmail', count: 1, slot: 0, price: 2700 }],
            }),
            makePlayer('Lee Sin', 'CHAOS', {
              summonerName: 'EnemyJG',
              position: 'JUNGLE',
              isDead: true,
              respawnTimer: 26,
              summonerSpells: { summonerSpellOne: { displayName: 'Smite' } },
              items: [{ itemID: 3068, displayName: 'Sunfire Aegis', count: 1, slot: 0, price: 2700 }],
            }),
            makePlayer('Galio', 'CHAOS', {
              position: 'MIDDLE',
              items: [{ itemID: 2504, displayName: 'Kaenic Rookern', count: 1, slot: 0, price: 2900 }],
            }),
          ],
          events: {
            Events: [
              { EventID: 1, EventName: 'BaronKill', EventTime: 1260, KillerName: 'You' },
              {
                EventID: 2,
                EventName: 'InhibKilled',
                EventTime: 1290,
                InhibKilled: 'Barracks_T2_C1',
              },
              { EventID: 3, EventName: 'Ace', EventTime: 1305, Acer: 'You', AcingTeam: 'ORDER' },
            ],
          },
        })
      );

      expect(state.allyAntiHealCount).toBe(1);
      expect(state.deadEnemyJungler?.player.championName).toBe('Lee Sin');
      expect(state.enemies[0]?.bonusArmor).toBe(50);
      expect(state.enemies[1]?.bonusMr).toBe(80);
      expect(state.activeBaronBuff).toEqual({ team: 'ally', secondsRemaining: 120 });
      expect(state.activeInhibDown).toEqual({ side: 'enemy', lane: 'mid', secondsRemaining: 270 });
      expect(state.recentAce).toEqual({ team: 'ally', secondsAgo: 15 });
    } finally {
      if (prevCatalog) hydrateDdragonCatalog(prevCatalog);
    }
  });

  it('sorts MacroCues by urgency score, suppresses redundant generic objective cue, and caps guardrails at 2', () => {
    const ranked = rankMacroCues(
      [
        {
          id: 'cs',
          category: 'clear',
          priority: 'normal',
          score: 42,
          title: 'CS pace',
          detail: 'Farm well',
        },
        {
          id: 'obj-setup',
          category: 'objective',
          priority: 'urgent',
          score: 84,
          title: 'Elemental Dragon (LIVE)',
          detail: 'Plain setup',
        },
        {
          id: 'enemy-jg-dead-obj',
          category: 'objective',
          priority: 'urgent',
          score: 92,
          title: 'Enemy Lee Sin dead (26s) — secure Elemental Dragon',
          detail: 'Free obj',
        },
        {
          id: 'g1',
          category: 'vision',
          priority: 'high',
          score: 72,
          source: 'personal_guardrail',
          title: 'G1',
          detail: 'd1',
        },
        {
          id: 'g2',
          category: 'clear',
          priority: 'high',
          score: 69,
          source: 'personal_guardrail',
          title: 'G2',
          detail: 'd2',
        },
        {
          id: 'g3',
          category: 'gank',
          priority: 'high',
          score: 65,
          source: 'personal_guardrail',
          title: 'G3',
          detail: 'd3',
        },
      ],
      { gameTime: 900 }
    );

    expect(ranked[0]?.id).toBe('enemy-jg-dead-obj');
    expect(ranked.some((c) => c.id === 'obj-setup')).toBe(false);
    expect(ranked.filter((c) => c.source === 'personal_guardrail')).toHaveLength(2);
    expect(ranked[ranked.length - 1]?.id).toBe('cs');
  });
});
