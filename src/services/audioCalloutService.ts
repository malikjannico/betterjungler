import type { AudioCalloutsMode, ObjectiveWindow } from '../types/coaching';

export type CalloutAlertBucket = '60s' | '30s' | 'live';

export interface TriggeredCallout {
  dedupeKey: string;
  objectiveId: string;
  bucket: CalloutAlertBucket;
  spokenText: string;
}

export interface CalloutEvaluationOptions {
  enabled: boolean;
  playAudio?: boolean;
  suppressInitialLive?: boolean;
  mode: AudioCalloutsMode;
  onCaption?: (callout: TriggeredCallout) => void;
}

function resolveAlertBucket(win: ObjectiveWindow): CalloutAlertBucket | null {
  if (win.status === 'live' && win.secondsRemaining <= 0 && win.secondsRemaining >= -6) {
    return 'live';
  }
  if (win.secondsRemaining >= 27 && win.secondsRemaining <= 32) {
    return '30s';
  }
  if (win.secondsRemaining >= 57 && win.secondsRemaining <= 62) {
    return '60s';
  }
  return null;
}

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  sharedAudioCtx = new AudioCtx();
  return sharedAudioCtx;
}

function playSubtleChime(bucket: CalloutAlertBucket): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const tones = bucket === 'live' ? [587.33, 880] : bucket === '30s' ? [523.25, 783.99] : [440, 554.37];
    tones.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.055, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
  } catch {
    // Ignore audio context blocks in strict headless or autoplay-locked environments
  }
}

function speakCue(text: string): void {
  if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') return;
  try {
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = 1.05;
    utter.volume = 0.7;
    window.speechSynthesis.speak(utter);
  } catch {
    // Safe fallback if SpeechSynthesisUtterance is unavailable
  }
}

/**
 * Evaluates live objective timers for non-intrusive opt-in Web Audio / Speech callouts.
 * Deduplicates alerts per `(objectiveId, spawnCycle, bucket)` so each countdown fires once
 * per spawn cycle and automatically re-arms after an objective respawns.
 */
export function evaluateObjectiveAudioCallouts(
  objectives: ReadonlyArray<ObjectiveWindow>,
  options: CalloutEvaluationOptions,
  announcedTracker: Set<string> = new Set()
): TriggeredCallout[] {
  if (!options.enabled || objectives.length === 0) {
    return [];
  }

  const triggered: TriggeredCallout[] = [];
  for (const obj of objectives) {
    const bucket = resolveAlertBucket(obj);
    if (!bucket) continue;
    const spawnCycle = obj.nextSpawnFormatted?.trim() || 'cycle';
    const dedupeKey = `${obj.id}:${spawnCycle}:${bucket}`;
    if (announcedTracker.has(dedupeKey)) continue;
    announcedTracker.add(dedupeKey);
    if (options.suppressInitialLive && bucket === 'live') {
      continue;
    }

    const spokenText =
      bucket === 'live'
        ? `${obj.name} is spawning now`
        : `${obj.name} in ${bucket === '30s' ? '30' : '60'} seconds`;

    if (options.playAudio !== false) {
      if (options.mode === 'speech') {
        speakCue(spokenText);
      } else {
        playSubtleChime(bucket);
      }
    }
    const callout: TriggeredCallout = { dedupeKey, objectiveId: obj.id, bucket, spokenText };
    options.onCaption?.(callout);
    triggered.push(callout);
  }
  return triggered;
}
