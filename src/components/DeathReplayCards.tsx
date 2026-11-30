import { Film, Play, RotateCcw, Skull } from 'lucide-react';
import { useState } from 'react';
import { formatClock } from '../domain/liveCoachEngine';
import { seekRiotReplay } from '../services/tauriBridge';
import type { MatchV5Detail, MatchV5TimelinePosition } from '../types/riot';
import { M3Button, M3Card, M3Chip, cx } from './m3';

export interface DeathReplayCardsProps {
  match: MatchV5Detail;
  isTauri: boolean;
  onSelectSecond: (second: number) => void;
}

interface DeathMoment {
  index: number;
  timestampSec: number;
  zoneLabel: string;
  preObjectiveLabel: string | null;
}

function classifyMapZone(pos: MatchV5TimelinePosition | undefined, mapSide: 'blue' | 'red'): string {
  if (!pos) return 'Summoner’s Rift';
  const sum = pos.x + pos.y;
  const diff = pos.x - pos.y;
  if (Math.abs(sum - 14870) <= 1800) {
    return pos.y > 7600 ? 'Top River / Baron Pit' : 'Bot River / Dragon Pit';
  }
  if (Math.abs(diff) <= 1800) return 'Mid Lane';
  if (diff < -1800) return 'Top Side';
  if (diff > 1800) return 'Bot Side';
  return mapSide === 'blue' ? 'Jungle Quadrant' : 'River Skirmish';
}

/**
 * Surfaces each player death from the Match-V5 timeline as an actionable review card
 * with 1-click local VOD scrubbing and live Riot `.rofl` Replay API seek.
 */
export function DeathReplayCards({ match, isTauri, onSelectSecond }: DeathReplayCardsProps) {
  const [replayNote, setReplayNote] = useState<string | null>(null);
  const [seekingTs, setSeekingTs] = useState<number | null>(null);

  const myTeamId = match.mapSide === 'red' ? 200 : 100;
  const enemyObjectives = match.events.filter(
    (e) =>
      e.type === 'ELITE_MONSTER_KILL' &&
      typeof e.killerTeamId === 'number' &&
      e.killerTeamId !== myTeamId
  );

  const deaths: DeathMoment[] = match.events
    .filter((e) => e.type === 'CHAMPION_KILL' && e.victimId === match.playerParticipantId)
    .sort((a, b) => a.timestampSec - b.timestampSec)
    .map((ev, idx) => {
      const lostObj = enemyObjectives.find(
        (obj) => obj.timestampSec >= ev.timestampSec && obj.timestampSec - ev.timestampSec <= 60
      );
      return {
        index: idx + 1,
        timestampSec: Math.round(ev.timestampSec),
        zoneLabel: classifyMapZone(ev.position, match.mapSide),
        preObjectiveLabel: lostObj
          ? `Pre-${(lostObj.monsterType ?? 'Objective').replace('_', ' ')}`
          : null,
      };
    });

  if (deaths.length === 0) {
    return null;
  }

  async function handleSeekRofl(timestampSec: number) {
    const targetSec = Math.max(0, timestampSec - 5);
    setSeekingTs(timestampSec);
    setReplayNote(null);
    onSelectSecond(targetSec);
    try {
      const res = await seekRiotReplay(match.matchId, targetSec, true);
      setReplayNote(res.message);
    } catch (err) {
      setReplayNote(err instanceof Error ? err.message : 'Unable to reach Riot Replay API.');
    } finally {
      setSeekingTs(null);
    }
  }

  return (
    <M3Card variant="module" as="section" aria-label="Death Replay Breakdown" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Skull aria-hidden className="h-4 w-4 text-[var(--md-sys-color-error)]" />
          <h3 className="m3-title-s text-[var(--md-sys-color-on-surface)]">
            Death Replay Cards ({deaths.length})
          </h3>
        </div>
        <span className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
          Jumps 5s before impact
        </span>
      </div>

      {replayNote && (
        <p role="status" className="m3-body-s rounded-[var(--md-sys-shape-corner-small)] bg-[var(--md-sys-color-surface-container)] px-2.5 py-1.5 text-[var(--md-sys-color-on-surface-variant)]">
          {replayNote}
        </p>
      )}

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {deaths.map((death) => {
          const preRoll = Math.max(0, death.timestampSec - 5);
          return (
            <div
              key={`${match.matchId}-death-${death.index}-${death.timestampSec}`}
              className={cx(
                'flex flex-col justify-between gap-2 rounded-[var(--md-sys-shape-corner-medium)] border p-2.5',
                death.preObjectiveLabel
                  ? 'border-[var(--md-sys-color-error)] bg-[var(--md-sys-color-error-container)]/25'
                  : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)]'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="m3-label-m num font-bold text-[var(--md-sys-color-on-surface)]">
                    #{death.index} · {formatClock(death.timestampSec)}
                  </span>
                </div>
                {death.preObjectiveLabel && (
                  <M3Chip size="sm" tone="error" label={death.preObjectiveLabel} />
                )}
              </div>
              <div className="m3-body-s text-[var(--md-sys-color-on-surface-variant)]">
                {death.zoneLabel}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <M3Button
                  type="button"
                  size="sm"
                  variant="tonal"
                  icon={<Play aria-hidden className="h-3.5 w-3.5" />}
                  onClick={() => onSelectSecond(preRoll)}
                >
                  VOD {formatClock(preRoll)}
                </M3Button>
                {isTauri && (
                  <M3Button
                    type="button"
                    size="sm"
                    variant="outlined"
                    disabled={seekingTs === death.timestampSec}
                    icon={
                      seekingTs === death.timestampSec ? (
                        <RotateCcw aria-hidden className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Film aria-hidden className="h-3.5 w-3.5" />
                      )
                    }
                    onClick={() => void handleSeekRofl(death.timestampSec)}
                  >
                    .rofl Seek
                  </M3Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </M3Card>
  );
}
