import { describe, expect, it } from 'vitest';
import { ADC_CHAMPIONS, findAdcChampionById } from '../../data/adcKnowledgePack';
import { findConflictingPairs, hasExclusiveConflict } from '../itemExclusivity';
import { ADC_TIMINGS, buildAdcWardSpots, generateAdcGamePlan } from './adcGamePlanEngine';
import {
  ADC_FORBIDDEN_ITEM_IDS,
  ADC_ITEM_IDS,
  buildAdcLiveContext,
  computeAdcAdaptiveBuild,
  computeAdcMacroCues,
  computeAdcMacroGuidance,
  resolveAdcCsTarget,
  type AdcLiveContext,
} from './adcLiveEngine';
import type { ItemRecommendation, ObjectiveWindow } from '../../types/coaching';
import type { LiveEvent, LiveGameData, LiveItem, LivePlayer } from '../../types/riot';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function item(itemID: number, slot: number, price = 3000): LiveItem {
  return { itemID, displayName: `Item ${itemID}`, count: 1, slot, price };
}

function player(
  championName: string,
  team: 'ORDER' | 'CHAOS',
  opts: { kills?: number; items?: LiveItem[]; cs?: number; summonerName?: string } = {}
): LivePlayer {
  return {
    summonerName: opts.summonerName ?? `${championName}-${team}`,
    championName,
    team,
    position: '',
    level: 9,
    isDead: false,
    respawnTimer: 0,
    items: opts.items ?? [],
    scores: { kills: opts.kills ?? 0, deaths: 0, assists: 0, creepScore: opts.cs ?? 0, wardScore: 5 },
  };
}

function liveGame(opts: {
  selfChampion?: string;
  selfItems?: LiveItem[];
  selfCs?: number;
  enemies: LivePlayer[];
  gold?: number;
  gameTime?: number;
  level?: number;
  events?: LiveEvent[];
}): LiveGameData {
  const self = player(opts.selfChampion ?? 'Jinx', 'ORDER', {
    items: opts.selfItems ?? [],
    cs: opts.selfCs ?? 0,
    summonerName: 'Me',
  });
  return {
    activePlayer: {
      summonerName: 'Me',
      level: opts.level ?? 8,
      currentGold: opts.gold ?? 500,
      championStats: {
        attackDamage: 100,
        abilityPower: 0,
        armor: 40,
        magicResist: 30,
        currentHealth: 900,
        maxHealth: 900,
        moveSpeed: 340,
      },
    },
    allPlayers: [self, ...opts.enemies],
    events: { Events: opts.events ?? [] },
    gameData: { gameMode: 'CLASSIC', gameTime: opts.gameTime ?? 600, mapName: 'Map11', mapNumber: 11 },
  };
}

/** Owns Jinx's first core item so reactive pivots move to the front of the queue. */
const JINX_FIRST_ITEM = [item(3032, 0, 3000)];

function allRecommendedIds(build: { nextItem: ItemRecommendation | null; upcomingQueue: ItemRecommendation[] }) {
  return [build.nextItem, ...build.upcomingQueue].filter(Boolean).map((r) => r!.item.id);
}

// ---------------------------------------------------------------------------
// Game plan
// ---------------------------------------------------------------------------

