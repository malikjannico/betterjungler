import { useId, useMemo, useState } from 'react';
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
  const gradId = useId();
  const [metric, setMetric] = useState<'goldDiff' | 'xpDiff'>('goldDiff');
  const series = useMemo(() => buildGoldXpSeries(match), [match]);
  const [internalIdx, setInternalIdx] = useState<number>(
    Math.max(0, series.points.length - 1)
  );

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
  const height = 148;
  const padX = 32;
  const padY = 18;

  const values = series.points.map((p) => p[metric]);
  const peakMetricLead = Math.max(0, ...values);
  const maxAbs = Math.max(500, ...values.map((v) => Math.abs(v)));
  const zeroY = height / 2;

  const coords = series.points.map((pt, idx) => {
    const x =
      padX +
      (idx / Math.max(1, series.points.length - 1)) * (width - padX * 2);
    const val = pt[metric];
    const y = zeroY - (val / maxAbs) * (height / 2 - padY);
    return { x, y, pt };
  });

  const polyline = coords.map((c) => `${c.x},${c.y}`).join(' ');
  const firstCoord = coords[0]!;
  const lastCoord = coords[coords.length - 1]!;
  const areaPolygon = `${firstCoord.x},${zeroY} ${polyline} ${lastCoord.x},${zeroY}`;
  const activeCoord = coords[Math.min(controlledIdx, coords.length - 1)] ?? firstCoord;
  const clipPosId = `${gradId}-pos`;
  const clipNegId = `${gradId}-neg`;
  const isLaneRole = Boolean(match.role && match.role !== 'JUNGLE');
  const opponentLabel = isLaneRole
    ? match.laneOpponentName || match.laneOpponentChampionId
      ? formatChampionName(match.laneOpponentName ?? '', match.laneOpponentChampionId ?? 0)
      : 'Lane Opponent'
    : formatChampionName(match.enemyJunglerName, match.enemyJunglerChampionId);

  const maxMinute = Math.max(1, series.points[series.points.length - 1]!.minute);
  const eventPins = match.events
    .filter((ev) => {
      if (ev.type === 'CHAMPION_KILL') {
        return ev.killerId === match.playerParticipantId || ev.victimId === match.playerParticipantId;
      }
      return ev.type === 'ELITE_MONSTER_KILL';
    })
    .map((ev, idx) => {
      const minuteFrac = Math.max(0, Math.min(maxMinute, ev.timestampSec / 60));
      const x = padX + (minuteFrac / maxMinute) * (width - padX * 2);
      let color = 'var(--bj-warn)';
      let label = `Objective @ ${formatClock(ev.timestampSec)}`;
      if (ev.type === 'CHAMPION_KILL') {
        if (ev.victimId === match.playerParticipantId) {
          color = 'var(--bj-enemy)';
          label = `Death @ ${formatClock(ev.timestampSec)}`;
        } else {
          color = 'var(--bj-ally)';
          label = `Kill @ ${formatClock(ev.timestampSec)}`;
        }
      } else if (ev.monsterType) {
        label = `${ev.monsterType.replace(/_/g, ' ')} @ ${formatClock(ev.timestampSec)}`;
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
        <h3 className="text-xs font-semibold text-white">
          {metric === 'goldDiff' ? 'Gold' : 'XP'} Diff vs {opponentLabel}
        </h3>

        <div className="flex items-center gap-3 text-[11px]">
          <span className="text-slate-400">
            Peak Lead:{' '}
            <strong
              className={`tabular-nums ${
                peakMetricLead > 0 ? 'text-[var(--bj-ally)]' : 'text-slate-300'
              }`}
            >
              {peakMetricLead > 0
                ? `+${peakMetricLead}${metric === 'goldDiff' ? 'g' : ' XP'}`
                : metric === 'goldDiff'
                  ? '0g'
                  : '0 XP'}
            </strong>
          </span>

          <div className="lg-segmented flex gap-0.5">
            <button
              type="button"
              aria-pressed={metric === 'goldDiff'}
              onClick={() => setMetric('goldDiff')}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                metric === 'goldDiff'
                  ? 'lg-segment-active font-semibold'
                  : 'border border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Gold Diff
            </button>
            <button
              type="button"
              aria-pressed={metric === 'xpDiff'}
              onClick={() => setMetric('xpDiff')}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                metric === 'xpDiff'
                  ? 'lg-segment-active font-semibold'
                  : 'border border-transparent text-slate-400 hover:text-slate-200'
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
        className="lg-inset p-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
          className="w-full rounded-[10px]"
        >
          <defs>
            <clipPath id={clipPosId}>
              <rect x={0} y={0} width={width} height={zeroY} />
            </clipPath>
            <clipPath id={clipNegId}>
              <rect x={0} y={zeroY} width={width} height={height - zeroY} />
            </clipPath>
          </defs>

          <line
            x1={padX}
            y1={zeroY}
            x2={width - padX}
            y2={zeroY}
            stroke="rgba(255,255,255,0.16)"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          <text x={8} y={zeroY + 3} fill="#64748b" fontSize="10">
            0
          </text>
          <text x={6} y={14} fill="var(--bj-ally)" fontSize="10">
            +{maxAbs}
          </text>
          <text x={6} y={height - 6} fill="var(--bj-enemy)" fontSize="10">
            -{maxAbs}
          </text>

          <polygon points={areaPolygon} fill="var(--bj-ally-fill)" clipPath={`url(#${clipPosId})`} />
          <polygon points={areaPolygon} fill="var(--bj-enemy-fill)" clipPath={`url(#${clipNegId})`} />

          <polyline
            points={polyline}
            fill="none"
            stroke="#e2e8f0"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          <line
            x1={activeCoord.x}
            y1={padY / 2}
            x2={activeCoord.x}
            y2={height - padY / 2}
            stroke="rgba(255,255,255,0.28)"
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
              <circle cx={pin.x} cy={height - 10} r="7" fill="transparent" />
              <polygon
                points={`${pin.x},${height - 14} ${pin.x + 3.5},${height - 10} ${pin.x},${height - 6} ${pin.x - 3.5},${height - 10}`}
                fill={pin.color}
                stroke="rgba(10,14,19,0.8)"
                strokeWidth="0.8"
              />
            </g>
          ))}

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
                  stroke={isSelected ? '#ffffff' : 'none'}
                  strokeWidth="1.5"
                />
              </g>
            );
          })}
        </svg>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between text-[11px] text-slate-400">
        <span>
          Cursor{' '}
          <strong className="tabular-nums text-white">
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
          <strong className="tabular-nums text-slate-200">
            {activeCoord.pt.csDiff >= 0 ? '+' : ''}
            {activeCoord.pt.csDiff}
          </strong>
        </span>
        {series.swingMinute !== null && (
          <span className="text-[var(--bj-warn)]">Momentum swing @ {series.swingMinute}:00</span>
        )}
      </div>
    </M3Card>
  );
}
