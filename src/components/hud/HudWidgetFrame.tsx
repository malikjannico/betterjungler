import { useEffect, useRef } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import type { HudSafeZone, HudWidgetId } from '../../types/coaching';

export type HudSafeZoneRect = Omit<HudSafeZone, 'id' | 'label'>;

const DEFAULT_LOL_SAFE_ZONES: ReadonlyArray<HudSafeZone> = [
  { id: 'minimap', label: 'LoL Minimap Safe Zone', xPct: 85, yPct: 75, wPct: 15, hPct: 25 },
  { id: 'ability-bar', label: 'LoL Ability & Item Bar Safe Zone', xPct: 31, yPct: 86, wPct: 38, hPct: 14 },
  { id: 'scoreboard', label: 'LoL Scoreboard / FPS Safe Zone', xPct: 78, yPct: 0, wPct: 22, hPct: 6 },
  { id: 'chat', label: 'LoL Chat Safe Zone', xPct: 0, yPct: 70, wPct: 22, hPct: 24 },
];

export function detectSafeZoneCollision(
  xPct: number,
  yPct: number,
  widthPx: number,
  heightPx: number,
  viewportW: number,
  viewportH: number,
  customSafeZones?: HudSafeZone[]
): boolean {
  const wPct = Math.max(4, (widthPx / Math.max(640, viewportW)) * 100);
  const hPct = Math.max(4, (heightPx / Math.max(360, viewportH)) * 100);
  const r1 = { left: xPct, right: xPct + wPct, top: yPct, bottom: yPct + hPct };
  const zones =
    customSafeZones && customSafeZones.length > 0
      ? [...DEFAULT_LOL_SAFE_ZONES, ...customSafeZones]
      : DEFAULT_LOL_SAFE_ZONES;
  return zones.some((rect) => {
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
            ? 'pointer-events-auto cursor-grab active:cursor-grabbing ring-2 ring-[var(--hud-state-danger)] shadow-[0_0_24px_var(--hud-glow-danger)] focus:outline-none focus:ring-2 focus:ring-[var(--hud-text-1)]'
            : 'pointer-events-auto cursor-grab active:cursor-grabbing ring-1 ring-[var(--hud-state-caution)] shadow-[0_0_24px_var(--hud-glow-caution)] focus:outline-none focus:ring-2 focus:ring-[var(--hud-state-caution)]'
          : 'pointer-events-none'
      } ${className}`}
    >
      {children}
      {isEditMode && collidesSafeZone && (
        <div
          role="status"
          className="mt-1 inline-flex items-center rounded bg-[var(--hud-state-danger)] px-1.5 py-0.5 text-xs font-bold text-[var(--hud-on-badge-dark)]"
        >
          Overlaps League UI zone
        </div>
      )}
    </div>
  );
}
