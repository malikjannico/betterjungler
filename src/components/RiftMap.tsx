import { useId, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { formatClock } from '../domain/liveCoachEngine';
import type {
  JungleRoute,
  NormalizedMapPoint,
  TimelineMapMarker,
  WardSpot,
} from '../types/coaching';
import type { MapSide } from '../types/riot';
import { M3Card } from './m3';
import { OfficialRiftMapBase } from './OfficialRiftMapBase';
import {
  RIFT_PALETTE,
  TIMELINE_MARKER_COLORS,
  WARD_KIND_STYLE,
  toMapPercent,
} from './mapTokens';

interface RouteModeProps {
  mode: 'route';
  mapSide: MapSide;
  patchVersion: string;
  route?: JungleRoute | null;
  enemyRoute?: JungleRoute | null;
  wardSpots: WardSpot[];
  compact?: boolean;
}

interface ReplayModeProps {
  mode: 'replay';
  patchVersion: string;
  durationSeconds: number;
  activeSecond: number;
  onChangeSecond: (second: number) => void;
  pathPoints: NormalizedMapPoint[];
  enemyPathPoints?: NormalizedMapPoint[];
  markers: TimelineMapMarker[];
  roleLabel?: 'jungle' | 'bottom' | 'off_role';
}

type TimelineMarkerKind = TimelineMapMarker['kind'];

function TimelineMarkerGlyph({
  kind,
  color,
  sizeClass = 'h-3 w-3',
}: {
  kind: TimelineMarkerKind;
  color: string;
  sizeClass?: string;
}) {
  if (kind === 'kill') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" className={sizeClass}>
        <polygon points="8,2 14,13 2,13" fill={color} />
      </svg>
    );
  }
  if (kind === 'death') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" className={sizeClass}>
        <path
          d="M4 4L12 12M12 4L4 12"
          stroke={color}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === 'pre_obj_death') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" className={sizeClass}>
        <circle cx="8" cy="8" r="6.2" fill="none" stroke={color} strokeWidth="1.6" />
        <path
          d="M5.2 5.2L10.8 10.8M10.8 5.2L5.2 10.8"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === 'objective') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" className={sizeClass}>
        <polygon points="8,1.8 14.2,8 8,14.2 1.8,8" fill={color} />
      </svg>
    );
  }
  if (kind === 'control_ward') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" className={sizeClass}>
        <rect x="3.2" y="3.2" width="9.6" height="9.6" rx="1.6" fill={color} />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={sizeClass}>
      <circle cx="8" cy="8" r="4.5" fill={color} />
    </svg>
  );
}

function isInFountain(pt: NormalizedMapPoint): boolean {
  return (pt.x <= 150 && pt.y >= 850) || (pt.x >= 850 && pt.y <= 150);
}

/**
 * Riot Match-V5 samples position once per minute, so normal jungle rotations move 300–580 SVG
 * units in 60s. Only break the solid path on genuine recalls, respawns, or Teleports so jungle
 * routes stay continuously connected instead of showing artificial gaps.
 */
function isRecallOrTeleportJump(prev: NormalizedMapPoint, pt: NormalizedMapPoint): boolean {
  const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
  if (dist > 680) return true;
  return dist > 380 && (isInFountain(prev) || isInFountain(pt));
}