describe('adcGamePlanEngine', () => {
  it('builds 4 calibrated bot-lane ward spots in [0..1000] map space for Blue & Red side', () => {
    const blue = buildAdcWardSpots('blue');
    const red = buildAdcWardSpots('red');
    expect(blue.map((w) => w.id)).toEqual([
      'adc-river-brush',
      'adc-tri-brush',
      'adc-dragon-pixel',
      'adc-mid-swap-pink',
    ]);
    for (const w of [...blue, ...red]) {
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.x).toBeLessThanOrEqual(1000);
      expect(w.y).toBeGreaterThanOrEqual(0);
      expect(w.y).toBeLessThanOrEqual(1000);
    }
    expect(blue[0]!.timing).toContain('2:15');
    expect(red[0]!.x).not.toBe(blue[0]!.x);
    expect(blue.filter((w) => w.kind === 'control')).toHaveLength(2);
    expect(red.filter((w) => w.kind === 'control')).toHaveLength(2);
  });

  it('plans a Lv2 all-in and flags a 2:15–2:55 gank window vs an early 3-camp jungler', () => {
    const plan = generateAdcGamePlan({
      playerChampionId: 119, // Draven
      allyRoles: { top: 86, jungle: 234, middle: 103, bottom: 119, utility: 89 },
      enemyRoles: { top: 86, jungle: 64, middle: 134, bottom: 222, utility: 89 }, // Lee Sin, Jinx + Leona
      mapSide: 'blue',
    });

    expect(plan.championName).toBe('Draven');
    expect(plan.wavePlan.minionSpawnSec).toBe(30);
    expect(plan.wavePlan.level2Rule).toMatch(/3 melee minions/);
    expect(plan.wavePlan.decision).toBe('push_lv2_all_in');
    expect(plan.botMatchupSummary.enemyBotLane?.confidence).toBe('likely');
    expect(plan.supportSynergyPlaybook.supportArchetype).toBe('engage');
    expect(plan.supportSynergyPlaybook.synergy?.isExplicitCombo).toBe(true);

    expect(plan.enemyJunglerThreat.enemyJunglerName).toBe('Lee Sin');
    expect(plan.enemyJunglerThreat.threatLevel).toBe('high');
    expect(plan.enemyJunglerThreat.dangerWindow).toEqual({
      startSec: 135,
      endSec: ADC_TIMINGS.scuttleSpawnSec,
      label: '2:15–2:55 early gank alert',
    });

    expect(plan.plateWindow.deadlineSec).toBe(840);
    expect(plan.dragonPriority.firstSpawnSec).toBe(300);
    expect(plan.midSwap.trigger).toMatch(/Bot Tier-1/);

    expect(plan.macroPhases.map((p) => [p.order, p.timeWindow])).toEqual([
      [1, '0:30–4:30'],
      [2, '4:30–14:00'],
      [3, '14:00–20:00'],
      [4, '20:00+'],
    ]);
    expect(plan.macroPhases[3]!.endSec).toBeNull();
    expect(plan.wardSpots).toHaveLength(4);
    expect(plan.primaryWinCondition).toMatch(/Level 2/);
    expect(plan.enemyWinConditionToDeny.length).toBeGreaterThan(0);
  });

  it('concedes Lv2 into a stronger duo and reads a top-side full-clear jungler as 2:45+', () => {
    const plan = generateAdcGamePlan({
      playerChampionId: 222, // Jinx
      allyRoles: { top: 86, bottom: 222, utility: 16 }, // Garen, Jinx + Soraka
      enemyRoles: { top: 122, jungle: 234, bottom: 81, utility: 117 }, // Darius, Viego, Ezreal + Lulu
      mapSide: 'red',
    });
    expect(plan.wavePlan.decision).toBe('concede_push_trim');
    expect(plan.enemyJunglerThreat.likelyFirstSide).toBe('top');
    expect(plan.enemyJunglerThreat.threatLevel).toBe('low');
    expect(plan.enemyJunglerThreat.dangerWindow.label).toBe('2:45+ pathing Bot');
    expect(plan.primaryWinCondition).toMatch(/Scale Jinx/);
    expect(plan.wardSpots[0]!.x).toBe(buildAdcWardSpots('red')[0]!.x);
  });
});

// ---------------------------------------------------------------------------
// Reactive itemization
// ---------------------------------------------------------------------------

