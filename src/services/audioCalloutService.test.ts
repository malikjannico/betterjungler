import { describe, expect, it, vi } from 'vitest';
import type { ObjectiveWindow } from '../types/coaching';
import { evaluateObjectiveAudioCallouts } from './audioCalloutService';

function makeWindow(
  id: string,
  name: string,
  secondsRemaining: number,
  status: ObjectiveWindow['status'] = 'prep_vision'
): ObjectiveWindow {
  return {
    id,
    name,
    secondsRemaining,
    nextSpawnFormatted: '5:00',
    priority: 'high',
    status,
    actionText: 'Setup',
  };
}

describe('audioCalloutService', () => {
  it('stays completely silent when disabled', () => {
    const tracker = new Set<string>();
    const fired = evaluateObjectiveAudioCallouts(
      [makeWindow('drg-1', 'Dragon', 30)],
      { enabled: false, mode: 'chime' },
      tracker
    );
    expect(fired).toEqual([]);
    expect(tracker.size).toBe(0);
  });

  it('deduplicates callouts per (objectiveId, bucket) and supports speech mode safely', () => {
    const speakMock = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      value: { speak: speakMock },
      configurable: true,
    });
    if (typeof globalThis.SpeechSynthesisUtterance === 'undefined') {
      (globalThis as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = class {
        text: string;
        rate = 1;
        volume = 1;
        constructor(t: string) {
          this.text = t;
        }
      };
    }

    const tracker = new Set<string>();
    const first = evaluateObjectiveAudioCallouts(
      [makeWindow('drg-1', 'Dragon', 60)],
      { enabled: true, mode: 'speech' },
      tracker
    );
    const repeat = evaluateObjectiveAudioCallouts(
      [makeWindow('drg-1', 'Dragon', 59)],
      { enabled: true, mode: 'speech' },
      tracker
    );
    const nextBucket = evaluateObjectiveAudioCallouts(
      [makeWindow('drg-1', 'Dragon', 30)],
      { enabled: true, mode: 'speech' },
      tracker
    );

    expect(first).toHaveLength(1);
    expect(first[0]?.spokenText).toBe('Dragon in 60 seconds');
    expect(repeat).toEqual([]);
    expect(nextBucket[0]?.spokenText).toBe('Dragon in 30 seconds');
    expect(speakMock).toHaveBeenCalledTimes(2);
  });
});
