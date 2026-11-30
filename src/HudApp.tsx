import { useEffect, useMemo, useRef, useState } from 'react';
import { HudOverlayCanvas } from './components/hud/HudOverlayCanvas';
import { findChampionIdByName, findJungleChampionByName } from './data/jungleKnowledgePack';
import { findAdcChampionByName } from './data/adcKnowledgePack';
import { computeAdcPersonalLearningSnapshot } from './domain/adc/adcDetectors';
import { resolveAdcBenchmark } from './domain/adc/adcBenchmarks';
import { computeAdcAdaptiveBuild, computeAdcMacroGuidance } from './domain/adc/adcLiveEngine';
import { generateAdcGamePlan } from './domain/adc/adcGamePlanEngine';
import { DIVISION_BENCHMARKS, parseTargetTier } from './domain/climbLadderEngine';
import { detectLivePlayedRole } from './domain/sessionContext';
import { computeSkillOrderAdvice } from './domain/skillOrderEngine';
import {
  computeAdaptiveBuild,
  computeMacroGuidance,
  computeObjectiveWindows,
  computeSmiteProgression,
  resolveSelfPlayer,
} from './domain/liveCoachEngine';
import { computePersonalLearningSnapshot } from './domain/personalLearningEngine';
import { setActiveKnowledgePackPayload } from './domain/patchKnowledgeEngine';
import { generateWinConditionPlan } from './domain/winConditionEngine';
import { useInterpolatedGameTime } from './hooks/useInterpolatedGameTime';
import {
  DEFAULT_HUD_WIDGETS,
  getActivePatchPack,
  getAppState,
  getCachedMatches,
  getPersonalLearningSnapshot,
  loadClimbGoals,
  loadSettings,
  resetHudWidgets,
  saveHudWidgets,
  setHudLocked,
  setOverlayMode,
  subscribeClimbGoalsUpdated,
  subscribeGameState,
  subscribeHudPreferences,
  subscribePatchPackUpdated,
} from './services/tauriBridge';
import type {
  ActivePatchPackStatus,
  HudScalePercent,
  HudWidgetMap,
  MacroCue,
  SqlPersonalLearningSummary,
} from './types/coaching';
import type { AppRuntimeState, LaneRole, LiveGameData, MatchV5Detail } from './types/riot';

const IDLE_RUNTIME_STATE: AppRuntimeState = {
  phase: 'idle',
  gameflowPhase: 'Unknown',
  canInstallUpdate: false,
  lcuConnected: false,
  liveClientConnected: false,
  champSelect: null,
  liveGame: null,
  summonerProfile: null,
  patchVersion: '16.23.1',
};

function extractRoleMap(
  slots: NonNullable<AppRuntimeState['champSelect']>['myTeam']
): Partial<Record<LaneRole, number>> {
  const map: Partial<Record<LaneRole, number>> = {};
  for (const s of slots) {
    if (s.assignedPosition !== 'unknown' && s.championId > 0) {
      map[s.assignedPosition] = s.championId;
    }
  }
  return map;
}

function extractLiveRoles(
  liveGame: LiveGameData,
  allyTeam: 'ORDER' | 'CHAOS'
): {
  allyRoles: Partial<Record<LaneRole, number>>;
  enemyRoles: Partial<Record<LaneRole, number>>;
} {
  const allyRoles: Partial<Record<LaneRole, number>> = {};
  const enemyRoles: Partial<Record<LaneRole, number>> = {};
  const roleMap: Record<string, LaneRole> = {
    TOP: 'top',
    JUNGLE: 'jungle',
    MIDDLE: 'middle',
    MID: 'middle',
    BOTTOM: 'bottom',
    BOT: 'bottom',
    UTILITY: 'utility',
    SUPPORT: 'utility',
  };
  for (const p of liveGame.allPlayers) {
    const role = roleMap[p.position.trim().toUpperCase()];
    const id = role ? findChampionIdByName(p.championName) : undefined;
    if (!role || !id) continue;
    if (p.team === allyTeam) allyRoles[role] = id;
    else enemyRoles[role] = id;
  }
  return { allyRoles, enemyRoles };
}

