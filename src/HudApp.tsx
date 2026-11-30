import { useEffect, useMemo, useRef, useState } from 'react';
import { HudOverlayCanvas } from './components/hud/HudOverlayCanvas';
import { computeAdcPersonalLearningSnapshot } from './domain/adc/adcDetectors';
import { applyAppearancePreferencesToDocument } from './domain/hudModel';
import {
  computeSlowPlanSignature,
  deriveLiveCoachingPipeline,
  deriveSlowLivePlans,
  type SlowLivePlans,
} from './domain/livePipeline';
import { resolveSelfPlayer } from './domain/liveCoachEngine';
import { computePersonalLearningSnapshot } from './domain/personalLearningEngine';
import { setActiveKnowledgePackPayload } from './domain/patchKnowledgeEngine';
import { detectLivePlayedRole } from './domain/sessionContext';
import { useInterpolatedGameTime } from './hooks/useInterpolatedGameTime';
import { evaluateObjectiveAudioCallouts } from './services/audioCalloutService';
import {
  DEFAULT_HUD_WIDGETS,
  getActivePatchPack,
  getAppState,
  getCachedMatches,
  getPersonalLearningSnapshot,
  loadClimbGoals,
  listFocusCheckins,
  loadSettings,
  resetHudWidgets,
  saveHudWidgets,
  setHudLocked,
  setOverlayMode,
  subscribeClimbGoalsUpdated,
  subscribeGameState,
  subscribeHudBookmarkSaved,
  subscribeHudPreferences,
  subscribePatchPackUpdated,
} from './services/tauriBridge';
import type {
  ActivePatchPackStatus,
  AudioCalloutsMode,
  HudLayoutPreset,
  HudSafeZone,
  HudScalePercent,
  HudWidgetMap,
  LiveBookmarkEvent,
  MacroCue,
  SqlPersonalLearningSummary,
} from './types/coaching';
import type { AppRuntimeState, LaneRole, MatchV5Detail } from './types/riot';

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

