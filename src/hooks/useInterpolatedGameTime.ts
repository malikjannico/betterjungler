import { useEffect, useState } from 'react';

const STALL_PAUSE_MS = 6000;

/**
 * Smoothly advances the in-game match clock at 1-second cadence between backend polls,
 * snapping to authoritative Live Client timestamps and pausing automatically on stalls.
 */
export function useInterpolatedGameTime(
  serverGameTimeSeconds: number,
  isLiveActive: boolean
): number {
  const [anchor, setAnchor] = useState<{ serverTime: number; capturedAt: number }>(() => ({
    serverTime: serverGameTimeSeconds,
    capturedAt: Date.now(),
  }));
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const now = Date.now();
    setAnchor({ serverTime: serverGameTimeSeconds, capturedAt: now });
    setNowMs(now);
  }, [serverGameTimeSeconds, isLiveActive]);

  useEffect(() => {
    if (!isLiveActive) return;
    let timer: number | null = null;

    const syncTick = () => setNowMs(Date.now());
    const startTimer = () => {
      if (timer !== null) return;
      timer = window.setInterval(syncTick, 1000);
    };
    const stopTimer = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        stopTimer();
      } else {
        syncTick();
        startTimer();
      }
    };

    if (typeof document === 'undefined' || !document.hidden) {
      startTimer();
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      stopTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [isLiveActive]);

  if (!isLiveActive) {
    return serverGameTimeSeconds;
  }

  const elapsedMs = Math.max(0, Math.min(STALL_PAUSE_MS, nowMs - anchor.capturedAt));
  return anchor.serverTime + Math.floor(elapsedMs / 1000);
}