export function HudApp() {
  const [runtimeState, setRuntimeState] = useState<AppRuntimeState>(IDLE_RUNTIME_STATE);
  const [opacity, setOpacity] = useState(80);
  const [scalePercent, setScalePercent] = useState<HudScalePercent>(100);
  const [hotkey, setHotkey] = useState('Alt+J');
  const [hudLocked, setHudLockedState] = useState(true);
  const [hudWidgets, setHudWidgets] = useState<HudWidgetMap>(DEFAULT_HUD_WIDGETS);
  const hudWidgetsRef = useRef<HudWidgetMap>(hudWidgets);
  hudWidgetsRef.current = hudWidgets;
  const [targetDivision, setTargetDivision] = useState('PLATINUM IV');
  const [showAdaptiveBuilds, setShowAdaptiveBuilds] = useState(true);
  const [focusGoalTitle, setFocusGoalTitle] = useState<string | null>(null);
  const [patchPackStatus, setPatchPackStatus] = useState<ActivePatchPackStatus | null>(null);
  const [cachedMatches, setCachedMatches] = useState<MatchV5Detail[]>([]);
  const [sqlPersonalLearning, setSqlPersonalLearning] = useState<SqlPersonalLearningSummary | null>(
    null
  );
  const [adcSqlPersonalLearning, setAdcSqlPersonalLearning] =
    useState<SqlPersonalLearningSummary | null>(null);

  useEffect(() => {
    let active = true;
    let lastPhase = '';
    let lastPuuid = '';
    const refreshFocusGoal = () => {
      void loadClimbGoals()
        .then((goals) => {
          if (!active) return;
          const focused = goals.find((g) => g.isFocusGoal);
          setFocusGoalTitle(focused ? focused.title : null);
        })
        .catch(() => {});
    };
    const refreshPersonalAndPack = (puuid?: string | null) => {
      void getActivePatchPack()
        .then((pack) => {
          if (active && pack) {
            setActiveKnowledgePackPayload(pack.payload);
            setPatchPackStatus(pack);
          }
        })
        .catch(() => {});
      void getCachedMatches(puuid ?? undefined)
        .then((matches) => {
          if (active) setCachedMatches(matches);
        })
        .catch(() => {});
      void getPersonalLearningSnapshot(puuid ?? null, 'JUNGLE')
        .then((snap) => {
          if (active) setSqlPersonalLearning(snap.jungleMatchCount > 0 ? snap : null);
        })
        .catch(() => {});
      void getPersonalLearningSnapshot(puuid ?? null, 'BOTTOM')
        .then((snap) => {
          if (active) setAdcSqlPersonalLearning(snap.jungleMatchCount > 0 ? snap : null);
        })
        .catch(() => {});
      refreshFocusGoal();
    };

    refreshFocusGoal();

    void loadSettings()
      .then((s) => {
        if (!active) return;
        setOpacity(s.hudOpacity);
        setScalePercent((s.hudScale ?? 100) as HudScalePercent);
        setHotkey(s.overlayHotkey);
        setTargetDivision(s.targetDivision);
        setShowAdaptiveBuilds(s.showAdaptiveBuilds !== false);
        if (s.hudWidgets) setHudWidgets(s.hudWidgets);
      })
      .catch((err) => {
        console.warn('HUD settings fallback:', err);
      });

    void getAppState()
      .then((state) => {
        if (!active || !state) return;
        setRuntimeState(state);
        lastPhase = state.phase;
        lastPuuid = state.summonerProfile?.puuid ?? '';
        refreshPersonalAndPack(state.summonerProfile?.puuid);
      })
      .catch((err) => {
        console.warn('HUD runtime state fetch failed:', err);
      });

    const unsubGame = subscribeGameState(
      (state) => {
        setRuntimeState(state);
        const nextPuuid = state.summonerProfile?.puuid ?? '';
        const enteredMatchPhase =
          (state.phase === 'in_game' || state.phase === 'loading') && state.phase !== lastPhase;
        const accountChanged = nextPuuid !== '' && nextPuuid !== lastPuuid;
        lastPhase = state.phase;
        if (nextPuuid) {
          lastPuuid = nextPuuid;
        }
        if (enteredMatchPhase || accountChanged) {
          refreshPersonalAndPack(nextPuuid || null);
        }
      },
      () => {}
    );
    const unsubPrefs = subscribeHudPreferences((prefs) => {
      setOpacity(prefs.hudOpacity);
      setScalePercent((prefs.hudScale ?? 100) as HudScalePercent);
      setHotkey(prefs.overlayHotkey);
      if (typeof prefs.hudLocked === 'boolean') {
        setHudLockedState(prefs.hudLocked);
      }
      if (prefs.hudWidgets) {
        hudWidgetsRef.current = prefs.hudWidgets;
        setHudWidgets(prefs.hudWidgets);
      }
    });
    const unsubPatchPack = subscribePatchPackUpdated((pack) => {
      if (active) {
        setActiveKnowledgePackPayload(pack.payload);
        setPatchPackStatus(pack);
      }
    });
    const unsubGoals = subscribeClimbGoalsUpdated(() => {
      refreshFocusGoal();
    });

    return () => {
      active = false;
      void unsubGame.then((fn) => fn());
      void unsubPrefs.then((fn) => fn());
      void unsubPatchPack.then((fn) => fn());
      void unsubGoals.then((fn) => fn());
    };
  }, []);

  const interpolatedTime = useInterpolatedGameTime(
    runtimeState.liveGame?.gameData.gameTime ?? 0,
    runtimeState.phase === 'in_game' && Boolean(runtimeState.liveGame)
  );

  const liveGameSynced = useMemo(
    () =>
      runtimeState.liveGame
        ? {
            ...runtimeState.liveGame,
            gameData: { ...runtimeState.liveGame.gameData, gameTime: interpolatedTime },
          }
        : null,
    [runtimeState.liveGame, interpolatedTime]
  );

  const objectives = useMemo(() => {
    if (!liveGameSynced) return [];
    return computeObjectiveWindows(
      liveGameSynced.gameData.gameTime,
      liveGameSynced.events.Events,
      liveGameSynced.allPlayers,
      patchPackStatus?.payload.objectiveTimings
    );
  }, [liveGameSynced, patchPackStatus]);

  const personalLearning = useMemo(
    () =>
      computePersonalLearningSnapshot(
        cachedMatches,
        cachedMatches,
        targetDivision,
        sqlPersonalLearning
      ),
    [cachedMatches, targetDivision, sqlPersonalLearning]
  );

  const adcRoleBenchmarks = patchPackStatus?.payload.roleBenchmarks?.bottom;
  const adcPersonalLearning = useMemo(() => {
    const snap = computeAdcPersonalLearningSnapshot(
      cachedMatches,
      targetDivision,
      adcSqlPersonalLearning,
      adcRoleBenchmarks
    );
    return snap.adcMatchCount > 0 ? snap : null;
  }, [cachedMatches, targetDivision, adcSqlPersonalLearning, adcRoleBenchmarks]);

  const winPlan = useMemo(() => {
    if (runtimeState.phase !== 'loading' && runtimeState.phase !== 'in_game') {
      return null;
    }
    const cs = runtimeState.champSelect;
    const selfLive = runtimeState.liveGame ? resolveSelfPlayer(runtimeState.liveGame) : null;
    const slot = cs?.myTeam.find((s) => s.isLocalPlayer);
    const playerChampionId =
      (selfLive ? findChampionIdByName(selfLive.championName) : undefined) ??
      (slot?.championId && slot.championId > 0 ? slot.championId : null);

    const liveRoles =
      runtimeState.liveGame && selfLive
        ? extractLiveRoles(runtimeState.liveGame, selfLive.team)
        : null;
    const csAllyRoles = cs ? extractRoleMap(cs.myTeam) : {};
    const csEnemyRoles = cs ? extractRoleMap(cs.theirTeam) : {};
    const allyRoles =
      Object.keys(csAllyRoles).length > 0 ? csAllyRoles : (liveRoles?.allyRoles ?? {});
    const enemyRoles =
      Object.keys(csEnemyRoles).length > 0 ? csEnemyRoles : (liveRoles?.enemyRoles ?? {});
    const hasPlayer = Boolean(selfLive || playerChampionId);

    if (
      !hasPlayer ||
      (Object.keys(allyRoles).length === 0 && Object.keys(enemyRoles).length === 0)
    ) {
      return null;
    }
    const mapSide = cs?.mapSide ?? (selfLive?.team === 'CHAOS' ? 'red' : 'blue');
    return generateWinConditionPlan({
      allyRoles,
      enemyRoles,
      playerChampionId: playerChampionId ?? 0,
      mapSide,
    });
  }, [runtimeState.champSelect, runtimeState.liveGame, runtimeState.phase]);

  const livePlayedRole = useMemo(() => {
    if (runtimeState.liveGame) {
      return detectLivePlayedRole(runtimeState.liveGame, runtimeState.champSelect);
    }
    const localCs = runtimeState.champSelect?.myTeam.find((s) => s.isLocalPlayer);
    if (localCs) {
      if (localCs.spell1Id === 11 || localCs.spell2Id === 11 || localCs.assignedPosition === 'jungle') {
        return 'jungle' as const;
      }
      if (localCs.assignedPosition === 'bottom') {
        return 'bottom' as const;
      }
      if (localCs.assignedPosition !== 'unknown') {
        return 'off_role' as const;
      }
    }
    return 'jungle' as const;
  }, [runtimeState.liveGame, runtimeState.champSelect]);

  const adcWinPlan = useMemo(() => {
    if (livePlayedRole !== 'bottom') return null;
    if (runtimeState.phase !== 'loading' && runtimeState.phase !== 'in_game') return null;
    const cs = runtimeState.champSelect;
    const selfLive = runtimeState.liveGame ? resolveSelfPlayer(runtimeState.liveGame) : null;
    const liveRoles =
      runtimeState.liveGame && selfLive
        ? extractLiveRoles(runtimeState.liveGame, selfLive.team)
        : null;
    const csAllyRoles = cs ? extractRoleMap(cs.myTeam) : {};
    const csEnemyRoles = cs ? extractRoleMap(cs.theirTeam) : {};
    const allyRoles = Object.keys(csAllyRoles).length > 0 ? csAllyRoles : (liveRoles?.allyRoles ?? {});
    const enemyRoles = Object.keys(csEnemyRoles).length > 0 ? csEnemyRoles : (liveRoles?.enemyRoles ?? {});
    const selfCs = cs?.myTeam.find((s) => s.isLocalPlayer);
    const adcId =
      (selfCs?.championId && selfCs.championId > 0 ? selfCs.championId : undefined) ??
      (selfLive ? findAdcChampionByName(selfLive.championName)?.championId : undefined) ??
      0;
    if (!adcId) return null;
    const mapSide = cs?.mapSide ?? (selfLive?.team === 'CHAOS' ? 'red' : 'blue');
    return generateAdcGamePlan({ allyRoles, enemyRoles, playerChampionId: adcId, mapSide });
  }, [livePlayedRole, runtimeState.champSelect, runtimeState.liveGame, runtimeState.phase]);

  const isJungleLive = livePlayedRole === 'jungle';
  const selfLivePlayer = useMemo(
    () => (runtimeState.liveGame ? resolveSelfPlayer(runtimeState.liveGame) : null),
    [runtimeState.liveGame]
  );

  const buildPlan = useMemo(() => {
    if (!runtimeState.liveGame) return null;
    const selfLive = resolveSelfPlayer(runtimeState.liveGame);
    if (livePlayedRole === 'jungle') {
      const profile = selfLive ? findJungleChampionByName(selfLive.championName) : undefined;
      return computeAdaptiveBuild(runtimeState.liveGame, profile);
    }
    if (livePlayedRole === 'bottom') {
      const profile = selfLive ? findAdcChampionByName(selfLive.championName) : undefined;
      return computeAdcAdaptiveBuild(runtimeState.liveGame, profile);
    }
    return null;
  }, [runtimeState.liveGame, livePlayedRole]);

  const macroCues = useMemo(() => {
    if (!liveGameSynced) return [];
    if (livePlayedRole === 'jungle') {
      return computeMacroGuidance(
        liveGameSynced,
        winPlan,
        objectives,
        personalLearning,
        buildPlan
      );
    }
    if (livePlayedRole === 'bottom') {
      const adcBenchmark = resolveAdcBenchmark(
        targetDivision,
        patchPackStatus?.payload.roleBenchmarks?.bottom
      ).benchmark;
      return computeAdcMacroGuidance(
        liveGameSynced,
        adcWinPlan,
        objectives,
        adcPersonalLearning ?? {
          adcMatchCount: 0,
          targetDivision,
          divisionBenchmark: adcBenchmark,
        },
        buildPlan
      );
    }
    return [];
  }, [
    liveGameSynced,
    winPlan,
    adcWinPlan,
    objectives,
    personalLearning,
    adcPersonalLearning,
    livePlayedRole,
    targetDivision,
    patchPackStatus,
    buildPlan,
  ]);

  const [stickyCueState, setStickyCueState] = useState<{
    cue: MacroCue | null;
    sinceMs: number;
  }>({ cue: null, sinceMs: 0 });

  useEffect(() => {
    const top = macroCues[0] ?? null;
    const timer = window.setTimeout(() => {
      setStickyCueState((prev) => {
        const now = Date.now();
        if (!top) return prev.cue === null ? prev : { cue: null, sinceMs: 0 };
        if (!prev.cue) return { cue: top, sinceMs: now };
        const refreshedPrev = macroCues.find((c) => c.id === prev.cue!.id) ?? null;
        if (!refreshedPrev) return { cue: top, sinceMs: now };
        if (top.id === prev.cue.id) {
          if (top.title === prev.cue.title && top.detail === prev.cue.detail) return prev;
          return { cue: top, sinceMs: prev.sinceMs };
        }
        const nextScore = top.score ?? 40;
        const prevScore = refreshedPrev.score ?? 40;
        if (nextScore >= 90 || nextScore >= prevScore + 15 || now - prev.sinceMs >= 4000) {
          return { cue: top, sinceMs: now };
        }
        return prev.cue.title === refreshedPrev.title && prev.cue.detail === refreshedPrev.detail
          ? prev
          : { cue: refreshedPrev, sinceMs: prev.sinceMs };
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [macroCues]);

  const topHudCue = macroCues.length === 0 ? null : (stickyCueState.cue ?? macroCues[0] ?? null);

  const targetTier = parseTargetTier(targetDivision);
  const targetCsPerMin =
    livePlayedRole === 'bottom'
      ? resolveAdcBenchmark(targetDivision, patchPackStatus?.payload.roleBenchmarks?.bottom).benchmark
          .csPerMin
      : DIVISION_BENCHMARKS[targetTier].csPerMin;

  const skillOrder = useMemo(() => {
    if (!runtimeState.liveGame || !selfLivePlayer || livePlayedRole === 'off_role') return null;
    return computeSkillOrderAdvice(
      selfLivePlayer.championName,
      runtimeState.liveGame.activePlayer.level,
      runtimeState.liveGame.activePlayer.abilities,
      findChampionIdByName(selfLivePlayer.championName),
      livePlayedRole === 'bottom' ? 'BOTTOM' : 'JUNGLE'
    );
  }, [runtimeState.liveGame, selfLivePlayer, livePlayedRole]);

  const smiteStatus = useMemo(() => {
    if (!runtimeState.liveGame || !isJungleLive) return null;
    return computeSmiteProgression(
      runtimeState.liveGame,
      patchPackStatus?.payload.smiteThresholds
    );
  }, [runtimeState.liveGame, isJungleLive, patchPackStatus]);

  return (
    <div className="h-screen w-screen bg-transparent p-0">
      <HudOverlayCanvas
        phase={runtimeState.phase}
        gameTime={interpolatedTime}
        objectives={objectives}
        buildPlan={buildPlan}
        topCue={topHudCue}
        openingRoute={isJungleLive ? (winPlan?.routes[0] ?? null) : null}
        patchVersion={runtimeState.patchVersion}
        hotkey={hotkey}
        scalePercent={scalePercent}
        opacity={opacity}
        clickThrough={hudLocked}
        hudLocked={hudLocked}
        hudWidgets={hudWidgets}
        activeRole={livePlayedRole}
        isOffRole={livePlayedRole === 'off_role'}
        creepScore={selfLivePlayer?.scores.creepScore}
        currentGold={runtimeState.liveGame?.activePlayer.currentGold}
        targetCsPerMin={targetCsPerMin}
        targetDivisionLabel={targetTier}
        skillOrder={skillOrder}
        winPlan={winPlan}
        adcWinPlan={adcWinPlan}
        smiteStatus={smiteStatus}
        focusGoalTitle={focusGoalTitle}
        showAdaptiveBuilds={showAdaptiveBuilds}
        onSaveWidgets={(next) => {
          hudWidgetsRef.current = next;
          setHudWidgets(next);
          void saveHudWidgets(next).catch((err) => {
            console.warn('Failed to persist HUD widgets:', err);
          });
        }}
        onResetWidgets={() => {
          hudWidgetsRef.current = DEFAULT_HUD_WIDGETS;
          setHudWidgets(DEFAULT_HUD_WIDGETS);
          void resetHudWidgets().catch((err) => {
            console.warn('Failed to reset HUD widgets:', err);
          });
        }}
        onLockHud={() => {
          void (async () => {
            try {
              await saveHudWidgets(hudWidgetsRef.current);
            } catch (err) {
              console.warn('Failed to flush HUD widgets before locking:', err);
            }
            setHudLockedState(true);
            try {
              await setHudLocked(true);
            } catch (err) {
              console.warn('Failed to lock HUD:', err);
            }
          })();
        }}
        onExpand={() => void setOverlayMode('expanded')}
      />
    </div>
  );
}
