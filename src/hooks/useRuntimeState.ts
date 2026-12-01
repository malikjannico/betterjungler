import { useEffect, useRef, useState } from 'react';
import {
  getActivePatchPack,
  getAppState,
  subscribeGameState,
  subscribeHudPreferences,
  subscribePatchPackUpdated,
} from '../services/tauriBridge';
import type { ActivePatchPackStatus, OverlayMode } from '../types/coaching';
import type { AppRuntimeState, GamePhase, SummonerProfileSummary } from '../types/riot';

export type HudPreferencesPayload = Parameters<Parameters<typeof subscribeHudPreferences>[0]>[0];

interface UseRuntimeStateArgs {
  isTauri: boolean;
  onSummonerProfile: (profile: SummonerProfileSummary) => void;
  onEndOfGame: (endedAtMs: number) => void;
  onPhaseChange: (phase: GamePhase) => void;
  onOverlayMode: (mode: OverlayMode) => void;
  onHudPreferences: (prefs: HudPreferencesPayload) => void;
  onPatchPackStatus: (status: ActivePatchPackStatus) => void;
}

/**
 * Subscribes to backend game-state, patch-pack, and HUD preference events,
 * debouncing phase transitions cleanly on the desktop companion shell.
 */
export function useRuntimeState({
  isTauri,
  onSummonerProfile,
  onEndOfGame,
  onPhaseChange,
  onOverlayMode,
  onHudPreferences,
  onPatchPackStatus,
}: UseRuntimeStateArgs) {
  const [liveState, setLiveState] = useState<AppRuntimeState | null>(null);
  const lastSeqRef = useRef<number>(0);
  const lastPhaseRef = useRef<GamePhase | null>(null);
  const hadActiveMatchRef = useRef(false);
  const inEndOfGameCycleRef = useRef(false);

  const callbacksRef = useRef({
    onSummonerProfile,
    onEndOfGame,
    onPhaseChange,
    onOverlayMode,
    onHudPreferences,
    onPatchPackStatus,
  });
  useEffect(() => {
    callbacksRef.current = {
      onSummonerProfile,
      onEndOfGame,
      onPhaseChange,
      onOverlayMode,
      onHudPreferences,
      onPatchPackStatus,
    };
  }, [
    onSummonerProfile,
    onEndOfGame,
    onPhaseChange,
    onOverlayMode,
    onHudPreferences,
    onPatchPackStatus,
  ]);

  useEffect(() => {
    let active = true;

    void getAppState().then((state) => {
      if (!active || !state) return;
      if (typeof state.seq === 'number') {
        if (state.seq < lastSeqRef.current) return;
        lastSeqRef.current = state.seq;
      }
      lastPhaseRef.current = state.phase;
      setLiveState(state);
      if (state.summonerProfile) {
        callbacksRef.current.onSummonerProfile(state.summonerProfile);
      }
    });

    void getActivePatchPack()
      .then((pack) => {
        if (active && pack) {
          callbacksRef.current.onPatchPackStatus(pack);
        }
      })
      .catch(() => {});

    const unsubPackPromise = subscribePatchPackUpdated((pack) => {
      if (active) {
        callbacksRef.current.onPatchPackStatus(pack);
      }
    });

    const unsubPromise = subscribeGameState(
      (state) => {
        if (!active) return;
        if (typeof state.seq === 'number') {
          if (state.seq < lastSeqRef.current) return;
          lastSeqRef.current = state.seq;
        }
        setLiveState(state);
        if (state.summonerProfile) {
          callbacksRef.current.onSummonerProfile(state.summonerProfile);
        }
        if (state.phase === 'loading' || state.phase === 'in_game') {
          hadActiveMatchRef.current = true;
          inEndOfGameCycleRef.current = false;
        } else if (state.phase === 'idle' && state.gameflowPhase !== 'EndOfGame') {
          hadActiveMatchRef.current = false;
          inEndOfGameCycleRef.current = false;
        }
        const isEndState =
          state.phase === 'post_game' ||
          (hadActiveMatchRef.current && state.gameflowPhase === 'EndOfGame');
        if (isEndState && !inEndOfGameCycleRef.current) {
          inEndOfGameCycleRef.current = true;
          hadActiveMatchRef.current = false;
          callbacksRef.current.onEndOfGame(Date.now());
        }
        if (state.phase !== lastPhaseRef.current) {
          lastPhaseRef.current = state.phase;
          callbacksRef.current.onPhaseChange(state.phase);
        }
      },
      (mode) => {
        if (active) {
          callbacksRef.current.onOverlayMode(mode);
        }
      }
    );

    const unsubHudPrefsPromise = subscribeHudPreferences((prefs) => {
      if (active) {
        callbacksRef.current.onHudPreferences(prefs);
      }
    });

    return () => {
      active = false;
      void unsubPromise.then((fn) => fn());
      void unsubPackPromise.then((fn) => fn());
      void unsubHudPrefsPromise.then((fn) => fn());
    };
  }, [isTauri]);

  return { liveState, setLiveState };
}
