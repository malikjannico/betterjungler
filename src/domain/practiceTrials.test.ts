import { describe, expect, it } from 'vitest';
import { DEMO_IN_GAME_MID } from './simulationFixtures';
import { evaluatePracticeTrial } from './practiceTrials';

describe('practiceTrials', () => {
  it('evaluates S-tier Jungle clear speed inside PRACTICETOOL', () => {
    const practiceData = {
      ...DEMO_IN_GAME_MID,
      gameData: {
        ...DEMO_IN_GAME_MID.gameData,
        gameMode: 'PRACTICETOOL',
        gameTime: 192,
      },
      allPlayers: DEMO_IN_GAME_MID.allPlayers.map((p) =>
        p.summonerName === DEMO_IN_GAME_MID.activePlayer.summonerName
          ? { ...p, scores: { ...p.scores, creepScore: 24 } }
          : p
      ),
    };
    const result = evaluatePracticeTrial(practiceData, 'jungle');
    expect(result.isPracticeTool).toBe(true);
    expect(result.tier).toBe('S');
    expect(result.checkpoints[0]?.passed).toBe(true);
  });

  it('keeps standard queue matches out of active Practice Tool mode', () => {
    const result = evaluatePracticeTrial(DEMO_IN_GAME_MID, 'bottom');
    expect(result.isPracticeTool).toBe(false);
    expect(result.tier).toBe('In Progress');
    expect(result.targetCsPerMin).toBe(8.5);
  });
});
