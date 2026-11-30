import { describe, expect, it } from 'vitest';
import {
  buildWeeklyReviewDigest,
  computeFocusGoalScaffoldState,
  countDueLessonCards,
  evaluateReadiness,
  exportAnonymizedCoachPacket,
  formatActiveIfThenCue,
  generateDecisionPuzzles,
  suggestIfThenPlanFromMistake,
} from './coachingFeatures';
import { DEMO_POST_GAME_MATCHES } from './postGameFixtures';

describe('coachingFeatures', () => {
  it('generates grounded post-game decision puzzles and anonymized coach markdown packets', () => {
    const match = {
      ...DEMO_POST_GAME_MATCHES[0]!,
      events: [
        { type: 'CHAMPION_KILL' as const, timestampSec: 270, victimId: DEMO_POST_GAME_MATCHES[0]!.playerParticipantId },
        { type: 'ELITE_MONSTER_KILL' as const, timestampSec: 310, monsterType: 'DRAGON' },
      ],
    };
    const puzzles = generateDecisionPuzzles(match, 'jungle');
    expect(puzzles.length).toBeGreaterThanOrEqual(1);
    expect(puzzles[0]!.options).toHaveLength(3);
    expect(puzzles[0]!.title).toContain('4:30');

    const md = exportAnonymizedCoachPacket({
      match,
      role: 'jungle',
      focusGoalTitle: 'Reach 6.2 CS/min',
      topCues: ['Reset 45s prior to Dragon'],
    });
    expect(md).toContain('# Anonymized BetterJungler Review Packet');
    expect(md).toContain('Active Focus Goal');
    expect(md).not.toContain('puuid');
  });

  it('tracks Leitner due counts, fading focus scaffold streaks, if-then cues, readiness, and weekly digest', () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    expect(
      countDueLessonCards([
        {
          id: '1',
          role: 'jungle',
          champion: 'Viego',
          title: 'Reset early',
          content: '45s',
          source: 'manual',
          boxNum: 1,
          nextReviewAt: pastIso,
          createdAt: pastIso,
          updatedAt: pastIso,
        },
        {
          id: '2',
          role: 'jungle',
          champion: 'Viego',
          title: 'Future card',
          content: 'later',
          source: 'manual',
          boxNum: 3,
          nextReviewAt: futureIso,
          createdAt: pastIso,
          updatedAt: pastIso,
        },
      ])
    ).toBe(1);

    const scaffold = computeFocusGoalScaffoldState(
      [
        { matchId: 'm3', role: 'jungle', focusKey: 'cs', followed: true },
        { matchId: 'm2', role: 'jungle', focusKey: 'cs', followed: true },
        { matchId: 'm1', role: 'jungle', focusKey: 'cs', followed: true },
      ],
      '6.2 CS/min',
      3
    );
    expect(scaffold.hitStreak).toBe(3);
    expect(scaffold.faded).toBe(true);

    expect(evaluateReadiness('tilted', []).tone).toBe('danger');
    expect(evaluateReadiness('focused', []).tone).toBe('ok');

    const suggested = suggestIfThenPlanFromMistake('pre_obj_death', 'jungle');
    expect(suggested.triggerText).toContain('45s');
    const formattedCue = formatActiveIfThenCue(
      [
        {
          id: 'p1',
          role: 'jungle',
          triggerText: suggested.triggerText,
          actionText: suggested.actionText,
          active: true,
          createdAt: pastIso,
          updatedAt: pastIso,
        },
      ],
      'jungle'
    );
    expect(formattedCue).toContain('IF ');

    const digest = buildWeeklyReviewDigest(DEMO_POST_GAME_MATCHES, null, []);
    expect(digest.totalGames).toBe(DEMO_POST_GAME_MATCHES.length);
  });
});
