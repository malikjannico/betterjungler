import { useEffect, useRef } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import type { HudWidgetId } from '../../types/coaching';

export interface HudSafeZoneRect {
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
}

const LOL_SAFE_ZONES: ReadonlyArray<{ id: string; rect: HudSafeZoneRect }> = [
  { id: 'minimap', rect: { xPct: 84, yPct: 78, wPct: 16, hPct: 22 } },
  { id: 'ability-bar', rect: { xPct: 32, yPct: 86, wPct: 36, hPct: 14 } },
  { id: 'scoreboard', rect: { xPct: 82, yPct: 0, wPct: 18, hPct: 6 } },
  { id: 'chat', rect: { xPct: 0, yPct: 72, wPct: 20, hPct: 22 } },
];

export function detectSafeZoneCollision(
  xPct: number,
  yPct: number,
  widthPx: number,
  heightPx: number,
  viewportW: number,
  viewportH: number
): boolean {
  const wPct = Math.max(4, (widthPx / Math.max(640, viewportW)) * 100);
  const hPct = Math.max(4, (heightPx / Math.max(360, viewportH)) * 100);
  const r1 = { left: xPct, right: xPct + wPct, top: yPct, bottom: yPct + hPct };
  return LOL_SAFE_ZONES.some(({ rect }) => {
    const r2 = {
      left: rect.xPct,
      right: rect.xPct + rect.wPct,
      top: rect.yPct,
      bottom: rect.yPct + rect.hPct,
    };
    return !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
  });
}

export function snapPctTo8PxGrid(
  rawPct: number,
  viewportPx: number,
  stepPx = 8
): number {
  const safeVp = Math.max(360, viewportPx);
  const rawPx = (rawPct / 100) * safeVp;
  const snappedPx = Math.round(rawPx / stepPx) * stepPx;
  return Math.round(((snappedPx / safeVp) * 100) * 100) / 100;
}

interface HudWidgetFrameProps {
  id: HudWidgetId;
  label: string;
  testId: string;
  xPct: number;
  yPct: number;
  scaleFactor: number;
  isEditMode: boolean;
  collidesSafeZone?: boolean;
  className?: string;
  registerNode?: (id: HudWidgetId, el: HTMLDivElement | null) => void;
  onMeasure?: (id: HudWidgetId, rect: { width: number; height: number }) => void;
  onPointerDown?: (id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) => void;
  onKeyDown?: (id: HudWidgetId, e: ReactKeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

/**
 * Corner-anchored, ResizeObserver-measured HUD widget shell with 8px snap alignment,
 * League safe-zone collision feedback, and WCAG 2.2 AA group semantics.
 */
export function HudWidgetFrame({
  id,
  label,
  testId,
  xPct,
  yPct,
  scaleFactor,
  isEditMode,
  collidesSafeZone = false,
  className = '',
  registerNode,
  onMeasure,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  children,
}: HudWidgetFrameProps) {
  const localRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = localRef.current;
    if (!el || !onMeasure || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      onMeasure(id, {
        width: entry.contentRect.width * scaleFactor,
        height: entry.contentRect.height * scaleFactor,
      });
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [id, onMeasure, scaleFactor]);

  const originX = xPct >= 55 ? 'right' : 'left';
  const originY = yPct >= 60 ? 'bottom' : 'top';
  const style: CSSProperties = {
    left: `${xPct}%`,
    top: `${yPct}%`,
    transform: `scale(${scaleFactor})`,
    transformOrigin: `${originY} ${originX}`,
  };

  return (
    <div
      ref={(el) => {
        localRef.current = el;
        registerNode?.(id, el);
      }}
      role="group"
      aria-label={label}
      tabIndex={isEditMode ? 0 : undefined}
      data-testid={testId}
      data-safe-zone-collision={collidesSafeZone ? 'true' : 'false'}
      onKeyDown={(e) => onKeyDown?.(id, e)}
      onPointerDown={(e) => onPointerDown?.(id, e)}
      onPointerMove={(e) => onPointerMove?.(id, e)}
      onPointerUp={(e) => onPointerUp?.(id, e)}
      onPointerCancel={(e) => onPointerCancel?.(id, e)}
      style={style}
      className={`fixed z-20 ${
        isEditMode
          ? collidesSafeZone
            ? 'pointer-events-auto cursor-grab active:cursor-grabbing ring-2 ring-[var(--hud-state-danger,#f87171)] shadow-[0_0_24px_rgba(248,113,113,0.28)] focus:outline-none focus:ring-2 focus:ring-white'
            : 'pointer-events-auto cursor-grab active:cursor-grabbing ring-1 ring-[var(--hud-state-caution,#fbbf24)]/80 shadow-[0_0_24px_rgba(251,191,36,0.22)] focus:outline-none focus:ring-2 focus:ring-[var(--hud-state-caution,#fbbf24)]'
          : 'pointer-events-none'
      } ${className}`}
    >
      {children}
      {isEditMode && collidesSafeZone && (
        <div
          role="status"
          className="mt-1 inline-flex items-center rounded bg-[var(--hud-state-danger,#f87171)]/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-950"
        >
          Overlaps League UI zone
        </div>
      )}
    </div>
  );
}
