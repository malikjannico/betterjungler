import { useId, useMemo, useState } from 'react';
import {
  ORDERED_DIVISIONS,
  aggregateDeathHeatmap,
  computeLpDeltaSummary,
  computeLpTargetProgress,
  formatTitleDivision,
} from '../domain/trendAnalyticsEngine';
import type { LpHistoryPoint } from '../types/coaching';
import type { MatchV5Detail, SummonerProfileSummary } from '../types/riot';
import { M3Card, M3Chip } from './m3';
import { OfficialRiftMapBase } from './OfficialRiftMapBase';

interface ClimbTrendChartsProps {
  matches: MatchV5Detail[];
  lpHistory: LpHistoryPoint[];
  patchVersion: string;
  targetDivision?: string;
  summonerProfile?: SummonerProfileSummary | null;
}

export function ClimbTrendCharts({
  matches,
  lpHistory,
  patchVersion,
  targetDivision = 'PLATINUM IV',
  summonerProfile = null,
}: ClimbTrendChartsProps) {
  const uid = useId();
  const lpGradId = `${uid}-lp`;
  const heatPreId = `${uid}-pre`;
  const heatStdId = `${uid}-std`;
  const [deathPhaseFilter, setDeathPhaseFilter] = useState<'all' | 'early' | 'late'>('all');
  const lpSummary = useMemo(() => computeLpDeltaSummary(lpHistory), [lpHistory]);
  const rawHeatmap = useMemo(() => aggregateDeathHeatmap(matches), [matches]);
  const heatmap = useMemo(() => {
    if (deathPhaseFilter === 'all') return rawHeatmap;
    const filteredPoints = rawHeatmap.points.filter((pt) =>
      deathPhaseFilter === 'early' ? pt.timestampSec < 840 : pt.timestampSec >= 840
    );
    const counts = {
      'Top River / Baron': 0,
      'Bot River / Dragon': 0,
      'Mid Lane': 0,
      'Blue Quadrant': 0,
      'Red Quadrant': 0,
    };
    let preObj = 0;
    for (const pt of filteredPoints) {
      counts[pt.zone] += 1;
      if (pt.isPreObjective) preObj += 1;
    }
    let topZone: typeof rawHeatmap.topDangerZone = null;
    let maxZone = 0;
    for (const [z, c] of Object.entries(counts) as Array<
      [keyof typeof counts, number]
    >) {
      if (c > maxZone) {
        maxZone = c;
        topZone = z;
      }
    }
    return {
      points: filteredPoints,
      totalDeaths: filteredPoints.length,
      preObjectiveDeaths: preObj,
      topDangerZone: topZone,
      zoneCounts: counts,
    };
  }, [deathPhaseFilter, rawHeatmap]);

  const latestAbsLp = useMemo(() => {
    if (lpHistory.length > 0) {
      return lpHistory[lpHistory.length - 1]!.absoluteLp;
    }
    if (summonerProfile?.tier) {
      const divMatch = ORDERED_DIVISIONS.find(
        (d) =>
          d.tier === summonerProfile.tier.trim().toUpperCase() &&
          (d.rank === '' || d.rank === summonerProfile.rank.trim().toUpperCase())
      );
      return (divMatch?.baseLp ?? 1600) + summonerProfile.leaguePoints;
    }
    return null;
  }, [lpHistory, summonerProfile]);

  const targetProgress = useMemo(
    () =>
      latestAbsLp !== null ? computeLpTargetProgress(latestAbsLp, targetDivision) : null,
    [latestAbsLp, targetDivision]
  );

  const width = 480;
  const height = 190;
  const padLeft = 68;
  const padRight = 16;
  const padY = 20;

  // Include nearby target division cleanly when within ~250 LP so target line appears on chart
  const baseMin = lpSummary.minAbsLp;
  const baseMax = lpSummary.maxAbsLp;
  const chartMinAbsLp = Math.max(0, Math.floor((baseMin - 15) / 50) * 50);
  const targetWithinChart =
    targetProgress &&
    targetProgress.targetAbsLp >= chartMinAbsLp - 40 &&
    targetProgress.targetAbsLp <= baseMax + 250;
  const chartMaxAbsLp = Math.max(
    chartMinAbsLp + 100,
    targetWithinChart
      ? Math.max(baseMax, targetProgress.targetAbsLp + 35)
      : baseMax + 15
  );
  const span = Math.max(50, chartMaxAbsLp - chartMinAbsLp);

  const yForLp = (absLp: number) =>
    height - padY - ((absLp - chartMinAbsLp) / span) * (height - padY * 2);

  const visibleDivisions = ORDERED_DIVISIONS.filter(
    (d) => d.baseLp >= chartMinAbsLp && d.baseLp <= chartMaxAbsLp
  );

  const lpCoords = lpHistory.map((pt, idx) => {
    const x =
      lpHistory.length === 1
        ? (padLeft + width - padRight) / 2
        : padLeft + (idx / Math.max(1, lpHistory.length - 1)) * (width - padLeft - padRight);
    const y = yForLp(pt.absoluteLp);
    return { x, y, pt };
  });

  const lpPolyline = lpCoords.map((c) => `${c.x},${c.y}`).join(' ');
  const lpArea =
    lpCoords.length > 1
      ? `${lpCoords[0]!.x},${height - padY} ${lpPolyline} ${lpCoords[lpCoords.length - 1]!.x},${height - padY}`
      : '';

  const currentRankHeader = summonerProfile?.tier
    ? `${formatTitleDivision(summonerProfile.tier, summonerProfile.rank)} · ${summonerProfile.leaguePoints} LP`
    : lpSummary.currentLabel;

  const rollingWinRatePct = useMemo(() => {
    const decided = lpHistory.filter((pt) => typeof pt.win === 'boolean');
    if (decided.length === 0) return null;
    const recent = decided.slice(-10);
    const wins = recent.filter((pt) => pt.win).length;
    return Math.round((wins / recent.length) * 100);
  }, [lpHistory]);

  const hexBins = useMemo(() => {
    // Bin map deaths into a perceptual 8x8 hex-staggered density grid across 0..1000 space
    const cols = 8;
    const cellW = 1000 / cols;
    const buckets = new Map<string, { cx: number; cy: number; count: number; preObj: number }>();
    for (const pt of heatmap.points) {
      const col = Math.max(0, Math.min(cols - 1, Math.floor(pt.x / cellW)));
      const row = Math.max(0, Math.min(cols - 1, Math.floor(pt.y / cellW)));
      const key = `${col}:${row}`;
      const staggerX = row % 2 === 1 ? cellW * 0.25 : 0;
      const cx = col * cellW + cellW * 0.5 + staggerX;
      const cy = row * cellW + cellW * 0.5;
      const cur = buckets.get(key) ?? { cx, cy, count: 0, preObj: 0 };
      cur.count += 1;
      if (pt.isPreObjective) cur.preObj += 1;
      buckets.set(key, cur);
    }
    const maxCount = Math.max(1, ...Array.from(buckets.values(), (b) => b.count));
    return Array.from(buckets.values()).map((b) => {
      const ratio = b.count / maxCount;
      // Cividis perceptual colorblind-safe ramp: deep navy -> slate -> olive-gold -> bright yellow
      const fill =
        ratio >= 0.75
          ? '#ffea46'
          : ratio >= 0.5
            ? '#a69d75'
            : ratio >= 0.25
              ? '#575c6d'
              : '#1e385c';
      return { ...b, fill, radius: cellW * 0.44 };
    });
  }, [heatmap.points]);

  const zoneEntries = useMemo(
    () =>
      (Object.entries(heatmap.zoneCounts) as Array<[string, number]>)
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1]),
    [heatmap.zoneCounts]
  );
  const maxZoneCount = zoneEntries[0]?.[1] ?? 1;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      {/* LP Climb Progression Chart */}
      <M3Card variant="hero" as="section" aria-label="LP Climb Progression" className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">
              LP Climb Progression
            </h3>
            <M3Chip size="sm" tone="plain" className="num">
              {lpHistory.length} {lpHistory.length === 1 ? 'game' : 'games'}
            </M3Chip>
            {rollingWinRatePct !== null && (
              <M3Chip
                size="sm"
                tone={rollingWinRatePct >= 52 ? 'success' : 'plain'}
                className="num"
              >
                {rollingWinRatePct}% Recent WR
              </M3Chip>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span
              className={`num font-bold ${
                lpSummary.netLpChange >= 0
                  ? 'text-[var(--md-ext-success)]'
                  : 'text-[var(--md-sys-color-error)]'
              }`}
            >
              {lpSummary.netLpChange >= 0 ? '+' : ''}
              {lpSummary.netLpChange} LP
            </span>
            <span className="m3-muted">· {lpSummary.streakText}</span>
          </div>
        </div>

        {targetProgress && (
          <div className="flex flex-col gap-2 rounded-[14px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-lowest)] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
              <span className="m3-muted">Current:</span>
              <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                {currentRankHeader}
              </span>
              <span className="m3-faint">→</span>
              <span className="m3-muted">Goal:</span>
              <span className="font-semibold text-[var(--md-ext-success)]">
                {targetProgress.targetLabel}
              </span>
            </div>
            <span
              className={`num w-fit shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                targetProgress.goalReached
                  ? 'bg-[var(--md-ext-success-container)] text-[var(--md-ext-on-success-container)]'
                  : 'bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]'
              }`}
            >
              {targetProgress.goalReached
                ? 'Goal Reached'
                : `${targetProgress.lpRemaining} LP away · ~${targetProgress.estimatedNetWins} net wins`}
            </span>
          </div>
        )}

        <div className="rounded-[16px] border border-[var(--md-sys-color-outline-variant)]/45 bg-[var(--md-sys-color-surface-container-lowest)] p-2.5">
          {lpHistory.length === 0 ? (
            <div className="flex h-[160px] items-center justify-center px-4 text-center">
              <p className="m3-body-s m3-muted">
                Sync ranked matches or connect League Client to track division LP progression.
              </p>
            </div>
          ) : (
            <svg
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label={`LP Progression Chart across ${lpHistory.length} games`}
              className="block h-auto w-full"
            >
              <title>Ranked LP Progression Chart</title>
              <desc>
                LP history across {lpHistory.length} recorded snapshots. Net change:{' '}
                {lpSummary.netLpChange >= 0 ? `+${lpSummary.netLpChange}` : lpSummary.netLpChange} LP.
              </desc>
              <defs>
                <linearGradient id={lpGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--bj-ally)" stopOpacity="0.26" />
                  <stop offset="100%" stopColor="var(--bj-ally)" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {/* Alternating Division Background Bands + Threshold Lines */}
              {visibleDivisions.map((div, dIdx) => {
                const y = yForLp(div.baseLp);
                const nextY = yForLp(div.baseLp + 100);
                const bandTop = Math.max(padY, Math.min(y, nextY));
                const bandBottom = Math.min(height - padY, Math.max(y, nextY));
                const bandHeight = Math.max(0, bandBottom - bandTop);
                const isTargetLine = targetProgress?.targetAbsLp === div.baseLp;
                return (
                  <g key={div.baseLp}>
                    {dIdx % 2 === 0 && bandHeight > 0 && (
                      <rect
                        x={padLeft}
                        y={bandTop}
                        width={width - padLeft - padRight}
                        height={bandHeight}
                        fill="var(--md-sys-color-on-surface)"
                        fillOpacity="0.03"
                      />
                    )}
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke={isTargetLine ? 'var(--bj-positive)' : 'var(--md-sys-color-outline)'}
                      strokeOpacity={isTargetLine ? 0.78 : 0.28}
                      strokeWidth={isTargetLine ? 1.6 : 1}
                      strokeDasharray={isTargetLine ? '6 3' : '3 4'}
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      fontSize="10.5"
                      fontWeight={isTargetLine ? '700' : '500'}
                      fill={isTargetLine ? 'var(--bj-positive)' : 'var(--md-sys-color-on-surface-variant)'}
                    >
                      {div.shortLabel}
                    </text>
                  </g>
                );
              })}

              {lpArea && <polygon points={lpArea} fill={`url(#${lpGradId})`} />}
              {lpCoords.length > 1 && (
                <polyline
                  points={lpPolyline}
                  fill="none"
                  stroke="var(--md-sys-color-on-surface)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {lpCoords.map((c, idx) => {
                const title = `${c.pt.tier} ${c.pt.rank} · ${c.pt.leaguePoints} LP`;
                if (c.pt.win === true) {
                  return (
                    <polygon
                      key={`${c.pt.timestamp}-${idx}`}
                      points={`${c.x},${c.y - 5.5} ${c.x + 5},${c.y + 4.5} ${c.x - 5},${c.y + 4.5}`}
                      fill="var(--bj-ally)"
                      stroke="var(--md-sys-color-surface-container-lowest)"
                      strokeWidth="1.2"
                    >
                      <title>{title} (Win)</title>
                    </polygon>
                  );
                }
                if (c.pt.win === false) {
                  return (
                    <polygon
                      key={`${c.pt.timestamp}-${idx}`}
                      points={`${c.x},${c.y + 5.5} ${c.x + 5},${c.y - 4.5} ${c.x - 5},${c.y - 4.5}`}
                      fill="var(--bj-enemy)"
                      stroke="var(--md-sys-color-surface-container-lowest)"
                      strokeWidth="1.2"
                    >
                      <title>{title} (Loss)</title>
                    </polygon>
                  );
                }
                return (
                  <circle
                    key={`${c.pt.timestamp}-${idx}`}
                    cx={c.x}
                    cy={c.y}
                    r="4.2"
                    stroke="var(--md-sys-color-surface-container-lowest)"
                    strokeWidth="1.2"
                    fill="var(--md-sys-color-outline)"
                  >
                    <title>{title}</title>
                  </circle>
                );
              })}
            </svg>
          )}
        </div>

        {lpHistory.length > 0 && (
          <table className="sr-only">
            <caption>Recent ranked LP snapshots</caption>
            <thead>
              <tr>
                <th>Game</th>
                <th>Rank</th>
                <th>LP</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {lpHistory.map((pt, idx) => (
                <tr key={`${pt.timestamp}-${idx}`}>
                  <td>{idx + 1}</td>
                  <td>{pt.tier} {pt.rank}</td>
                  <td>{pt.leaguePoints}</td>
                  <td>{pt.win === true ? 'Win' : pt.win === false ? 'Loss' : 'Baseline'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 border-t-2 border-dashed border-[var(--bj-positive)]" />
            Target division boundary
          </span>
          <span className="inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="text-[var(--bj-ally)]">▲</span> Win
            </span>
            <span className="inline-flex items-center gap-1">
              <span aria-hidden="true" className="text-[var(--bj-enemy)]">▼</span> Loss
            </span>
          </span>
        </div>
      </M3Card>

      {/* Multi-Game Death Heatmap on Official map11.png */}
      <M3Card variant="hero" as="section" aria-label="Multi-Game Death Heatmap" className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m3-title-m text-[var(--md-sys-color-on-surface)]">
            Multi-Game Death Heatmap
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <M3Chip size="sm" tone="plain" className="num">
              {heatmap.totalDeaths} deaths
            </M3Chip>
            <M3Chip
              size="sm"
              tone={heatmap.preObjectiveDeaths > 0 ? 'error' : 'success'}
              className="num"
            >
              {heatmap.preObjectiveDeaths} Pre-Obj
            </M3Chip>
          </div>
        </div>

        <div
          role="group"
          aria-label="Filter death heatmap by match phase"
          className="inline-flex w-fit items-center rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-0.5 text-[11px]"
        >
          {(
            [
              ['all', 'All'],
              ['early', 'Early <14m'],
              ['late', 'Late 14m+'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={deathPhaseFilter === id}
              onClick={() => setDeathPhaseFilter(id)}
              className={`m3-focus-ring rounded-full px-2.5 py-0.5 font-medium transition ${
                deathPhaseFilter === id
                  ? 'bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
                  : 'text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mx-auto aspect-square w-full max-w-[340px] overflow-hidden rounded-[16px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[#080b11] p-1">
          <svg
            viewBox="0 0 1000 1000"
            role="img"
            aria-label="Multi-Game Death Heatmap"
            className="h-full w-full rounded-[12px]"
          >
            <title>Multi-Game Death Heatmap (Cividis Density Grid)</title>
            <desc>
              {heatmap.totalDeaths} deaths across filtered matches; top danger zone:{' '}
              {heatmap.topDangerZone ?? 'Balanced'}.
            </desc>
            <defs>
              <radialGradient id={heatPreId}>
                <stop offset="0%" stopColor="#ef4444" stopOpacity="0.88" />
                <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={heatStdId}>
                <stop offset="0%" stopColor="#fb7185" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#fb7185" stopOpacity="0" />
              </radialGradient>
            </defs>

            <OfficialRiftMapBase patchVersion={patchVersion} />

            {hexBins.map((bin, idx) => {
              const r = bin.radius;
              const pts = Array.from({ length: 6 }, (_, i) => {
                const angle = (Math.PI / 3) * i - Math.PI / 6;
                return `${Math.round(bin.cx + r * Math.cos(angle))},${Math.round(
                  bin.cy + r * Math.sin(angle)
                )}`;
              }).join(' ');
              return (
                <polygon
                  key={`hex-${idx}`}
                  points={pts}
                  fill={bin.fill}
                  fillOpacity={0.56}
                  stroke={bin.preObj > 0 ? '#ffea46' : '#ffffff'}
                  strokeOpacity={0.38}
                  strokeWidth={2}
                >
                  <title>{`${bin.count} death(s) (${bin.preObj} pre-objective)`}</title>
                </polygon>
              );
            })}

            {heatmap.points.map((pt) => (
              <g key={pt.id}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={pt.isPreObjective ? 96 : 72}
                  fill={pt.isPreObjective ? `url(#${heatPreId})` : `url(#${heatStdId})`}
                />
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r="12"
                  fill={pt.isPreObjective ? 'var(--bj-danger)' : 'var(--bj-enemy)'}
                  stroke="#06090f"
                  strokeWidth="4"
                />
              </g>
            ))}
          </svg>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
          <span>
            Hotspot:{' '}
            <strong className="font-semibold text-[var(--md-sys-color-on-surface)]">
              {heatmap.topDangerZone ?? 'Balanced'}
            </strong>
          </span>
          <span className="inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[var(--bj-danger)]" /> Pre-Obj
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[var(--bj-enemy)]" /> Other
            </span>
          </span>
        </div>

        {/* Death Counts Breakdown Below Map */}
        {zoneEntries.length > 0 ? (
          <>
            <div className="grid grid-cols-2 gap-1.5" aria-label="Deaths by map zone">
              {zoneEntries.map(([zone, count]) => {
                const barPct = Math.max(12, Math.round((count / maxZoneCount) * 100));
                return (
                  <div
                    key={zone}
                    className="rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/40 bg-[var(--md-sys-color-surface-container-lowest)] px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-[var(--md-sys-color-on-surface-variant)]">
                        {zone}
                      </span>
                      <span className="num shrink-0 font-bold text-[var(--md-sys-color-error)]">
                        {count}
                      </span>
                    </div>
                    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[var(--md-sys-color-surface-container-high)]">
                      <div
                        className="h-full rounded-full bg-[var(--bj-enemy)]"
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <table className="sr-only">
              <caption>Death counts by map zone</caption>
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>Deaths</th>
                </tr>
              </thead>
              <tbody>
                {zoneEntries.map(([zone, count]) => (
                  <tr key={zone}>
                    <td>{zone}</td>
                    <td>{count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : (
          <p className="m3-body-s m3-muted text-center">
            No deaths recorded in this phase filter.
          </p>
        )}
      </M3Card>
    </div>
  );
}