describe('computeAdcAdaptiveBuild', () => {
  const jinx = findAdcChampionById(222)!;

  it('pivots into Mortal Reminder vs heavy healing', () => {
    const data = liveGame({
      selfItems: JINX_FIRST_ITEM,
      enemies: [player('Aatrox', 'CHAOS'), player('Soraka', 'CHAOS'), player('Sylas', 'CHAOS')],
    });
    const build = computeAdcAdaptiveBuild(data, jinx);
    expect(build.threats.healingThreat).toBe(true);
    expect(build.nextItem?.item.id).toBe(ADC_ITEM_IDS.mortalReminder);
    expect(build.reactivePivots.map((r) => r.item.id)).toContain(3033);
    // Last Whisper exclusivity: no LDR alongside Mortal Reminder.
    expect(allRecommendedIds(build)).not.toContain(ADC_ITEM_IDS.lordDominiks);
  });

  it("pivots into Lord Dominik's Regards vs 2+ tanks and Mercurial Scimitar (+QSS) vs heavy CC", () => {
    const data = liveGame({
      selfItems: JINX_FIRST_ITEM,
      gold: 1500,
      enemies: [player('Ornn', 'CHAOS'), player('Nautilus', 'CHAOS'), player('Leona', 'CHAOS')],
    });
    const build = computeAdcAdaptiveBuild(data, jinx);
    expect(build.threats.tankThreat).toBe(true);
    expect(build.threats.ccThreat).toBe(true);
    const pivots = build.reactivePivots.map((r) => r.item.id);
    expect(pivots).toEqual(expect.arrayContaining([3036, 3139]));
    const merc = build.reactivePivots.find((r) => r.item.id === ADC_ITEM_IDS.mercurialScimitar)!;
    expect(merc.reason).toMatch(/Quicksilver Sash/);
    expect(merc.affordableComponents.map((c) => c.id)).toContain(ADC_ITEM_IDS.quicksilverSash);
  });

  it('protects Core 2 against generic burst and slots Shieldbow right after Core 2 (or first at 2+ items)', () => {
    const oneItemData = liveGame({
      selfItems: JINX_FIRST_ITEM,
      enemies: [player('Zed', 'CHAOS', { kills: 6 }), player('Pyke', 'CHAOS', { kills: 4 })],
    });
    const oneItemBuild = computeAdcAdaptiveBuild(oneItemData, jinx);
    expect(oneItemBuild.threats.burstThreat).toBe(true);
    expect(oneItemBuild.threats.assassinCount).toBe(2);
    // Core Item 2 (Infinity Edge 3031) stays ahead of generic burst defensives
    expect(oneItemBuild.nextItem?.item.id).toBe(3031);
    expect(allRecommendedIds(oneItemBuild)).toContain(ADC_ITEM_IDS.immortalShieldbow);

    const twoItemData = liveGame({
      selfItems: [item(3032, 0, 3000), item(3031, 1, 3500)],
      enemies: [player('Zed', 'CHAOS', { kills: 6 }), player('Pyke', 'CHAOS', { kills: 4 })],
    });
    const twoItemBuild = computeAdcAdaptiveBuild(twoItemData, jinx);
    expect(twoItemBuild.nextItem?.item.id).toBe(ADC_ITEM_IDS.immortalShieldbow);
  });

  it('keeps the first core item first and recommends standard ADC boots', () => {
    const data = liveGame({ enemies: [player('Garen', 'CHAOS')] });
    const build = computeAdcAdaptiveBuild(data, jinx);
    expect(build.nextItem?.item.id).toBe(3032);
    expect(build.upcomingQueue[0]?.item.id).toBe(ADC_ITEM_IDS.berserkersGreaves);
  });

  it('never injects Chempunk Chainsword or jungle/tank items', () => {
    const data = liveGame({
      selfItems: JINX_FIRST_ITEM,
      enemies: [
        player('Aatrox', 'CHAOS', { kills: 5 }),
        player('Soraka', 'CHAOS'),
        player('Ornn', 'CHAOS'),
        player('Nautilus', 'CHAOS'),
        player('Zed', 'CHAOS', { kills: 5 }),
      ],
    });
    const build = computeAdcAdaptiveBuild(data, jinx);
    const ids = [
      ...allRecommendedIds(build),
      ...build.reactivePivots.map((r) => r.item.id),
      build.trinketAdvice.item.id,
    ];
    for (const id of ids) expect(ADC_FORBIDDEN_ITEM_IDS.has(id)).toBe(false);
    expect(ids).not.toContain(6609);
  });

  it('advises Stealth Ward early and Farsight Alteration on reset after Lv9 / 15:00', () => {
    const early = computeAdcAdaptiveBuild(liveGame({ enemies: [], level: 5, gameTime: 400 }), jinx);
    expect(early.trinketAdvice.item.id).toBe(ADC_ITEM_IDS.stealthWard);

    const late = computeAdcAdaptiveBuild(liveGame({ enemies: [], level: 9, gameTime: 700 }), jinx);
    expect(late.trinketAdvice.item.id).toBe(ADC_ITEM_IDS.farsightAlteration);
    expect(late.trinketAdvice.reason).toMatch(/face-check/);
  });

  it('recognizes bought boots in Season 2026 Bot Quest 7th slot (slot 7) and Tier-3 upgrades', () => {
    const slot7Boots = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: [
          ...JINX_FIRST_ITEM,
          { itemID: 3006, displayName: "Berserker's Greaves", count: 1, slot: 7, price: 1100 },
        ],
        enemies: [player('Garen', 'CHAOS')],
      }),
      jinx
    );
    expect(allRecommendedIds(slot7Boots)).not.toContain(ADC_ITEM_IDS.berserkersGreaves);

    const steelcapsOwned = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: [
          ...JINX_FIRST_ITEM,
          { itemID: 3047, displayName: 'Plated Steelcaps', count: 1, slot: 7, price: 1200 },
        ],
        enemies: [player('Zed', 'CHAOS')],
      }),
      jinx
    );
    expect(allRecommendedIds(steelcapsOwned)).not.toContain(ADC_ITEM_IDS.berserkersGreaves);

    const tier3Owned = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: [
          ...JINX_FIRST_ITEM,
          { itemID: 3172, displayName: 'Gunmetal Greaves', count: 1, slot: 7, price: 1850 },
        ],
        enemies: [player('Garen', 'CHAOS')],
      }),
      jinx
    );
    expect(allRecommendedIds(tier3Owned)).not.toContain(ADC_ITEM_IDS.berserkersGreaves);

    // Patch 16.23.1 SR boots (Gluttonous Greaves 3008 & Immortal Path 3168)
    for (const [id, name] of [
      [3008, 'Gluttonous Greaves'],
      [3168, 'Immortal Path'],
    ] as const) {
      const srBootOwned = computeAdcAdaptiveBuild(
        liveGame({
          selfItems: [...JINX_FIRST_ITEM, { itemID: id, displayName: name, count: 1, slot: 1, price: 1100 }],
          enemies: [player('Garen', 'CHAOS')],
        }),
        jinx
      );
      expect(allRecommendedIds(srBootOwned)).not.toContain(ADC_ITEM_IDS.berserkersGreaves);
    }

    // Riot Live Client API omits Bot Quest Slot 8 from items[]: both latched inferredOwnedBoot
    // and single-frame sustained MS (Kai'Sa 24:26 w/ Guinsoo + Kraken + Terminus @ 395 MS) must recognize boots.
    const kaisa = findAdcChampionById(145)!;
    const basePostQuest = liveGame({
      selfChampion: "Kai'Sa",
      gameTime: 1466,
      selfItems: [
        { itemID: 3124, displayName: "Guinsoo's Rageblade", count: 1, slot: 0, price: 3000 },
        { itemID: 6672, displayName: 'Kraken Slayer', count: 1, slot: 1, price: 3000 },
        { itemID: 3302, displayName: 'Terminus', count: 1, slot: 2, price: 3000 },
      ],
      enemies: [player('Garen', 'CHAOS')],
    });
    const withLatchedSlot8 = {
      ...basePostQuest,
      inferredOwnedBoot: {
        itemID: 3006,
        displayName: "Berserker's Greaves",
        slot: 8,
        source: 'latched' as const,
      },
    };
    expect(allRecommendedIds(computeAdcAdaptiveBuild(withLatchedSlot8, kaisa))).not.toContain(
      ADC_ITEM_IDS.berserkersGreaves
    );

    const withMsSlot8 = {
      ...basePostQuest,
      activePlayer: {
        ...basePostQuest.activePlayer,
        championStats: { ...basePostQuest.activePlayer.championStats, moveSpeed: 395 },
      },
    };
    expect(allRecommendedIds(computeAdcAdaptiveBuild(withMsSlot8, kaisa))).not.toContain(
      ADC_ITEM_IDS.berserkersGreaves
    );

    // 8:00 Kai'Sa at 335 MS (no boots) still recommends Berserker's Greaves
    const earlyNoBoots = computeAdcAdaptiveBuild(
      {
        ...liveGame({
          selfChampion: "Kai'Sa",
          gameTime: 480,
          selfItems: [item(6672, 0, 3000)],
          enemies: [player('Garen', 'CHAOS')],
        }),
        activePlayer: {
          ...basePostQuest.activePlayer,
          championStats: { ...basePostQuest.activePlayer.championStats, moveSpeed: 335 },
        },
      },
      kaisa
    );
    expect(allRecommendedIds(earlyNoBoots)).toContain(ADC_ITEM_IDS.berserkersGreaves);
  });
});

