import type { PracticeTrialStatus } from '../types/coaching';
import type { LiveGameData } from '../types/riot';
import { resolveSelfPlayer } from './liveCoachEngine';
import type { LivePlayedRole } from './sessionContext';

/**
 * Evaluates Riot Live Client Data inside Practice Tool (`PRACTICETOOL`) or prepares
 * solo clear-speed / CS@10 drill benchmarks when outside Practice Tool.
 */
export function evaluatePracticeTrial(
  liveData: LiveGameData | null,
  role: LivePlayedRole
): PracticeTrialStatus {
  const mode = liveData?.gameData.gameMode.toUpperCase() ?? '';
  const isPracticeTool = mode === 'PRACTICETOOL';
  const elapsedSec = Math.max(0, Math.round(liveData?.gameData.gameTime ?? 0));
  const self = liveData ? resolveSelfPlayer(liveData) : null;
  const currentCs = self?.scores.creepScore ?? 0;
  const elapsedMin = Math.max(1 / 6, elapsedSec / 60);
  const csPerMin = liveData && elapsedSec >= 30 ? Math.round((currentCs / elapsedMin) * 10) / 10 : 0;

  if (role === 'bottom') {
    const targetCsPerMin = 8.5;
    let tier: PracticeTrialStatus['tier'] = 'In Progress';
    if (isPracticeTool && elapsedSec >= 300) {
      tier = csPerMin >= 8.8 ? 'S' : csPerMin >= 7.6 ? 'A' : 'B';
    }
    return {
      isPracticeTool,
      drillTitle: 'ADC 10-Min Wave & Last-Hit Benchmark',
      elapsedSec,
      currentCs,
      csPerMin,
      targetCsPerMin,
      tier,
      summary: isPracticeTool
        ? `Practice Tool active (${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, '0')}) — ${currentCs} CS (${csPerMin.toFixed(1)}/min). Target: >= 44 CS @ 5:00 & 85 CS @ 10:00.`
        : 'Open League Practice Tool to run a 5m / 10m no-missed-cannon last-hit drill with automatic S/A/B grading.',
      checkpoints: [
        {
          label: '5:00 Wave Control (44 CS)',
          targetSec: 300,
          passed: isPracticeTool && elapsedSec >= 295 && currentCs >= 44,
        },
        {
          label: '10:00 Lane Benchmark (85 CS)',
          targetSec: 600,
          passed: isPracticeTool && elapsedSec >= 595 && currentCs >= 85,
        },
      ],
    };
  }

  const targetCsPerMin = 6.5;
  let tier: PracticeTrialStatus['tier'] = 'In Progress';
  if (isPracticeTool && currentCs >= 24) {
    tier = elapsedSec <= 200 ? 'S' : elapsedSec <= 212 ? 'A' : 'B';
  }
  return {
    isPracticeTool,
    drillTitle: 'Full 6-Camp Scuttle Clear Trial',
    elapsedSec,
    currentCs,
    csPerMin,
    targetCsPerMin,
    tier,
    summary: isPracticeTool
      ? `Practice Tool active (${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, '0')}) — ${currentCs} jungle CS. Target: 24 CS by 3:20 (S) / 3:32 (A) before Scuttle.`
      : 'Open League Practice Tool to benchmark your first full clear before Scuttle spawn (3:30) and 70 CS @ 10:00.',
    checkpoints: [
      {
        label: 'First Clear Ready (<3:20, 24 CS)',
        targetSec: 200,
        passed: isPracticeTool && currentCs >= 24 && elapsedSec <= 210,
      },
      {
        label: '10:00 Tempo Benchmark (70 CS)',
        targetSec: 600,
        passed: isPracticeTool && elapsedSec >= 595 && currentCs >= 70,
      },
    ],
  };
}