export function HudApp() {
  const [runtimeState, setRuntimeState] = useState<AppRuntimeState>(IDLE_RUNTIME_STATE);
  const [opacity, setOpacity] = useState(80);
  const [scalePercent, setScalePercent] = useState<HudScalePercent>(100);
  const [hotkey, setHotkey] = useState('Alt+J');
  const [hudLocked, setHudLockedState] = useState(true);
  const [hudWidgets, setHudWidgets] = useState<HudWidgetMap>(DEFAULT_HUD_WIDGETS);
  const [hudLayoutPreset, setHudLayoutPreset] = useState<HudLayoutPreset>('minimap_cluster');
  const hudWidgetsRef = useRef<HudWidgetMap>(hudWidgets);
  hudWidgetsRef.current = hudWidgets;
  const [targetDivision, setTargetDivision] = useState('PLATINUM IV');
  const [showAdaptiveBuilds, setShowAdaptiveBuilds] = useState(true);
  const [hudCaptionsEnabled, setHudCaptionsEnabled] = useState(true);
  const [audioCalloutsEnabled, setAudioCalloutsEnabled] = useState(false);
  const [audioCalloutsMode, setAudioCalloutsMode] = useState<AudioCalloutsMode>('chime');
  const [hudFocusFadeStreak, setHudFocusFadeStreak] = useState(3);
  const [focusGoalHitsStreak, setFocusGoalHitsStreak] = useState(0);
  const [customSafeZones, setCustomSafeZones] = useState<HudSafeZone[]>([]);
  const [liveCaption, setLiveCaption] = useState<string | null>(null);
  const announcedAudioRef = useRef<Set<string>>(new Set());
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
      void listFocusCheckins(undefined, 15)
        .then((checkins) => {
          if (!active) return;
          let streak = 0;
          for (const item of checkins) {
            if (item.followed) streak += 1;
            else break;
          }
          setFocusGoalHitsStreak(streak);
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
        setHudCaptionsEnabled(s.hudCaptionsEnabled !== false);
        setAudioCalloutsEnabled(Boolean(s.audioCalloutsEnabled));
        setAudioCalloutsMode(s.audioCalloutsMode ?? 'chime');
        setHudFocusFadeStreak(s.hudFocusFadeStreak ?? 3);
        setCustomSafeZones(s.customSafeZones ?? []);
        if (s.hudLayoutPreset) setHudLayoutPreset(s.hudLayoutPreset);
        applyAppearancePreferencesToDocument({
          theme: s.theme,
          colorblindMode: s.colorblindMode,
          textScalePct: s.textScalePct,
        });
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
      if (prefs.hudLayoutPreset) {
        setHudLayoutPreset(prefs.hudLayoutPreset);
      }
      if (typeof prefs.showAdaptiveBuilds === 'boolean') {
        setShowAdaptiveBuilds(prefs.showAdaptiveBuilds);
      }
      if (typeof prefs.targetDivision === 'string' && prefs.targetDivision) {
        setTargetDivision(prefs.targetDivision);
      }
      if (typeof prefs.hudCaptionsEnabled === 'boolean') {
        setHudCaptionsEnabled(prefs.hudCaptionsEnabled);
      }
      if (typeof prefs.hudFocusFadeStreak === 'number') {
        setHudFocusFadeStreak(prefs.hudFocusFadeStreak);
      }
      if (Array.isArray(prefs.customSafeZones)) {
        setCustomSafeZones(prefs.customSafeZones);
      }
      applyAppearancePreferencesToDocument({
        theme: prefs.theme,
        colorblindMode: prefs.colorblindMode,
        textScalePct: prefs.textScalePct,
      });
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
    const unsubBookmark = subscribeHudBookmarkSaved((ev) => {
      if (!active) return;
      setBookmarkToast(ev);
    });

    return () => {
      active = false;
      void unsubGame.then((fn) => fn());
      void unsubPrefs.then((fn) => fn());
      void unsubPatchPack.then((fn) => fn());
      void unsubGoals.then((fn) => fn());
      void unsubBookmark.then((fn) => fn());
    };
  }, []);

  const [bookmarkToast, setBookmarkToast] = useState<LiveBookmarkEvent | null>(null);
  useEffect(() => {
    if (!bookmarkToast) return;
    const t = window.setTimeout(() => setBookmarkToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [bookmarkToast]);

  useEffect(() => {
    if (!liveCaption) return;
    const t = window.setTimeout(() => setLiveCaption(null), 5000);
    return () => window.clearTimeout(t);
  }, [liveCaption]);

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

  const selfLivePlayer = useMemo(
    () => (runtimeState.liveGame ? resolveSelfPlayer(runtimeState.liveGame) : null),
    [runtimeState.liveGame]
  );

  const csAllyRoles = useMemo(
    () => (runtimeState.champSelect ? extractRoleMap(runtimeState.champSelect.myTeam) : undefined),
    [runtimeState.champSelect]
  );
  const csEnemyRoles = useMemo(
    () => (runtimeState.champSelect ? extractRoleMap(runtimeState.champSelect.theirTeam) : undefined),
    [runtimeState.champSelect]
  );
  const mapSide =
    runtimeState.champSelect?.mapSide ?? (selfLivePlayer?.team === 'CHAOS' ? 'red' : 'blue');

  const slowPlanSig = computeSlowPlanSignature({
    phase: runtimeState.phase,
    playedRole: livePlayedRole,
    mapSide,
    liveGame: runtimeState.liveGame,
    allyRoles: csAllyRoles,
    enemyRoles: csEnemyRoles,
  });

  const slowPlanCacheRef = useRef<SlowLivePlans | null>(null);
  const slowPlans = useMemo(() => {
    if (slowPlanCacheRef.current?.signature === slowPlanSig) {
      return slowPlanCacheRef.current;
    }
    const next = deriveSlowLivePlans({
      phase: runtimeState.phase,
      playedRole: livePlayedRole,
      mapSide,
      liveGame: runtimeState.liveGame,
      allyRoles: csAllyRoles,
      enemyRoles: csEnemyRoles,
    });
    slowPlanCacheRef.current = next;
    return next;
  }, [slowPlanSig, runtimeState.phase, livePlayedRole, mapSide, runtimeState.liveGame, csAllyRoles, csEnemyRoles]);

  const pipeline = useMemo(() => {
    return deriveLiveCoachingPipeline({
      phase: runtimeState.phase,
      liveGame: liveGameSynced,
      playedRole: livePlayedRole,
      mapSide,
      allyRoles: csAllyRoles,
      enemyRoles: csEnemyRoles,
      existingWinPlan: slowPlans.winPlan,
      existingAdcPlan: slowPlans.adcWinPlan,
      personalLearning,
      adcPersonalLearning,
      objectiveTimings: patchPackStatus?.payload.objectiveTimings,
      smiteThresholds: patchPackStatus?.payload.smiteThresholds,
      roleBenchmarks: patchPackStatus?.payload.roleBenchmarks?.bottom,
      targetDivision,
      hotkey,
      focusGoalTitle,
      focusGoalHitsStreak,
      hudFocusFadeStreak,
      showAdaptiveBuilds,
    });
  }, [
    runtimeState.phase,
    liveGameSynced,
    livePlayedRole,
    mapSide,
    csAllyRoles,
    csEnemyRoles,
    slowPlans,
    personalLearning,
    adcPersonalLearning,
    patchPackStatus,
    targetDivision,
    hotkey,
    focusGoalTitle,
    focusGoalHitsStreak,
    hudFocusFadeStreak,
    showAdaptiveBuilds,
  ]);

  const macroCues = pipeline.macroCues;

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
        if (nextScore >= 90 || nextScore >= prevScore + 15 || now - prev.sinceMs >= 8000) {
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
  const {
    objectives,
    buildPlan,
    winPlan,
    adcWinPlan,
    skillOrder,
    smiteStatus,
    creepScore,
    currentGold,
    targetCsPerMin,
    targetDivisionLabel,
    isJungleRole: isJungleLive,
  } = pipeline;

  useEffect(() => {
    if (runtimeState.phase !== 'in_game') {
      announcedAudioRef.current.clear();
      return;
    }
    evaluateObjectiveAudioCallouts(
      objectives,
      {
        enabled: audioCalloutsEnabled || hudCaptionsEnabled,
        mode: audioCalloutsEnabled ? audioCalloutsMode : 'chime',
        onCaption: (callout) => {
          if (hudCaptionsEnabled) {
            setLiveCaption(callout.spokenText);
          }
        },
      },
      announcedAudioRef.current
    );
  }, [runtimeState.phase, objectives, audioCalloutsEnabled, audioCalloutsMode, hudCaptionsEnabled]);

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
        creepScore={creepScore}
        currentGold={currentGold}
        targetCsPerMin={targetCsPerMin}
        targetDivisionLabel={targetDivisionLabel}
        skillOrder={skillOrder}
        winPlan={winPlan}
        adcWinPlan={adcWinPlan}
        smiteStatus={smiteStatus}
        focusGoalTitle={focusGoalTitle}
        focusGoalHitsStreak={focusGoalHitsStreak}
        hudFocusFadeStreak={hudFocusFadeStreak}
        hudCaptionsEnabled={hudCaptionsEnabled}
        liveCaption={liveCaption}
        customSafeZones={customSafeZones}
        showAdaptiveBuilds={showAdaptiveBuilds}
        bookmarkToast={bookmarkToast}
        precomputedModel={
          topHudCue === (macroCues[0] ?? null) ? pipeline.hudModel : null
        }
        hudLayoutPreset={hudLayoutPreset}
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