// ---------------------------------------------------------------------------
// Macro guidance
// ---------------------------------------------------------------------------

describe('computeAdcMacroGuidance', () => {
  const dragonSoon: ObjectiveWindow = {
    id: 'dragon',
    name: 'Elemental Dragon',
    status: 'upcoming',
    secondsRemaining: 90,
    nextSpawnFormatted: '11:00',
    priority: 'high',
    actionText: '',
  };

  it('cues a B.F. Sword recall spike at >= 1300g ahead of the next objective', () => {
    const cues = computeAdcMacroGuidance(liveGame({ enemies: [], gold: 1350, gameTime: 570 }), null, [dragonSoon]);
    const recall = cues.find((c) => c.id === 'adc-recall-spike');
    expect(recall).toBeDefined();
    expect(recall!.title).toMatch(/1350g ahead of Elemental Dragon/);
  });

  it('skips the recall cue below 1300g or when the objective is < 35s away', () => {
    const low = computeAdcMacroGuidance(liveGame({ enemies: [], gold: 1200 }), null, [dragonSoon]);
    expect(low.some((c) => c.id === 'adc-recall-spike')).toBe(false);

    const imminent = computeAdcMacroGuidance(liveGame({ enemies: [], gold: 2000 }), null, [
      { ...dragonSoon, status: 'prep_vision', secondsRemaining: 20 },
    ]);
    expect(imminent.some((c) => c.id === 'adc-recall-spike')).toBe(false);
    expect(imminent.some((c) => c.id === 'adc-obj-setup')).toBe(true);
  });

  it('compares CS/min to the personal ADC baseline, falling back to the division prior', () => {
    const data = liveGame({ enemies: [], selfCs: 50, gameTime: 600 }); // 5.0 CS/min
    const personal = computeAdcMacroGuidance(data, null, [], { adcMatchCount: 12, csPerMinBaseline: 7.2 });
    const cue = personal.find((c) => c.id === 'adc-cs-pace')!;
    expect(cue.priority).toBe('high');
    expect(cue.title).toMatch(/personal baseline/);

    expect(resolveAdcCsTarget({ adcMatchCount: 2, csPerMinBaseline: 9, targetDivision: 'gold' })).toEqual({
      target: 6.5,
      source: 'division',
    });
  });

  it('emits the 14:00 plate deadline and the Bot → Mid swap once Bot Tier-1 falls', () => {
    const plan = generateAdcGamePlan({
      playerChampionId: 222,
      allyRoles: { bottom: 222, utility: 117 },
      enemyRoles: { bottom: 51, utility: 99 },
      mapSide: 'blue',
    });
    const plates = computeAdcMacroGuidance(liveGame({ enemies: [], gameTime: 760 }), plan, []);
    const deadline = plates.find((c) => c.id === 'adc-plate-deadline')!;
    expect(deadline.priority).toBe('urgent');
    expect(deadline.title).toMatch(/14:00/);

    const swapped = computeAdcMacroGuidance(
      liveGame({
        enemies: [],
        gameTime: 700,
        events: [
          { EventID: 1, EventName: 'TurretKilled', EventTime: 690, TurretKilled: 'Turret_T2_R_03_A' } as LiveEvent,
        ],
      }),
      plan,
      []
    );
    const swap = swapped.find((c) => c.id === 'adc-mid-swap')!;
    expect(swap.priority).toBe('high');
    expect(swap.detail).toBe(plan.midSwap.instruction);
  });

  it('only builds the live context from public Live Client fields', () => {
    const ctx = buildAdcLiveContext(liveGame({ enemies: [], gold: 999.7, selfCs: 80 }));
    expect(Object.keys(ctx).sort()).toEqual(
      ['botTier1Destroyed', 'creepScore', 'currentGold', 'gameTime', 'level', 'team', 'wardScore'].sort()
    );
    expect(ctx.currentGold).toBe(999);
    expect(computeAdcMacroCues(ctx, null, []).length).toBeGreaterThan(0);
  });

  it('statically forbids hidden game state on AdcLiveContext (Riot compliance)', () => {
    const base: AdcLiveContext = {
      gameTime: 600,
      currentGold: 0,
      level: 8,
      creepScore: 60,
      wardScore: 4,
      team: 'ORDER',
      botTier1Destroyed: false,
    };
    // @ts-expect-error enemy cooldowns are hidden information
    const a: AdcLiveContext = { ...base, enemyCooldowns: { flash: 120 } };
    // @ts-expect-error enemy summoner spell timers are hidden information
    const b: AdcLiveContext = { ...base, enemySpellTimers: [300] };
    // @ts-expect-error enemy positions in fog are hidden information
    const c: AdcLiveContext = { ...base, enemyPositions: [{ x: 1, y: 2 }] };
    // @ts-expect-error fog-of-war units are hidden information
    const d: AdcLiveContext = { ...base, fogOfWarUnits: [] };
    // @ts-expect-error enemy ward positions are hidden information
    const e: AdcLiveContext = { ...base, enemyWardPositions: [] };
    expect([a, b, c, d, e]).toHaveLength(5);
  });

  it('triggers QSS for Suppression (not pure knock-ups), catches single hyper-fed carry, subtracts owned components, and ranks live macro cues', () => {
    const jinx = findAdcChampionById(222)!;

    // Knock-up-only team (Malphite + Alistar + Yasuo) must NOT false-trigger QSS/Mercurial
    const knockupOnlyBuild = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: JINX_FIRST_ITEM,
        enemies: [
          player('Malphite', 'CHAOS'),
          player('Alistar', 'CHAOS'),
          player('Yasuo', 'CHAOS'),
        ],
      }),
      jinx
    );
    expect(knockupOnlyBuild.threats.ccThreat).toBe(false);
    expect(allRecommendedIds(knockupOnlyBuild)).not.toContain(ADC_ITEM_IDS.mercurialScimitar);

    // Malzahar Suppression triggers QSS + single 10/0 AP syndra triggers burstThreat -> Shieldbow
    const suppressionAndFedCarry = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: [
          ...JINX_FIRST_ITEM,
          { itemID: 1038, displayName: 'B.F. Sword', count: 1, slot: 1, price: 1300 },
        ],
        gold: 900,
        enemies: [
          player('Malzahar', 'CHAOS', { kills: 2 }),
          player('Syndra', 'CHAOS', {
            kills: 10,
            items: [
              item(6655, 0, 2850),
              item(4645, 1, 3200),
              item(3089, 2, 3600),
            ],
          }),
        ],
      }),
      jinx
    );
    expect(suppressionAndFedCarry.threats.suppressionThreat).toBe(true);
    expect(suppressionAndFedCarry.threats.ccThreat).toBe(true);
    expect(suppressionAndFedCarry.threats.burstThreat).toBe(true);
    expect(suppressionAndFedCarry.reactivePivots.map((p) => p.item.id)).toEqual(
      expect.arrayContaining([ADC_ITEM_IDS.mercurialScimitar, ADC_ITEM_IDS.immortalShieldbow])
    );

    // Owned B.F. Sword (1300g) subtracts from Infinity Edge (3500g)
    const ieBuild = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: [
          ...JINX_FIRST_ITEM,
          { itemID: 1038, displayName: 'B.F. Sword', count: 1, slot: 1, price: 1300 },
        ],
        gold: 900,
        enemies: [player('Garen', 'CHAOS')],
      }),
      jinx
    );
    const ieRec = [ieBuild.nextItem, ...ieBuild.upcomingQueue].find((r) => r?.item.id === 3031)!;
    expect(ieRec.ownedComponentGold).toBe(1300);
    expect(ieRec.goldNeeded).toBe(1300); // 3500 - 1300 owned - 900 current gold

    // Live-activity macro ranking: dead enemy jungler during live Dragon ranks #1 over plate/CS filler
    const liveDragon: ObjectiveWindow = {
      id: 'dragon',
      name: 'Elemental Dragon',
      status: 'live',
      secondsRemaining: 0,
      nextSpawnFormatted: '10:00',
      priority: 'critical',
      actionText: 'Dragon up',
    };
    const deadJgGame = liveGame({
      gameTime: 620,
      selfCs: 50,
      enemies: [
        {
          ...player('Lee Sin', 'CHAOS'),
          position: 'JUNGLE',
          isDead: true,
          respawnTimer: 25,
          summonerSpells: { summonerSpellOne: { displayName: 'Smite' } },
        },
        player('Jinx', 'CHAOS'),
      ],
    });
    const cues = computeAdcMacroGuidance(deadJgGame, null, [liveDragon]);
    expect(cues[0]?.id).toBe('adc-enemy-jg-dead');

    // Mordekaiser realm-banish must NOT trigger Suppression / QSS
    const mordeBuild = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: JINX_FIRST_ITEM,
        enemies: [player('Mordekaiser', 'CHAOS', { kills: 3 })],
      }),
      jinx
    );
    expect(mordeBuild.threats.suppressionThreat).toBe(false);
    expect(mordeBuild.threats.ccThreat).toBe(false);
    expect(allRecommendedIds(mordeBuild)).not.toContain(ADC_ITEM_IDS.mercurialScimitar);

    // Dead ADC with 0 currentHealth must NOT trigger adc-low-hp-reset
    const deadAdcGame = {
      ...deadJgGame,
      activePlayer: {
        ...deadJgGame.activePlayer,
        championStats: { ...deadJgGame.activePlayer.championStats, currentHealth: 0 },
      },
      allPlayers: deadJgGame.allPlayers.map((p) =>
        p.summonerName === 'Me' ? { ...p, isDead: true, respawnTimer: 18 } : p
      ),
    };
    const deadAdcCues = computeAdcMacroGuidance(deadAdcGame, null, [liveDragon]);
    expect(deadAdcCues.some((c) => c.id === 'adc-low-hp-reset')).toBe(false);
  });

  it('never recommends mutually exclusive item combinations across all ADC champions and owned items', () => {
    const multiThreatEnemies = [
      player('Aatrox', 'CHAOS', { kills: 4 }),
      player('Soraka', 'CHAOS'),
      player('Ornn', 'CHAOS', {
        items: [item(3075, 0, 2700), item(3110, 1, 2500)],
      }),
      player('Malzahar', 'CHAOS', { kills: 6, items: [item(6655, 0, 2850), item(4645, 1, 3200)] }),
      player('Zed', 'CHAOS', { kills: 6 }),
    ];

    // Universal invariant across all ADC profiles
    for (const champ of ADC_CHAMPIONS) {
      const build = computeAdcAdaptiveBuild(
        liveGame({
          selfChampion: champ.name,
          enemies: multiThreatEnemies,
          gameTime: 1200,
        }),
        champ
      );
      const ids = allRecommendedIds(build);
      expect(findConflictingPairs(ids)).toEqual([]);
      const pivotIds = build.reactivePivots.map((p) => p.item.id);
      expect(findConflictingPairs(pivotIds)).toEqual([]);
    }

    // Kai'Sa owning Terminus (3302) vs healing + tanks never gets LDR (3036) or Mortal Reminder (3033)
    const kaisa = findAdcChampionById(145)!;
    const kaisaWithTerminus = computeAdcAdaptiveBuild(
      liveGame({
        selfChampion: "Kai'Sa",
        selfItems: [item(6672, 0, 3000), item(3124, 1, 3000), item(3302, 2, 3000)],
        enemies: multiThreatEnemies,
        gameTime: 1500,
      }),
      kaisa
    );
    const kaisaOwnedIds = [6672, 3124, 3302];
    const kaisaRecs = allRecommendedIds(kaisaWithTerminus);
    expect(kaisaRecs).not.toContain(3036);
    expect(kaisaRecs).not.toContain(3033);
    expect(kaisaRecs).not.toContain(6694);
    expect(kaisaRecs.some((id) => hasExclusiveConflict(id, kaisaOwnedIds, { allowComponentUpgrade: true }))).toBe(
      false
    );

    // Kai'Sa owning Kraken (6672) vs healing never recommends both Mortal Reminder (3033) & Terminus (3302)
    const kaisaVsHeal = computeAdcAdaptiveBuild(
      liveGame({
        selfChampion: "Kai'Sa",
        selfItems: [item(6672, 0, 3000)],
        enemies: [player('Aatrox', 'CHAOS'), player('Soraka', 'CHAOS'), player('Sylas', 'CHAOS')],
      }),
      kaisa
    );
    expect(findConflictingPairs(allRecommendedIds(kaisaVsHeal))).toEqual([]);

    // Ezreal owning transformed Muramana (3042) must NOT get re-recommended Manamune (3004)
    const ezreal = findAdcChampionById(81)!;
    const ezBuild = computeAdcAdaptiveBuild(
      liveGame({
        selfChampion: 'Ezreal',
        selfItems: [item(3042, 0, 2900), item(3078, 1, 3333)],
        enemies: [player('Garen', 'CHAOS')],
      }),
      ezreal
    );
    expect(allRecommendedIds(ezBuild)).not.toContain(3004);

    // ADC owning Hexdrinker (3155) or Maw (3156) vs assassins must NOT get Immortal Shieldbow (6673)
    const jinx = findAdcChampionById(222)!;
    for (const ownedLifelineId of [3155, 3156]) {
      const jinxLifeline = computeAdcAdaptiveBuild(
        liveGame({
          selfItems: [...JINX_FIRST_ITEM, item(ownedLifelineId, 1, 1300)],
          enemies: [player('Zed', 'CHAOS', { kills: 6 }), player('Pyke', 'CHAOS', { kills: 5 })],
        }),
        jinx
      );
      expect(allRecommendedIds(jinxLifeline)).not.toContain(ADC_ITEM_IDS.immortalShieldbow);
    }

    // Jhin vs Malzahar suppression: Mercurial Scimitar (3139) reactive pivot excludes standalone QSS (3140)
    const jhin = findAdcChampionById(202)!;
    const jhinVsCc = computeAdcAdaptiveBuild(
      liveGame({
        selfChampion: 'Jhin',
        selfItems: [item(6676, 0, 3000), item(3094, 1, 2650), item(3031, 2, 3500)],
        enemies: [player('Malzahar', 'CHAOS', { kills: 3 })],
      }),
      jhin
    );
    const jhinRecs = allRecommendedIds(jhinVsCc);
    expect(jhinRecs).toContain(ADC_ITEM_IDS.mercurialScimitar);
    expect(jhinRecs).not.toContain(ADC_ITEM_IDS.quicksilverSash);
    expect(findConflictingPairs(jhinRecs)).toEqual([]);

    // Plain Tier-1 Boots (1001) still recommends upgrading into Tier-2 Berserker's Greaves (3006)
    const jinxWithTier1Boots = computeAdcAdaptiveBuild(
      liveGame({
        selfItems: [...JINX_FIRST_ITEM, { itemID: 1001, displayName: 'Boots', count: 1, slot: 1, price: 300 }],
        enemies: [player('Garen', 'CHAOS')],
      }),
      jinx
    );
    expect(allRecommendedIds(jinxWithTier1Boots)).toContain(ADC_ITEM_IDS.berserkersGreaves);
  });
});
