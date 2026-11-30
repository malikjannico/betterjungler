import { useEffect, useId, useMemo, useState } from 'react';
import { formatChampionName } from '../domain/championNames';
import { formatClock } from '../domain/liveCoachEngine';
import { buildGoldXpSeries } from '../domain/trendAnalyticsEngine';
import type { MatchV5Detail } from '../types/riot';
import { M3Card } from './m3/M3Card';

interface GoldXpDiffChartProps {
  match: MatchV5Detail;
  activeSecond?: number;
  onSelectSecond?: (second: number) => void;
}

export function GoldXpDiffChart({
  match,
  activeSecond,
  onSelectSecond,
}: GoldXpDiffChartProps) {
  const clipId = useId();
  const [metric, setMetric] = useState<'goldDiff' | 'xpDiff'>('goldDiff');
  const series = useMemo(() => buildGoldXpSeries(match), [match]);
  const [internalIdx, setInternalIdx] = useState<number>(
    Math.max(0, series.points.length - 1)
  );

  useEffect(() => {
    setInternalIdx(Math.max(0, series.points.length - 1));
  }, [match.matchId, series.points.length]);

  if (series.points.length < 2) {
    return null;
  }

  const targetFloorMin =
    activeSecond !== undefined ? Math.floor(activeSecond / 60) : undefined;
  let controlledIdx = internalIdx;
  if (targetFloorMin !== undefined) {
    let bestIdx = 0;
    for (let i = 0; i < series.points.length; i += 1) {
      if (series.points[i]!.minute <= targetFloorMin) {
        bestIdx = i;
      } else {
        break;
      }
    }
    controlledIdx = bestIdx;
  }

  const width = 620;
  const height = 168;
  const chartBottom = height - 28;
  const padX = 34;
  const padY = 18;

  const values = series.points.map((p) => p[metric]);
  const peakMetricLead = Math.max(0, ...values);
  const maxAbs = Math.max(500, ...values.map((v) => Math.abs(v)));
  const zeroY = (padY + (chartBottom - padY)) / 2;
  const halfSpanY = (chartBottom - padY * 2) / 2;
  const maxMinute = Math.max(1, series.points[series.points.length - 1]!.minute);
  const myTeamId = match.mapSide === 'red' ? 200 : 100;

  const minuteToX = (minute: number) => padX + (Math.max(0, Math.min(maxMinute, minute)) / maxMinute) * (width - padX * 2);

  const coords = series.points.map((pt) => {
    const x = minuteToX(pt.minute);
    const val = pt[metric];
    const y = zeroY - (val / maxAbs) * halfSpanY;
    return { x, y, pt };
  });

  const polyline = coords.map((c) => `${c.x},${c.y}`).join(' ');
  const firstCoord = coords[0]!;
  const lastCoord = coords[coords.length - 1]!;
  const areaPolygon = `${firstCoord.x},${zeroY} ${polyline} ${lastCoord.x},${zeroY}`;
  const activeCoord = coords[Math.min(controlledIdx, coords.length - 1)] ?? firstCoord;
  const clipPosId = `${clipId}-pos`;
  const clipNegId = `${clipId}-neg`;
  const isLaneRole = Boolean(match.role && match.role !== 'JUNGLE');
  const opponentLabel = isLaneRole
    ? match.laneOpponentName || match.laneOpponentChampionId
      ? formatChampionName(match.laneOpponentName ?? '', match.laneOpponentChampionId ?? 0)
      : 'Lane Opponent'
    : formatChampionName(match.enemyJunglerName, match.enemyJunglerChampionId);

  const ticks5m: number[] = [];
  for (let m = 5; m <= maxMinute; m += 5) {
    ticks5m.push(m);
  }

  const eventPins = match.events
    .filter((ev) => {
      if (ev.type === 'CHAMPION_KILL') {
        return ev.killerId === match.playerParticipantId || ev.victimId === match.playerParticipantId;
      }
      return ev.type === 'ELITE_MONSTER_KILL';
    })
    .map((ev, idx) => {
      const minuteFrac = ev.timestampSec / 60;
      const x = minuteToX(minuteFrac);
      let color = 'var(--bj-warning)';
      let label = `Objective @ ${formatClock(ev.timestampSec)}`;
      if (ev.type === 'CHAMPION_KILL') {
        if (ev.victimId === match.playerParticipantId) {
          color = 'var(--bj-enemy)';
          label = `Death @ ${formatClock(ev.timestampSec)}`;
        } else {
          color = 'var(--bj-ally)';
          label = `Kill @ ${formatClock(ev.timestampSec)}`;
        }
      } else {
        if (typeof ev.killerTeamId === 'number') {
          color = ev.killerTeamId === myTeamId ? 'var(--bj-ally)' : 'var(--bj-enemy)';
        }
        if (ev.monsterType) {
          label = `${ev.monsterType.replace(/_/g, ' ')} @ ${formatClock(ev.timestampSec)}`;
        }
      }
      return {
        key: `${ev.type}-${ev.timestampSec}-${idx}`,
        x,
        timestampSec: ev.timestampSec,
        color,
        label,
      };
    });

  return (
    <M3Card variant="module" className="!p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m3-title-s text-[var(--md-sys-color-on-surface)]">
          {metric === 'goldDiff' ? 'Gold' : 'XP'} Diff vs {opponentLabel}
        </h3>

        <div className="flex items-center gap-3 text-[11px]">
          <span className="m3-muted">
            Peak Lead:{' '}
            <strong
              className={`tabular-nums ${
                peakMetricLead > 0
                  ? 'text-[var(--bj-ally)]'
                  : 'text-[var(--md-sys-color-on-surface)]'
              }`}
            >
              {peakMetricLead > 0
                ? `+${peakMetricLead}${metric === 'goldDiff' ? 'g' : ' XP'}`
                : metric === 'goldDiff'
                  ? '0g'
                  : '0 XP'}
            </strong>
          </span>

          <div className="inline-flex items-center rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-0.5">
            <button
              type="button"
              aria-pressed={metric === 'goldDiff'}
              onClick={() => setMetric('goldDiff')}
              className={`m3-focus-ring rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                metric === 'goldDiff'
                  ? 'bg-[var(--md-sys-color-secondary-container)] font-semibold text-[var(--md-sys-color-on-secondary-container)]'
                  : 'text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]'
              }`}
            >
              Gold Diff
            </button>
            <button
              type="button"
              aria-pressed={metric === 'xpDiff'}
              onClick={() => setMetric('xpDiff')}
              className={`m3-focus-ring rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                metric === 'xpDiff'
                  ? 'bg-[var(--md-sys-color-secondary-container)] font-semibold text-[var(--md-sys-color-on-secondary-container)]'
                  : 'text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]'
              }`}
            >
              XP Diff
            </button>
          </div>
        </div>
      </div>

      <div
        role="slider"
        tabIndex={0}
        aria-label="Inspect match timeline minute"
        aria-valuemin={series.points[0]!.minute}
        aria-valuemax={series.points[series.points.length - 1]!.minute}
        aria-valuenow={activeCoord.pt.minute}
        aria-valuetext={`${activeCoord.pt.minute} minutes, ${
          metric === 'goldDiff'
            ? `${activeCoord.pt.goldDiff} gold diff`
            : `${activeCoord.pt.xpDiff} XP diff`
        }`}
        onKeyDown={(e) => {
          const selectIndex = (idx: number) => {
            e.preventDefault();
            const clamped = Math.max(0, Math.min(coords.length - 1, idx));
            setInternalIdx(clamped);
            const ptMinute = coords[clamped]!.pt.minute;
            onSelectSecond?.(Math.min(match.durationSeconds, ptMinute * 60));
          };
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            selectIndex(controlledIdx + 1);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            selectIndex(controlledIdx - 1);
          } else if (e.key === 'PageUp') {
            selectIndex(controlledIdx + 5);
          } else if (e.key === 'PageDown') {
            selectIndex(controlledIdx - 5);
          } else if (e.key === 'Home') {
            selectIndex(0);
          } else if (e.key === 'End') {
            selectIndex(coords.length - 1);
          }
        }}
        className="m3-focus-ring rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-lowest)] p-2"
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${metric === 'goldDiff' ? 'Gold' : 'XP'} difference timeline chart against ${opponentLabel}`}
          className="w-full rounded-[10px]"
        >
          <title>
            {metric === 'goldDiff' ? 'Gold' : 'XP'} Difference Timeline vs {opponentLabel}
          </title>
          <desc>
            Minute-by-minute advantage curve across {series.points.length} frames; peak lead{' '}
            {peakMetricLead}. Use Left and Right arrow keys on the chart container to scrub.
          </desc>
          <defs>
            <clipPath id={clipPosId}>
              <rect x={0} y={0} width={width} height={zeroY} />
            </clipPath>
            <clipPath id={clipNegId}>
              <rect x={0} y={zeroY} width={width} height={chartBottom - zeroY} />
            </clipPath>
          </defs>

          <line
            x1={padX}
            y1={zeroY}
            x2={width - padX}
            y2={zeroY}
            stroke="var(--md-sys-color-outline-variant)"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          <line
            x1={padX}
            y1={chartBottom}
            x2={width - padX}
            y2={chartBottom}
            stroke="var(--md-sys-color-outline-variant)"
            strokeWidth="1"
            opacity="0.6"
          />
          <text x={8} y={zeroY + 3} fill="var(--md-sys-color-on-surface-variant)" fontSize="10">
            0
          </text>
          <text x={6} y={14} fill="var(--bj-ally)" fontSize="10">
            +{maxAbs}
          </text>
          <text x={6} y={chartBottom - 4} fill="var(--bj-enemy)" fontSize="10">
            -{maxAbs}
          </text>

          {ticks5m.map((m) => {
            const tx = minuteToX(m);
            return (
              <g key={m}>
                <line
                  x1={tx}
                  y1={padY / 2}
                  x2={tx}
                  y2={chartBottom}
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeDasharray="2 4"
                  strokeWidth="0.7"
                  opacity="0.45"
                />
                <text
                  x={tx}
                  y={height - 3}
                  textAnchor="middle"
                  fill="var(--md-sys-color-on-surface-variant)"
                  fontSize="9.5"
                >
                  {m}m
                </text>
              </g>
            );
          })}

          <polygon points={areaPolygon} fill="var(--bj-ally-fill)" clipPath={`url(#${clipPosId})`} />
          <polygon points={areaPolygon} fill="var(--bj-enemy-fill)" clipPath={`url(#${clipNegId})`} />

          <polyline
            points={polyline}
            fill="none"
            stroke="var(--md-sys-color-on-surface)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          <line
            x1={activeCoord.x}
            y1={padY / 2}
            x2={activeCoord.x}
            y2={chartBottom}
            stroke="var(--md-sys-color-outline)"
            strokeDasharray="3 3"
            strokeWidth="1"
          />

          {eventPins.map((pin) => (
            <g
              key={pin.key}
              onClick={() => onSelectSecond?.(pin.timestampSec)}
              className="cursor-pointer"
            >
              <title>{pin.label}</title>
              <circle cx={pin.x} cy={height - 17} r="6.5" fill="transparent" />
              <polygon
                points={`${pin.x},${height - 21} ${pin.x + 3.5},${height - 17} ${pin.x},${height - 13} ${pin.x - 3.5},${height - 17}`}
                fill={pin.color}
                stroke="var(--md-sys-color-surface-container-lowest)"
                strokeWidth="0.9"
              />
            </g>
          ))}

          {/* Keyboard-synced SVG readout tooltip */}
          {(() => {
            const val = activeCoord.pt[metric];
            const pillW = 86;
            const px = Math.max(padX, Math.min(width - padX - pillW, activeCoord.x - pillW / 2));
            const labelText = `${activeCoord.pt.minute}m ${val >= 0 ? '+' : ''}${val}${metric === 'goldDiff' ? 'g' : 'xp'}`;
            return (
              <g aria-hidden="true">
                <rect
                  x={px}
                  y={3}
                  width={pillW}
                  height={16}
                  rx={4}
                  fill="var(--md-sys-color-surface-container-high)"
                  stroke="var(--md-sys-color-outline-variant)"
                  strokeWidth="0.8"
                />
                <text
                  x={px + pillW / 2}
                  y={14}
                  textAnchor="middle"
                  fill={val >= 0 ? 'var(--bj-ally)' : 'var(--bj-enemy)'}
                  fontSize="9.5"
                  fontWeight="700"
                >
                  {labelText}
                </text>
              </g>
            );
          })()}

          {coords.map((c, idx) => {
            const val = c.pt[metric];
            const isSelected = idx === controlledIdx;
            return (
              <g
                key={c.pt.minute}
                onClick={() => {
                  setInternalIdx(idx);
                  onSelectSecond?.(Math.min(match.durationSeconds, c.pt.minute * 60));
                }}
                className="cursor-pointer"
              >
                <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 5 : 3.5}
                  fill={val >= 0 ? 'var(--bj-ally)' : 'var(--bj-enemy)'}
                  stroke={isSelected ? 'var(--md-sys-color-on-surface)' : 'none'}
                  strokeWidth="1.5"
                />
              </g>
            );
          })}
        </svg>
      </div>

      <table className="sr-only">
        <caption>{metric === 'goldDiff' ? 'Gold' : 'XP'} and CS difference by minute</caption>
        <thead>
          <tr>
            <th>Minute</th>
            <th>Gold Diff</th>
            <th>XP Diff</th>
            <th>CS Diff</th>
          </tr>
        </thead>
        <tbody>
          {series.points.map((pt) => (
            <tr key={pt.minute}>
              <td>{pt.minute}m</td>
              <td>{pt.goldDiff}</td>
              <td>{pt.xpDiff}</td>
              <td>{pt.csDiff}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-2 flex flex-wrap items-center justify-between text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
        <span>
          Cursor{' '}
          <strong className="tabular-nums text-[var(--md-sys-color-on-surface)]">
            {formatClock(activeSecond ?? activeCoord.pt.minute * 60)}
          </strong>{' '}
          · Gold{' '}
          <strong
            className={`tabular-nums ${
              activeCoord.pt.goldDiff >= 0 ? 'text-[var(--bj-ally)]' : 'text-[var(--bj-enemy)]'
            }`}
          >
            {activeCoord.pt.goldDiff >= 0 ? '+' : ''}
            {activeCoord.pt.goldDiff}g
          </strong>
          {' · '}XP{' '}
          <strong
            className={`tabular-nums ${
              activeCoord.pt.xpDiff >= 0 ? 'text-[var(--bj-ally)]' : 'text-[var(--bj-enemy)]'
            }`}
          >
            {activeCoord.pt.xpDiff >= 0 ? '+' : ''}
            {activeCoord.pt.xpDiff}
          </strong>
          {' · '}CS{' '}
          <strong className="tabular-nums text-[var(--md-sys-color-on-surface)]">
            {activeCoord.pt.csDiff >= 0 ? '+' : ''}
            {activeCoord.pt.csDiff}
          </strong>
        </span>
        {series.swingMinute !== null && (
          <span className="font-medium text-[var(--bj-warning)]">
            Momentum swing @ {series.swingMinute}:00
          </span>
        )}
      </div>
    </M3Card>
  );
}
