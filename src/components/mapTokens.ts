import type { TimelineMarkerKind, WardSpot } from '../types/coaching';

export const RIFT_PALETTE = {
  routeStroke: 'var(--hud-text-1, #f8fafc)',
  routeHalo: 'rgba(6, 9, 15, 0.78)',
  enemyGhostStroke: 'var(--bj-enemy, #fb923c)',
} as const;

export const WARD_KIND_STYLE: Record<
  WardSpot['kind'],
  { color: string; bg: string; label: string }
> = {
  control: {
    color: 'var(--bj-danger, #ff8a80)',
    bg: 'rgba(244, 114, 182, 0.2)',
    label: 'Control Ward',
  },
  deep: {
    color: 'var(--bj-warning, #fbbf24)',
    bg: 'rgba(251, 191, 36, 0.2)',
    label: 'Deep Ward',
  },
  stealth: {
    color: 'var(--bj-positive, #5fd8c5)',
    bg: 'rgba(52, 211, 153, 0.2)',
    label: 'Stealth Ward',
  },
};

export const TIMELINE_MARKER_COLORS: Record<TimelineMarkerKind, string> = {
  kill: 'var(--bj-positive, #5fd8c5)',
  pre_obj_death: 'var(--bj-danger, #ff8a80)',
  death: 'var(--bj-enemy, #fb923c)',
  assist: 'var(--md-sys-color-tertiary, #a7cce0)',
  control_ward: 'var(--bj-warning, #fbbf24)',
  ward: 'var(--bj-ally, #38bdf8)',
  objective: 'var(--bj-ally, #38bdf8)',
};

export function toMapPercent(coord: number): number {
  return Math.max(2, Math.min(98, (coord / 1000) * 100));
}