function buildSmoothCurvePath(pts: NormalizedMapPoint[]): string {
  if (pts.length === 2) {
    return `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)} L ${pts[1]!.x.toFixed(1)} ${pts[1]!.y.toFixed(1)}`;
  }
  let d = `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i]!.x + pts[i + 1]!.x) / 2;
    const midY = (pts[i]!.y + pts[i + 1]!.y) / 2;
    d += ` Q ${pts[i]!.x.toFixed(1)} ${pts[i]!.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  const last = pts[pts.length - 1]!;
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

function buildJunglePathGeometry(points: NormalizedMapPoint[]): {
  walkSegments: string[];
  jumpLinks: Array<{ from: NormalizedMapPoint; to: NormalizedMapPoint }>;
} {
  if (points.length < 2) return { walkSegments: [], jumpLinks: [] };
  const groups: NormalizedMapPoint[][] = [];
  const jumpLinks: Array<{ from: NormalizedMapPoint; to: NormalizedMapPoint }> = [];
  let current: NormalizedMapPoint[] = [points[0]!];

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const pt = points[i]!;
    if (isRecallOrTeleportJump(prev, pt)) {
      if (current.length >= 2) groups.push(current);
      jumpLinks.push({ from: prev, to: pt });
      current = [pt];
    } else {
      current.push(pt);
    }
  }
  if (current.length >= 2) groups.push(current);

  return {
    walkSegments: groups.map(buildSmoothCurvePath),
    jumpLinks,
  };
}

export type RiftMapProps = RouteModeProps | ReplayModeProps;

export function RiftMap(props: RiftMapProps) {
  if (props.mode === 'route') {
    return <RouteRiftMap key={props.route?.id ?? `wards-${props.mapSide}`} {...props} />;
  }
  const replayKey = `${props.durationSeconds}-${props.markers.length}-${props.markers[0]?.timestampSec ?? 0}`;
  return <ReplayRiftMap key={replayKey} {...props} />;
}

function RouteRiftMap({
  mapSide,
  patchVersion,
  route,
  enemyRoute = null,
  wardSpots,
  compact = false,
}: RouteModeProps) {
  const arrowMarkerId = useId();
  const [showWards, setShowWards] = useState(true);
  const [showEnemyOpening, setShowEnemyOpening] = useState(Boolean(enemyRoute?.steps?.length));
  const [selectedWardId, setSelectedWardId] = useState<string | null>(
    wardSpots[0]?.id ?? null
  );
  const [selectedStepOrder, setSelectedStepOrder] = useState<number | null>(null);

  const steps = route?.steps ?? [];
  const enemySteps = enemyRoute?.steps ?? [];
  const polylinePoints = steps.map((s) => `${s.x},${s.y}`).join(' ');
  const enemyPolylinePoints = enemySteps.map((s) => `${s.x},${s.y}`).join(' ');
  const activeStep = steps.find((s) => s.order === selectedStepOrder) ?? null;
  const selectedWard =
    wardSpots.find((w) => w.id === selectedWardId) ?? wardSpots[0] ?? null;

  return (
    <M3Card variant="module" className="!p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m3-title-s text-[var(--md-sys-color-on-surface)]">
              Summoner&apos;s Rift {route ? 'Route & ' : ''}Vision ({mapSide.toUpperCase()} Side)
            </h3>
            {route && (
              <span className="rounded-full border border-[var(--md-sys-color-outline-variant)]/70 bg-[var(--md-sys-color-surface-container-low)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                {route.stageLabel} · {route.timeWindow}
              </span>
            )}
          </div>
          {route && (
            <p className="mt-1 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
              {route.whyThisClear}
            </p>
          )}
        </div>
      </div>

      <div
        className={`grid gap-5 ${
          compact
            ? 'md:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]'
            : 'lg:grid-cols-[minmax(360px,420px)_minmax(0,1fr)] xl:grid-cols-[minmax(440px,520px)_minmax(0,1fr)]'
        }`}
      >
        {/* Hero Interactive Map Frame */}
        <div
          className={`relative isolate z-0 mx-auto aspect-square w-full min-w-0 overflow-hidden rounded-[16px] border border-[var(--md-sys-color-outline-variant)]/70 bg-[#080b11] shadow-inner ${
            compact ? 'max-w-[340px] md:max-w-none' : 'max-w-[420px] lg:max-w-none'
          }`}
        >
          <svg
            viewBox="0 0 1000 1000"
            role="img"
            aria-label="Summoner's Rift Jungle Route and Ward Map"
            className="h-full w-full"
          >
            <title>{route ? route.label : 'Summoner’s Rift Vision Targets'}</title>
            <desc>
              {route
                ? `${steps.length} clear steps starting at ${steps[0]?.campName ?? 'opening camp'}.`
                : `${wardSpots.length} ward placement targets.`}
            </desc>
            <defs>
              <marker
                id={arrowMarkerId}
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="3"
                orient="auto"
              >
                <path d="M0,0 L0,6 L7,3 z" fill={RIFT_PALETTE.routeStroke} />
              </marker>
            </defs>

            <OfficialRiftMapBase patchVersion={patchVersion} />

            {/* Optional enemy opening ghost overlay */}
            {showEnemyOpening && enemySteps.length > 1 && (
              <polyline
                points={enemyPolylinePoints}
                fill="none"
                stroke={RIFT_PALETTE.enemyGhostStroke}
                strokeOpacity={0.68}
                strokeWidth="2.6"
                vectorEffect="non-scaling-stroke"
                strokeDasharray="6 6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Halo & animated route stroke */}
            <polyline
              points={polylinePoints}
              fill="none"
              stroke={RIFT_PALETTE.routeHalo}
              strokeWidth="8"
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points={polylinePoints}
              fill="none"
              stroke={RIFT_PALETTE.routeStroke}
              strokeWidth="3.2"
              vectorEffect="non-scaling-stroke"
              strokeDasharray="10 8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="lg-route-flow"
              markerEnd={`url(#${arrowMarkerId})`}
            />
          </svg>

          {/* Accessible 40px Ward Targets */}
          {showWards &&
            wardSpots.map((ward, idx) => {
              const style = WARD_KIND_STYLE[ward.kind];
              const isSelected = selectedWard?.id === ward.id;
              const isControl = ward.kind === 'control';
              return (
                <button
                  key={ward.id}
                  type="button"
                  aria-label={`Ward spot: ${ward.label} (${ward.timing})`}
                  onClick={() => setSelectedWardId(ward.id)}
                  style={{
                    left: `${toMapPercent(ward.x)}%`,
                    top: `${toMapPercent(ward.y)}%`,
                  }}
                  className="group absolute z-10 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <span
                    style={{
                      borderColor: style.color,
                      backgroundColor: isSelected ? style.bg : 'rgba(9,12,20,0.9)',
                      color: isSelected ? '#ffffff' : style.color,
                    }}
                    className={`tabular-nums flex h-6 w-6 items-center justify-center border-2 text-[10px] font-extrabold transition motion-reduce:transition-none ${
                      isControl ? 'rounded-[6px] rotate-45' : 'rounded-full'
                    } ${isSelected ? 'scale-115 shadow-[0_0_12px_rgba(255,255,255,0.3)]' : 'group-hover:scale-110'}`}
                  >
                    <span className={isControl ? '-rotate-45' : undefined}>{idx + 1}</span>
                  </span>
                </button>
              );
            })}

          {/* Accessible 40px Camp Waypoints */}
          {steps.map((step) => {
            const isSelected = selectedStepOrder === step.order;
            return (
              <button
                key={`${route?.id ?? 'wards'}-${step.order}`}
                type="button"
                aria-label={`Step ${step.order}: ${step.campName} at ${step.targetTime}`}
                onClick={() => {
                  setSelectedStepOrder((prev) =>
                    prev === step.order ? null : step.order
                  );
                }}
                style={{
                  left: `${toMapPercent(step.x)}%`,
                  top: `${toMapPercent(step.y)}%`,
                }}
                className="group absolute z-20 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <span
                  className={`tabular-nums flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-bold transition motion-reduce:transition-none ${
                    isSelected
                      ? 'scale-110 border-white bg-white text-slate-950 shadow-[0_0_16px_rgba(255,255,255,0.45)]'
                      : 'border-white/85 bg-[#090c14]/90 text-white group-hover:scale-105'
                  }`}
                >
                  {step.order}
                </span>
              </button>
            );
          })}

          {/* Floating Map Control Pill */}
          <div className="absolute top-3 right-3 z-30 flex items-center gap-1 rounded-full border border-white/15 bg-[#0b0f12]/90 px-2 py-1 backdrop-blur-md">
            {enemySteps.length > 1 && (
              <button
                type="button"
                aria-pressed={showEnemyOpening}
                onClick={() => setShowEnemyOpening((v) => !v)}
                className={`m3-focus-ring rounded-full px-2.5 py-0.5 text-[11px] font-medium transition motion-reduce:transition-none ${
                  showEnemyOpening ? 'bg-[var(--bj-enemy)]/25 text-orange-200' : 'text-slate-300 hover:text-white'
                }`}
              >
                Enemy Ghost
              </button>
            )}
            <button
              type="button"
              aria-pressed={showWards}
              onClick={() => setShowWards((v) => !v)}
              className={`m3-focus-ring rounded-full px-2.5 py-0.5 text-[11px] font-medium transition motion-reduce:transition-none ${
                showWards ? 'bg-white/16 text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              {showWards ? 'Wards Visible' : 'Show Wards'}
            </button>
          </div>

          {activeStep && (
            <div className="absolute top-3 left-3 z-30 max-w-[70%] rounded-[12px] border border-white/15 bg-[#0b0f12]/92 px-3 py-2 text-[11px] backdrop-blur-md">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white">
                  {activeStep.order}. {activeStep.campName}
                </span>
                <div className="flex items-center gap-2">
                  <span className="tabular-nums font-mono text-[10px] text-emerald-300">
                    {activeStep.targetTime}
                  </span>
                  <button
                    type="button"
                    aria-label="Close step detail"
                    onClick={() => setSelectedStepOrder(null)}
                    className="rounded p-0.5 text-slate-400 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <p className="mt-0.5 text-slate-200">{activeStep.note}</p>
            </div>
          )}
        </div>

        {/* Route Sequence & Selected / Clickable Ward Detail */}
        <div className="flex min-w-0 flex-col justify-between gap-3 text-xs">
          <div>
            <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">
              {route ? route.label : 'Bot Lane Vision Targets'}
            </div>
            <p className="mt-1 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
              {route
                ? route.summary
                : 'Click a numbered ward pin on the map or list to inspect placement timing and flank coverage.'}
            </p>
            {steps.length > 0 && (
              <ol className="mt-3 divide-y divide-[var(--md-sys-color-outline-variant)]/45 border-t border-b border-[var(--md-sys-color-outline-variant)]/45">
                {steps.map((step) => {
                  const isSelected = selectedStepOrder === step.order;
                  return (
                    <li key={step.order}>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedStepOrder((prev) =>
                            prev === step.order ? null : step.order
                          )
                        }
                        className={`flex w-full items-start justify-between gap-3 px-2 py-2 text-left text-[11px] transition motion-reduce:transition-none ${
                          isSelected
                            ? 'bg-[var(--md-sys-color-secondary-container)]/50 text-[var(--md-sys-color-on-surface)]'
                            : 'hover:bg-[var(--md-sys-color-surface-container)]'
                        }`}
                      >
                        <div className="min-w-0">
                          <span className="tabular-nums mr-2 font-semibold text-[var(--md-sys-color-on-surface-variant)]">
                            {step.order}.
                          </span>
                          <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                            {step.campName}
                          </span>
                          <span className="ml-2 text-[var(--md-sys-color-on-surface-variant)]">
                            {step.note}
                          </span>
                        </div>
                        <span className="tabular-nums shrink-0 font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                          {step.targetTime}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}

            {steps.length === 0 && showWards && wardSpots.length > 0 && (
              <ol className="mt-3 space-y-1.5">
                {wardSpots.map((ward, idx) => {
                  const style = WARD_KIND_STYLE[ward.kind];
                  const isSelected = selectedWard?.id === ward.id;
                  return (
                    <li key={ward.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedWardId(ward.id)}
                        className={`flex w-full items-start gap-2.5 rounded-[12px] border px-3 py-2 text-left transition motion-reduce:transition-none ${
                          isSelected
                            ? 'border-[var(--md-sys-color-primary)]/50 bg-[var(--md-sys-color-secondary-container)]/40 text-[var(--md-sys-color-on-surface)]'
                            : 'border-[var(--md-sys-color-outline-variant)]/40 bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container)]'
                        }`}
                      >
                        <span
                          style={{
                            borderColor: style.color,
                            color: style.color,
                          }}
                          className={`tabular-nums mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border text-[10px] font-bold ${
                            ward.kind === 'control' ? 'rounded-[5px]' : 'rounded-full'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                              {ward.label}
                            </span>
                            <span
                              className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                              style={{ backgroundColor: style.bg, color: style.color }}
                            >
                              {style.label}
                            </span>
                          </span>
                          <span className="mt-0.5 block font-mono text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
                            {ward.timing}
                          </span>
                          <span className="mt-1 block text-[11px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
                            {ward.reason}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          {showWards && selectedWard && steps.length > 0 && (
            <div className="rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-lowest)] p-3.5 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                  {selectedWard.label}
                </span>
                <span className="font-medium text-[var(--md-sys-color-on-surface-variant)]">
                  {WARD_KIND_STYLE[selectedWard.kind].label} · {selectedWard.timing}
                </span>
              </div>
              <p className="mt-1 text-[var(--md-sys-color-on-surface-variant)]">
                {selectedWard.reason}
              </p>
            </div>
          )}

          {/* Compact Route Map Legend */}
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
            {steps.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-[var(--bj-ally)]" /> Route
              </span>
            )}
            {enemySteps.length > 1 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t border-dashed border-[var(--bj-enemy)]" /> Enemy Ghost
              </span>
            )}
            {showWards && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full border border-emerald-400" /> Vision Spot
              </span>
            )}
          </div>
        </div>
      </div>
    </M3Card>
  );
}

function ReplayRiftMap({
  patchVersion,
  durationSeconds,
  activeSecond,
  onChangeSecond,
  pathPoints,
  enemyPathPoints = [],
  markers,
  roleLabel = 'jungle',
}: ReplayModeProps) {
  const maxSeconds = Math.max(60, Math.round(durationSeconds));
  const minSeconds = Math.min(maxSeconds, (pathPoints[0]?.minute ?? 1) * 60);
  const [showPath, setShowPath] = useState(true);
  const [showEnemyGhost, setShowEnemyGhost] = useState(false);
  const [showCombat, setShowCombat] = useState(true);
  const [showWards, setShowWards] = useState(true);
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(
    (markers.find((m) => m.kind === 'pre_obj_death') ?? markers[0])?.id ?? null
  );

  const effectiveSecond = Math.min(Math.max(0, activeSecond), maxSeconds);
  const effectiveMinuteCutoff = Math.max(1, Math.floor(effectiveSecond / 60));

  const visiblePath = useMemo(
    () => pathPoints.filter((p) => p.minute <= effectiveMinuteCutoff),
    [pathPoints, effectiveMinuteCutoff]
  );

  const visibleEnemyPath = useMemo(
    () => enemyPathPoints.filter((p) => p.minute <= effectiveMinuteCutoff),
    [enemyPathPoints, effectiveMinuteCutoff]
  );

  const visibleMarkers = useMemo(
    () =>
      markers.filter((m) => {
        if (m.timestampSec > effectiveSecond) return false;
        if (!showWards && (m.kind === 'ward' || m.kind === 'control_ward')) {
          return false;
        }
        if (
          !showCombat &&
          (m.kind === 'kill' ||
            m.kind === 'death' ||
            m.kind === 'pre_obj_death' ||
            m.kind === 'assist')
        ) {
          return false;
        }
        return true;
      }),
    [markers, effectiveSecond, showWards, showCombat]
  );

  const selectedMarker =
    visibleMarkers.find((m) => m.id === selectedMarkerId) ??
    visibleMarkers[visibleMarkers.length - 1] ??
    null;

  const isJungleReplay = roleLabel === 'jungle';
  const playerPathGeom = useMemo(
    () => (isJungleReplay ? buildJunglePathGeometry(visiblePath) : { walkSegments: [], jumpLinks: [] }),
    [isJungleReplay, visiblePath]
  );
  const enemyPathGeom = useMemo(
    () =>
      isJungleReplay
        ? buildJunglePathGeometry(visibleEnemyPath)
        : { walkSegments: [], jumpLinks: [] },
    [isJungleReplay, visibleEnemyPath]
  );
  const currentPos = isJungleReplay ? (visiblePath[visiblePath.length - 1] ?? null) : null;
  const currentEnemyPos = isJungleReplay
    ? (visibleEnemyPath[visibleEnemyPath.length - 1] ?? null)
    : null;

  const replayHeading =
    roleLabel === 'bottom'
      ? 'Bot Lane Timeline Replay'
      : roleLabel === 'off_role'
        ? 'Match Timeline Replay'
        : 'Jungle Path & Timeline Replay';
  const enemyGhostLabel = 'Enemy Jungler Ghost';

  return (
    <M3Card variant="module" className="!p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m3-title-s text-[var(--md-sys-color-on-surface)]">
          {replayHeading} (0:00 – {formatClock(effectiveSecond)})
        </h3>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {isJungleReplay && (
            <button
              type="button"
              aria-pressed={showPath}
              onClick={() => setShowPath((v) => !v)}
              className={`m3-focus-ring rounded-full border px-2.5 py-0.5 font-medium transition motion-reduce:transition-none ${
                showPath
                  ? 'border-[var(--md-sys-color-primary)]/45 bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
                  : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)]'
              }`}
            >
              Path Trail
            </button>
          )}
          {isJungleReplay && enemyPathPoints.length > 1 && (
            <button
              type="button"
              aria-pressed={showEnemyGhost}
              onClick={() => setShowEnemyGhost((v) => !v)}
              className={`m3-focus-ring rounded-full border px-2.5 py-0.5 font-medium transition motion-reduce:transition-none ${
                showEnemyGhost
                  ? 'border-[var(--bj-enemy)]/50 bg-[var(--bj-enemy-fill)] text-[var(--md-sys-color-on-surface)]'
                  : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)]'
              }`}
            >
              {enemyGhostLabel}
            </button>
          )}
          <button
            type="button"
            aria-pressed={showCombat}
            onClick={() => setShowCombat((v) => !v)}
            className={`m3-focus-ring rounded-full border px-2.5 py-0.5 font-medium transition motion-reduce:transition-none ${
              showCombat
                ? 'border-[var(--md-sys-color-primary)]/45 bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
                : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)]'
            }`}
          >
            Kills/Deaths
          </button>
          <button
            type="button"
            aria-pressed={showWards}
            onClick={() => setShowWards((v) => !v)}
            className={`m3-focus-ring rounded-full border px-2.5 py-0.5 font-medium transition motion-reduce:transition-none ${
              showWards
                ? 'border-[var(--md-sys-color-primary)]/45 bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
                : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)]'
            }`}
          >
            Wards
          </button>
        </div>
      </div>

      {/* Synchronized Seconds-Granular Timeline Scrubber */}
      <div className="mb-4 flex items-center gap-3 rounded-[10px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-lowest)] px-3 py-2 text-xs">
        <span className="m3-body-s m3-muted">Timeline</span>
        <input
          type="range"
          aria-label="Timeline cursor seconds"
          min={Math.min(0, minSeconds)}
          max={maxSeconds}
          step={1}
          value={effectiveSecond}
          onChange={(e) => onChangeSecond(Number(e.target.value))}
          className="flex-1 accent-[var(--md-sys-color-primary)]"
        />
        <span className="tabular-nums font-mono text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
          {formatClock(effectiveSecond)} / {formatClock(maxSeconds)}
        </span>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(360px,420px)_minmax(0,1fr)] xl:grid-cols-[minmax(440px,520px)_minmax(0,1fr)]">
        <div className="relative isolate z-0 mx-auto aspect-square w-full max-w-[420px] min-w-0 overflow-hidden rounded-[16px] border border-white/10 bg-[#080b11] lg:max-w-none">
          <svg
            viewBox="0 0 1000 1000"
            role="img"
            aria-label={`Post-Game ${replayHeading}`}
            className="h-full w-full"
          >
            <OfficialRiftMapBase patchVersion={patchVersion} />

            {isJungleReplay &&
              showEnemyGhost &&
              enemyPathGeom.jumpLinks.map((jump, jIdx) => (
                <line
                  key={`enemy-jump-${jIdx}`}
                  x1={jump.from.x}
                  y1={jump.from.y}
                  x2={jump.to.x}
                  y2={jump.to.y}
                  stroke={RIFT_PALETTE.enemyGhostStroke}
                  strokeOpacity={0.22}
                  strokeWidth="1.4"
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="2 6"
                  strokeLinecap="round"
                />
              ))}

            {isJungleReplay &&
              showEnemyGhost &&
              enemyPathGeom.walkSegments.map((d, segIdx) => (
                <path
                  key={`enemy-seg-${segIdx}`}
                  d={d}
                  fill="none"
                  stroke={RIFT_PALETTE.enemyGhostStroke}
                  strokeOpacity={0.35 + ((segIdx + 1) / enemyPathGeom.walkSegments.length) * 0.45}
                  strokeWidth="2.4"
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="6 5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}

            {isJungleReplay && showEnemyGhost && currentEnemyPos && (
              <circle
                cx={currentEnemyPos.x}
                cy={currentEnemyPos.y}
                r="13"
                fill="rgba(251, 113, 133, 0.25)"
                stroke="#fb7185"
                strokeWidth="3"
              />
            )}

            {isJungleReplay &&
              showPath &&
              playerPathGeom.jumpLinks.map((jump, jIdx) => (
                <line
                  key={`player-jump-${jIdx}`}
                  x1={jump.from.x}
                  y1={jump.from.y}
                  x2={jump.to.x}
                  y2={jump.to.y}
                  stroke="#38bdf8"
                  strokeOpacity={0.28}
                  strokeWidth="1.6"
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray="3 6"
                  strokeLinecap="round"
                />
              ))}

            {isJungleReplay &&
              showPath &&
              playerPathGeom.walkSegments.map((d, segIdx) => {
                const segAlpha = 0.55 + ((segIdx + 1) / playerPathGeom.walkSegments.length) * 0.45;
                return (
                  <g key={`player-seg-${segIdx}`}>
                    <path
                      d={d}
                      fill="none"
                      stroke={RIFT_PALETTE.routeHalo}
                      strokeOpacity={segAlpha * 0.85}
                      strokeWidth="6.5"
                      vectorEffect="non-scaling-stroke"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke="#38bdf8"
                      strokeOpacity={segAlpha}
                      strokeWidth="3"
                      vectorEffect="non-scaling-stroke"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </g>
                );
              })}

            {isJungleReplay &&
              showPath &&
              visiblePath.map((pt, idx) => (
                <circle
                  key={`wp-${pt.minute}-${idx}`}
                  cx={pt.x}
                  cy={pt.y}
                  r="4"
                  fill="#0b1220"
                  stroke="#38bdf8"
                  strokeWidth="1.8"
                  opacity={idx === visiblePath.length - 1 ? 0 : 0.75}
                >
                  <title>{`Minute ${pt.minute}`}</title>
                </circle>
              ))}

            {isJungleReplay && showPath && currentPos && (
              <g>
                <circle
                  cx={currentPos.x}
                  cy={currentPos.y}
                  r="18"
                  fill="rgba(56, 189, 248, 0.22)"
                />
                <circle
                  cx={currentPos.x}
                  cy={currentPos.y}
                  r="9"
                  fill="#38bdf8"
                  stroke="#ffffff"
                  strokeWidth="3"
                />
              </g>
            )}
          </svg>

          {/* Accessible 40px Marker Targets */}
          {visibleMarkers.map((marker) => {
            const color = TIMELINE_MARKER_COLORS[marker.kind];
            const isSelected = selectedMarker?.id === marker.id;
            return (
              <button
                key={marker.id}
                type="button"
                aria-label={marker.label}
                onClick={() => {
                  setSelectedMarkerId(marker.id);
                  onChangeSecond(marker.timestampSec);
                }}
                style={{
                  left: `${toMapPercent(marker.x)}%`,
                  top: `${toMapPercent(marker.y)}%`,
                }}
                className="group absolute z-10 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <span
                  style={{
                    borderColor: color,
                    backgroundColor: 'rgba(9,12,20,0.9)',
                  }}
                  className={`flex h-5 w-5 items-center justify-center rounded-full border-2 transition motion-reduce:transition-none ${
                    marker.kind === 'pre_obj_death'
                      ? 'ring-2 ring-[var(--bj-danger)] ring-offset-1 ring-offset-transparent'
                      : ''
                  } ${isSelected ? 'scale-125' : 'group-hover:scale-110'}`}
                >
                  <TimelineMarkerGlyph kind={marker.kind} color={color} sizeClass="h-3 w-3" />
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-3 text-xs">
          <div className="rounded-[12px] border border-[var(--md-sys-color-outline-variant)]/55 bg-[var(--md-sys-color-surface-container-lowest)] p-3.5">
            <div className="m3-label-m uppercase tracking-wide text-[var(--md-sys-color-on-surface-variant)]">
              Selected Timeline Event
            </div>
            {selectedMarker ? (
              <div className="mt-1.5">
                <div className="font-semibold text-[var(--md-sys-color-on-surface)]">
                  {selectedMarker.label}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                  {selectedMarker.detail}
                </p>
              </div>
            ) : (
              <p className="mt-1 m3-body-s m3-muted">
                No events up to {formatClock(effectiveSecond)} — scrub forward to inspect later plays.
              </p>
            )}
          </div>

          <div className="hud-scroll max-h-[340px] divide-y divide-[var(--md-sys-color-outline-variant)]/40 overflow-y-auto border-t border-b border-[var(--md-sys-color-outline-variant)]/40">
            {visibleMarkers.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setSelectedMarkerId(m.id);
                  onChangeSecond(m.timestampSec);
                }}
                className={`flex w-full items-center justify-between gap-2 px-2 py-2 text-left text-xs transition motion-reduce:transition-none ${
                  selectedMarker?.id === m.id
                    ? 'bg-[var(--md-sys-color-secondary-container)]/50 text-[var(--md-sys-color-on-surface)]'
                    : 'text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container)]'
                }`}
              >
                <span className="min-w-0 truncate">{m.label}</span>
                <span className="tabular-nums shrink-0 font-mono text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                  {formatClock(m.timestampSec)}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-3 text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
            <span className="inline-flex items-center gap-1.5">
              <TimelineMarkerGlyph kind="kill" color={TIMELINE_MARKER_COLORS.kill} sizeClass="h-3 w-3" /> Kill
            </span>
            <span className="inline-flex items-center gap-1.5">
              <TimelineMarkerGlyph kind="death" color={TIMELINE_MARKER_COLORS.death} sizeClass="h-3 w-3" /> Death
            </span>
            <span className="inline-flex items-center gap-1.5">
              <TimelineMarkerGlyph kind="pre_obj_death" color={TIMELINE_MARKER_COLORS.pre_obj_death} sizeClass="h-3 w-3" /> Pre-Obj Death
            </span>
            <span className="inline-flex items-center gap-1.5">
              <TimelineMarkerGlyph kind="control_ward" color={TIMELINE_MARKER_COLORS.control_ward} sizeClass="h-3 w-3" /> Control Ward
            </span>
            <span className="inline-flex items-center gap-1.5">
              <TimelineMarkerGlyph kind="ward" color={TIMELINE_MARKER_COLORS.ward} sizeClass="h-3 w-3" /> Ward
            </span>
            <span className="inline-flex items-center gap-1.5">
              <TimelineMarkerGlyph kind="objective" color={TIMELINE_MARKER_COLORS.objective} sizeClass="h-3 w-3" /> Objective
            </span>
            {isJungleReplay && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-[var(--bj-ally)]" /> Jungle Path
              </span>
            )}
            {isJungleReplay && enemyPathPoints.length > 1 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t border-dashed border-[var(--bj-enemy)]" /> Enemy Ghost
              </span>
            )}
          </div>
        </div>
      </div>
    </M3Card>
  );
}
