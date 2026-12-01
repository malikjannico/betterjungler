import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { Bookmark, GripVertical, Lock, RotateCcw } from 'lucide-react';
import {
  HUD_LAYOUT_PRESETS,
  deriveHudCards,
  type HudCardModel,
  type ObjectiveBadgeKind,
} from '../../domain/hudModel';
import type { SkillOrderAdvice } from '../../domain/skillOrderEngine';
import type { AdcWinConditionPlan } from '../../domain/adc/types';
import { getItemIconUrl } from '../../services/ddragonService';
import { DEFAULT_HUD_WIDGETS } from '../../services/tauriBridge';
import type {
  AdaptiveBuildPlan,
  HudLayoutPreset,
  HudSafeZone,
  HudScalePercent,
  HudWidgetId,
  HudWidgetMap,
  JungleRoute,
  LeagueHudConfig,
  LiveBookmarkEvent,
  MacroCue,
  MinimapSide,
  ObjectiveWindow,
  SmiteTierStatus,
  WinConditionPlan,
} from '../../types/coaching';
import type { GamePhase } from '../../types/riot';
import { HudCard } from './HudCard';
import {
  buildAdaptiveLoLSafeZones,
  detectSafeZoneCollision,
  HudWidgetFrame,
  snapPctTo8PxGrid,
} from './HudWidgetFrame';

export const HUD_WIDGET_META: ReadonlyArray<{ id: HudWidgetId; label: string; previewHint: string }> = [
  { id: 'objectives', label: 'Objectives', previewHint: 'DRG 1:42 · GRB 2:10' },
  { id: 'build', label: 'Next Item', previewHint: 'Next Core Item · −350g' },
  { id: 'cs', label: 'CS / min', previewHint: '7.4 / 7.2 CS/min (+0.2)' },
  { id: 'skillOrder', label: 'Skill Order', previewHint: 'LEVEL Q NOW · R > Q > E > W' },
  { id: 'gamePlan', label: 'Lv2 & Spikes', previewHint: 'Phase Plan · Spike' },
  { id: 'cue', label: 'Macro Cue', previewHint: 'Dragon Vision Window (45s)' },
];

interface HudOverlayCanvasProps {
  phase: GamePhase;
  gameTime: number;
  objectives: ObjectiveWindow[];
  buildPlan: AdaptiveBuildPlan | null;
  topCue: MacroCue | null;
  openingRoute?: JungleRoute | null;
  patchVersion?: string;
  hotkey: string;
  scalePercent?: HudScalePercent;
  opacity?: number;
  clickThrough?: boolean;
  hudLocked?: boolean;
  hudWidgets?: HudWidgetMap;
  activeRole?: 'jungle' | 'bottom' | 'off_role';
  isOffRole?: boolean;
  creepScore?: number;
  currentGold?: number;
  targetCsPerMin?: number;
  targetDivisionLabel?: string;
  skillOrder?: SkillOrderAdvice | null;
  winPlan?: WinConditionPlan | null;
  adcWinPlan?: AdcWinConditionPlan | null;
  smiteStatus?: SmiteTierStatus | null;
  focusGoalTitle?: string | null;
  focusGoalHitsStreak?: number;
  hudFocusFadeStreak?: number;
  hudCaptionsEnabled?: boolean;
  liveCaption?: string | null;
  customSafeZones?: HudSafeZone[];
  leagueHudConfig?: LeagueHudConfig | null;
  minimapSide?: MinimapSide;
  showAdaptiveBuilds?: boolean;
  riotStrictHudMode?: boolean;
  bookmarkToast?: LiveBookmarkEvent | null;
  precomputedModel?: HudCardModel | null;
  hudLayoutPreset?: HudLayoutPreset;
  onSaveWidgets?: (widgets: HudWidgetMap) => void;
  onResetWidgets?: () => void;
  onLockHud?: () => void;
  onExpand: () => void;
}

const CONDENSED_NUMERAL_STYLE: CSSProperties = {
  fontVariationSettings: "'wdth' 88, 'GRAD' 30",
};

function ObjectiveBroadcastBadge({
  kind,
  urgencyPct = 0,
  isLive = false,
}: {
  kind: ObjectiveBadgeKind;
  urgencyPct?: number;
  isLive?: boolean;
}) {
  const tone =
    kind === 'scuttle'
      ? 'border-[var(--hud-state-ally)] bg-[var(--hud-badge-ally-bg)] text-[var(--hud-state-ally)]'
      : kind === 'grubs' || kind === 'herald'
        ? 'border-[var(--hud-state-caution)] bg-[var(--hud-badge-caution-bg)] text-[var(--hud-state-caution)]'
        : kind === 'baron'
          ? 'border-[var(--hud-state-enemy)] bg-[var(--hud-badge-enemy-bg)] text-[var(--hud-state-enemy)]'
          : kind === 'objective'
            ? 'border-[var(--hud-plate-border)] bg-[var(--hud-surface-pill)] text-[var(--hud-text-2)]'
            : 'border-[var(--hud-state-ready)] bg-[var(--hud-badge-live-bg)] text-[var(--hud-state-ready)]';

  const clampedUrgency = Math.max(0, Math.min(100, urgencyPct));
  const radius = 12;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedUrgency / 100);
  const ringStroke = isLive
    ? 'var(--hud-state-ready)'
    : clampedUrgency >= 70
      ? 'var(--hud-state-caution)'
      : 'var(--hud-accent)';

  return (
    <span
      aria-hidden="true"
      className="relative flex h-7 w-7 shrink-0 items-center justify-center"
    >
      <svg
        viewBox="0 0 28 28"
        className="pointer-events-none absolute inset-0 h-7 w-7 -rotate-90"
      >
        <circle
          cx="14"
          cy="14"
          r={radius}
          fill="none"
          stroke="var(--hud-ring-track)"
          strokeWidth="2"
        />
        <circle
          cx="14"
          cy="14"
          r={radius}
          fill="none"
          stroke={ringStroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <span className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${tone}`}>
        {kind === 'scuttle' ? (
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-current">
            <ellipse cx="8" cy="8.5" rx="4.5" ry="3.2" />
            <path
              d="M2.5 5.5L5 7.5M13.5 5.5L11 7.5M3 11L5.5 9.5M13 11L10.5 9.5"
              stroke="currentColor"
              strokeWidth="1.4"
            />
          </svg>
        ) : kind === 'baron' ? (
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-current">
            <path d="M8 2L13 6L11 14H5L3 6L8 2Z" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-current">
            <path d="M8 2L13.5 8L8 14L2.5 8L8 2Z" />
          </svg>
        )}
      </span>
    </span>
  );
}

const PRESET_LABELS: ReadonlyArray<{ id: HudLayoutPreset; label: string }> = [
  { id: 'minimap_cluster', label: 'Minimap Cluster' },
  { id: 'left_stack', label: 'Left Stack' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'focus', label: 'Focus' },
  { id: 'glance', label: 'Glance (3-Num)' },
];

function SampleBadge() {
  return (
    <span className="rounded bg-[var(--hud-badge-caution-bg)] px-1.5 py-0.5 text-xs font-bold uppercase tracking-wider text-[var(--hud-state-caution)] ring-1 ring-[var(--hud-state-caution)]">
      SAMPLE
    </span>
  );
}

/**
 * Isolated multi-widget transparent overlay stage (`hud.html` & browser preview).
 * When locked, every surface is strictly `pointer-events-none` click-through.
 * When unlocked, users can drag or arrow-nudge each widget independently across the screen.
 */
export function HudOverlayCanvas({
  phase,
  gameTime,
  objectives,
  buildPlan,
  topCue,
  openingRoute = null,
  patchVersion = '16.23.1',
  hotkey,
  scalePercent = 100,
  opacity = 85,
  clickThrough = true,
  hudLocked = true,
  hudWidgets = DEFAULT_HUD_WIDGETS,
  activeRole,
  isOffRole,
  creepScore,
  currentGold,
  targetCsPerMin,
  targetDivisionLabel,
  skillOrder,
  winPlan,
  adcWinPlan,
  smiteStatus,
  focusGoalTitle = null,
  focusGoalHitsStreak = 0,
  hudFocusFadeStreak = 3,
  hudCaptionsEnabled = true,
  liveCaption = null,
  customSafeZones = [],
  leagueHudConfig = null,
  minimapSide = 'right',
  showAdaptiveBuilds = true,
  riotStrictHudMode = false,
  bookmarkToast = null,
  precomputedModel = null,
  hudLayoutPreset = 'minimap_cluster',
  onSaveWidgets,
  onResetWidgets,
  onLockHud,
  onExpand,
}: HudOverlayCanvasProps) {
  const effectiveLocked = hudLocked && clickThrough;
  const isEditMode = !effectiveLocked;
  const scaleFactor = scalePercent / 100;
  const isLiveMatch = phase === 'in_game';

  const model =
    precomputedModel ??
    deriveHudCards({
      phase,
      gameTime,
      objectives,
      buildPlan,
      topCue,
      openingRoute,
      hotkey,
      activeRole,
      isOffRole,
      creepScore,
      currentGold,
      targetCsPerMin,
      targetDivisionLabel,
      skillOrder,
      winPlan,
      adcWinPlan,
      smiteStatus,
      focusGoalTitle,
      focusGoalHitsStreak,
      hudFocusFadeStreak,
      showAdaptiveBuilds,
      riotStrictHudMode,
    });

  const [dragState, setDragState] = useState<{
    id: HudWidgetId;
    startClientX: number;
    startClientY: number;
    origXPct: number;
    origYPct: number;
    curXPct: number;
    curYPct: number;
  } | null>(null);
  const dragRef = useRef<typeof dragState>(null);
  const [nudgedWidgets, setNudgedWidgets] = useState<HudWidgetMap | null>(null);
  const nudgedWidgetsRef = useRef<HudWidgetMap | null>(null);
  const nudgeSaveTimerRef = useRef<number | null>(null);
  const effectiveWidgets = nudgedWidgets ?? hudWidgets;
  const widgetsRef = useRef(effectiveWidgets);
  widgetsRef.current = effectiveWidgets;
  const widgetNodeRefs = useRef<Partial<Record<HudWidgetId, HTMLDivElement | null>>>({});
  const widgetRectsRef = useRef<Partial<Record<HudWidgetId, { width: number; height: number }>>>({});
  const [viewportSize, setViewportSize] = useState(() => ({
    w: typeof window !== 'undefined' ? Math.max(640, window.innerWidth || 1920) : 1920,
    h: typeof window !== 'undefined' ? Math.max(360, window.innerHeight || 1080) : 1080,
  }));

  useEffect(() => {
    setNudgedWidgets(null);
    nudgedWidgetsRef.current = null;
  }, [hudWidgets]);

  useEffect(() => {
    return () => {
      if (nudgeSaveTimerRef.current !== null) {
        window.clearTimeout(nudgeSaveTimerRef.current);
      }
    };
  }, []);

  const flushPendingNudgeSave = useCallback((): boolean => {
    if (nudgeSaveTimerRef.current !== null) {
      window.clearTimeout(nudgeSaveTimerRef.current);
      nudgeSaveTimerRef.current = null;
    }
    const pending = nudgedWidgetsRef.current;
    if (pending) {
      nudgedWidgetsRef.current = null;
      setNudgedWidgets(null);
      onSaveWidgets?.(pending);
      return true;
    }
    return false;
  }, [onSaveWidgets]);

  const registerWidgetNode = useCallback((id: HudWidgetId, el: HTMLDivElement | null) => {
    widgetNodeRefs.current[id] = el;
  }, []);

  const handleWidgetMeasure = useCallback(
    (id: HudWidgetId, rect: { width: number; height: number }) => {
      widgetRectsRef.current[id] = rect;
    },
    []
  );

  const getMeasuredWidgetSize = useCallback(
    (id: HudWidgetId): { width: number; height: number } => {
      const domRect = widgetNodeRefs.current[id]?.getBoundingClientRect();
      if (domRect && domRect.width > 0 && domRect.height > 0) {
        return { width: domRect.width, height: domRect.height };
      }
      const observed = widgetRectsRef.current[id];
      if (observed && observed.width > 0 && observed.height > 0) {
        return observed;
      }
      return { width: 240 * scaleFactor, height: 80 * scaleFactor };
    },
    [scaleFactor]
  );

  const clampPctForWidget = useCallback(
    (id: HudWidgetId, rawX: number, rawY: number): { xPct: number; yPct: number } => {
      const vw = viewportSize.w;
      const vh = viewportSize.h;
      const rect = getMeasuredWidgetSize(id);
      const maxXPct =
        rect.width > 0 ? Math.min(92, Math.max(0, ((vw - rect.width) / vw) * 100)) : 92;
      const maxYPct =
        rect.height > 0 ? Math.min(92, Math.max(0, ((vh - rect.height) / vh) * 100)) : 92;
      return {
        xPct: Math.max(0, Math.min(maxXPct, Math.round(rawX * 100) / 100)),
        yPct: Math.max(0, Math.min(maxYPct, Math.round(rawY * 100) / 100)),
      };
    },
    [getMeasuredWidgetSize, viewportSize]
  );

  // Track viewport resize transiently without overwriting saved normalized widget positions
  useEffect(() => {
    function handleResize() {
      setViewportSize({
        w: Math.max(640, window.innerWidth || 1920),
        h: Math.max(360, window.innerHeight || 1080),
      });
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  function computeDraggedPct(
    active: NonNullable<typeof dragState>,
    clientX: number,
    clientY: number
  ): { curXPct: number; curYPct: number } {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return { curXPct: active.curXPct, curYPct: active.curYPct };
    }
    const vw = Math.max(640, window.innerWidth || 1920);
    const vh = Math.max(360, window.innerHeight || 1080);
    const dxPct = ((clientX - active.startClientX) / vw) * 100;
    const dyPct = ((clientY - active.startClientY) / vh) * 100;
    const { xPct, yPct } = clampPctForWidget(
      active.id,
      active.origXPct + dxPct,
      active.origYPct + dyPct
    );
    return { curXPct: xPct, curYPct: yPct };
  }

  function beginWidgetDrag(id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) {
    if (!isEditMode || e.button !== 0) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const cur = widgetsRef.current[id];
    const initial = {
      id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origXPct: cur.xPct,
      origYPct: cur.yPct,
      curXPct: cur.xPct,
      curYPct: cur.yPct,
    };
    dragRef.current = initial;
    setDragState(initial);
  }

  function moveWidgetDrag(id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) {
    const active = dragRef.current;
    if (!active || active.id !== id) return;
    const { curXPct, curYPct } = computeDraggedPct(active, e.clientX, e.clientY);
    const updated = { ...active, curXPct, curYPct };
    dragRef.current = updated;
    setDragState(updated);
  }

  function endWidgetDrag(id: HudWidgetId, e: ReactPointerEvent<HTMLDivElement>) {
    const active = dragRef.current;
    if (!active || active.id !== id) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const raw = computeDraggedPct(active, e.clientX, e.clientY);
    const vw = Math.max(640, window.innerWidth || 1920);
    const vh = Math.max(360, window.innerHeight || 1080);
    const snapped = clampPctForWidget(
      id,
      snapPctTo8PxGrid(raw.curXPct, vw),
      snapPctTo8PxGrid(raw.curYPct, vh)
    );
    const next: HudWidgetMap = {
      ...widgetsRef.current,
      [id]: {
        ...widgetsRef.current[id],
        xPct: snapped.xPct,
        yPct: snapped.yPct,
      },
    };
    dragRef.current = null;
    setDragState(null);
    onSaveWidgets?.(next);
  }

  function handleWidgetKeyDown(id: HudWidgetId, e: ReactKeyboardEvent<HTMLDivElement>) {
    if (!isEditMode) return;
    const step = e.shiftKey ? 0.25 : 1;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else return;
    e.preventDefault();
    const cur = widgetsRef.current[id];
    const clamped = clampPctForWidget(id, cur.xPct + dx, cur.yPct + dy);
    const nextMap: HudWidgetMap = {
      ...widgetsRef.current,
      [id]: { ...cur, ...clamped },
    };
    widgetsRef.current = nextMap;
    nudgedWidgetsRef.current = nextMap;
    setNudgedWidgets(nextMap);
    if (nudgeSaveTimerRef.current !== null) {
      window.clearTimeout(nudgeSaveTimerRef.current);
    }
    nudgeSaveTimerRef.current = window.setTimeout(() => {
      nudgeSaveTimerRef.current = null;
      const pending = nudgedWidgetsRef.current;
      if (pending) {
        nudgedWidgetsRef.current = null;
        setNudgedWidgets(null);
        onSaveWidgets?.(pending);
      }
    }, 250);
  }

  const handleLockClick = useCallback(() => {
    const active = dragRef.current;
    if (active) {
      const id = active.id;
      const next: HudWidgetMap = {
        ...widgetsRef.current,
        [id]: {
          ...widgetsRef.current[id],
          xPct: active.curXPct,
          yPct: active.curYPct,
        },
      };
      dragRef.current = null;
      setDragState(null);
      if (nudgeSaveTimerRef.current !== null) {
        window.clearTimeout(nudgeSaveTimerRef.current);
        nudgeSaveTimerRef.current = null;
      }
      nudgedWidgetsRef.current = null;
      setNudgedWidgets(null);
      onSaveWidgets?.(next);
    } else {
      flushPendingNudgeSave();
    }
    onLockHud?.();
  }, [flushPendingNudgeSave, onLockHud, onSaveWidgets]);

  useEffect(() => {
    if (!isEditMode) return;
    function onGlobalKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleLockClick();
      }
    }
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [isEditMode, handleLockClick]);

  function toggleWidgetEnabled(id: HudWidgetId) {
    if (nudgeSaveTimerRef.current !== null) {
      window.clearTimeout(nudgeSaveTimerRef.current);
      nudgeSaveTimerRef.current = null;
    }
    nudgedWidgetsRef.current = null;
    setNudgedWidgets(null);
    const next: HudWidgetMap = {
      ...effectiveWidgets,
      [id]: {
        ...effectiveWidgets[id],
        enabled: !effectiveWidgets[id].enabled,
      },
    };
    onSaveWidgets?.(next);
  }

  function applyPreset(preset: HudLayoutPreset) {
    if (nudgeSaveTimerRef.current !== null) {
      window.clearTimeout(nudgeSaveTimerRef.current);
      nudgeSaveTimerRef.current = null;
    }
    nudgedWidgetsRef.current = null;
    setNudgedWidgets(null);
    onSaveWidgets?.(HUD_LAYOUT_PRESETS[preset]);
  }

  function widgetPosCoords(id: HudWidgetId): { xPct: number; yPct: number } {
    if (dragState?.id === id) {
      return { xPct: dragState.curXPct, yPct: dragState.curYPct };
    }
    return clampPctForWidget(id, effectiveWidgets[id].xPct, effectiveWidgets[id].yPct);
  }

  function widgetCollidesSafeZone(id: HudWidgetId, pos: { xPct: number; yPct: number }): boolean {
    if (!isEditMode) return false;
    const size = getMeasuredWidgetSize(id);
    return detectSafeZoneCollision(
      pos.xPct,
      pos.yPct,
      size.width,
      size.height,
      viewportSize.w,
      viewportSize.h,
      customSafeZones,
      leagueHudConfig,
      minimapSide
    );
  }

  function framePropsFor(id: HudWidgetId, label: string, testId: string, className: string) {
    const pos = widgetPosCoords(id);
    return {
      id,
      label,
      testId,
      xPct: pos.xPct,
      yPct: pos.yPct,
      scaleFactor,
      isEditMode,
      collidesSafeZone: widgetCollidesSafeZone(id, pos),
      className,
      registerNode: registerWidgetNode,
      onMeasure: handleWidgetMeasure,
      onPointerDown: beginWidgetDrag,
      onPointerMove: moveWidgetDrag,
      onPointerUp: endWidgetDrag,
      onPointerCancel: endWidgetDrag,
      onKeyDown: handleWidgetKeyDown,
    };
  }

  // Single-layer opacity applied strictly via --hud-alpha on .hud-card backgrounds
  const hudRootAlphaStyle = {
    '--hud-alpha': String(Math.max(0.7, Math.min(1, opacity / 100))),
  } as CSSProperties;

  const objCard = model.objectiveCard;
  const routeCard = model.routeCard;
  const buyCard = model.buyCard;
  const csCard = model.csCard;
  const skillCard = model.skillOrderCard;
  const gamePlanCard = model.gamePlanCard;
  const cueCard = model.cueCard;
  const offRoleFundamentals = model.offRoleFundamentals;

  const isOffRoleMode = model.statusChip.activeRole === 'off_role';
  const isGlanceLive = hudLayoutPreset === 'glance' && !isEditMode && isLiveMatch && !isOffRoleMode;
  const adaptiveSafeZones = buildAdaptiveLoLSafeZones(leagueHudConfig, minimapSide);
  const showObjectives =
    !isGlanceLive &&
    effectiveWidgets.objectives.enabled &&
    (Boolean(objCard || routeCard || offRoleFundamentals) || isEditMode);
  const showBuild =
    !isGlanceLive &&
    effectiveWidgets.build.enabled &&
    showAdaptiveBuilds &&
    !isOffRoleMode &&
    (Boolean(buyCard) || isEditMode);
  const showCs =
    !isGlanceLive &&
    effectiveWidgets.cs.enabled &&
    !isOffRoleMode &&
    (Boolean(csCard) || isEditMode);
  const showSkill =
    !isGlanceLive &&
    effectiveWidgets.skillOrder.enabled &&
    !isOffRoleMode &&
    (Boolean(skillCard) || isEditMode);
  const showGamePlan =
    !isGlanceLive &&
    effectiveWidgets.gamePlan.enabled &&
    !isOffRoleMode &&
    (Boolean(gamePlanCard || model.focusGoalTitle) || isEditMode);
  const showCue =
    !isGlanceLive &&
    effectiveWidgets.cue.enabled &&
    !isOffRoleMode &&
    (Boolean(cueCard) || isEditMode);

  const anyWidgetVisible =
    isGlanceLive || showObjectives || showBuild || showCs || showSkill || showGamePlan || showCue || isEditMode;

  return (
    <div
      data-testid="compact-hud-bar"
      data-scale={scalePercent}
      data-locked={effectiveLocked ? 'true' : 'false'}
      style={hudRootAlphaStyle}
      className="fixed inset-0 bg-transparent pointer-events-none select-none overflow-hidden"
    >
      {/* League Safe-Zone Guide overlays shown strictly during HUD Edit Mode */}
      {isEditMode && (
        <div aria-hidden="true" data-testid="hud-safe-zone-guides" className="pointer-events-none fixed inset-0 z-10">
          {adaptiveSafeZones.map((zone) => (
            <div
              key={zone.id}
              style={{
                left: `${zone.xPct}%`,
                top: `${zone.yPct}%`,
                width: `${zone.wPct}%`,
                height: `${zone.hPct}%`,
              }}
              className="fixed flex items-center justify-center rounded border border-dashed border-[var(--hud-state-ally)] bg-[var(--hud-badge-ally-bg)] px-1 text-center text-xs font-semibold uppercase tracking-wider text-[var(--hud-text-2)]"
            >
              {zone.label}
            </div>
          ))}
        </div>
      )}

      {/* Floating Layout Editor Toolbar (only visible when HUD is unlocked for dragging) */}
      {isEditMode && (
        <div className="pointer-events-auto fixed top-3 left-1/2 z-50 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border border-[var(--hud-state-caution)] bg-[var(--hud-plate-opaque)] px-3 py-2 text-xs text-[var(--hud-text-1)] shadow-2xl">
          <span className="font-semibold text-[var(--hud-state-caution)]">
            HUD Layout Edit — Drag or select &amp; use Arrow keys (Shift = fine, Esc = Lock)
          </span>
          <div className="flex flex-wrap items-center gap-1 border-l border-[var(--hud-border-subtle)] pl-2">
            {PRESET_LABELS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset.id)}
                className="min-h-6 rounded-md border border-[var(--hud-accent)] bg-[var(--hud-accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--hud-accent)] hover:opacity-90"
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1 border-l border-[var(--hud-border-subtle)] pl-2">
            {HUD_WIDGET_META.map((meta) => {
              const active = effectiveWidgets[meta.id].enabled;
              return (
                <button
                  key={meta.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleWidgetEnabled(meta.id)}
                  className={`min-h-6 rounded-md border px-2 py-0.5 text-xs font-semibold transition ${
                    active
                      ? 'border-[var(--hud-state-ready)] bg-[var(--hud-badge-live-bg)] text-[var(--hud-state-ready)]'
                      : 'border-[var(--hud-border-subtle)] bg-[var(--hud-surface-pill)] text-[var(--hud-text-2)]'
                  }`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
          {onResetWidgets && (
            <button
              type="button"
              onClick={onResetWidgets}
              className="flex min-h-6 items-center gap-1 rounded-md border border-[var(--hud-border-subtle)] bg-[var(--hud-surface-pill)] px-2 py-1 text-xs font-semibold text-[var(--hud-text-1)] hover:opacity-90"
            >
              <RotateCcw className="h-3 w-3" /> Reset Layout
            </button>
          )}
          {onLockHud && (
            <button
              type="button"
              onClick={handleLockClick}
              className="flex min-h-6 items-center gap-1 rounded-md bg-[var(--hud-state-ready)] px-2.5 py-1 text-xs font-bold text-[var(--hud-on-badge-dark)] hover:opacity-90"
            >
              <Lock className="h-3 w-3" /> Lock &amp; Save
            </button>
          )}
        </div>
      )}

      {/* Non-intrusive Bookmark Saved HUD Toast */}
      {bookmarkToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="hud-bookmark-toast"
          className="pointer-events-none fixed top-14 left-1/2 z-40 -translate-x-1/2"
        >
          <HudCard pill className="flex items-center gap-2 border border-[var(--hud-accent)] px-3 py-1.5 shadow-lg">
            <Bookmark className="h-3.5 w-3.5 text-[var(--hud-accent)]" />
            <span className="text-xs font-semibold text-[var(--hud-text-1)]">
              Bookmark saved: {bookmarkToast.label}
            </span>
            {bookmarkToast.savedToClip && (
              <span className="rounded bg-[var(--hud-badge-live-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--hud-state-ready)]">
                VOD clip
              </span>
            )}
          </HudCard>
        </div>
      )}

      {/* Live Audio Captions Pill (when HUD captions enabled) */}
      {hudCaptionsEnabled && liveCaption && (
        <div
          role="status"
          aria-live="polite"
          data-testid="hud-live-caption"
          className={`pointer-events-none fixed left-1/2 z-40 -translate-x-1/2 ${
            isGlanceLive ? 'bottom-20' : 'bottom-16'
          }`}
        >
          <HudCard pill className="flex items-center gap-2 border border-[var(--hud-accent)] px-3 py-1.5">
            <span className="text-xs font-semibold text-[var(--hud-accent)]">CAPTION</span>
            <span className="text-xs font-semibold text-[var(--hud-text-1)]">{liveCaption}</span>
          </HudCard>
        </div>
      )}

      {/* Compliant Expected Enemy Gank Window Early-Game Pill */}
      {model.enemyGankWindow && (
        <div
          data-testid="hud-gank-window-pill"
          className="pointer-events-none fixed top-20 right-4 z-30"
        >
          <HudCard
            pill
            urgent={model.enemyGankWindow.urgent}
            className="flex items-center gap-2 border border-[var(--hud-border-subtle)] px-3 py-1"
          >
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--hud-text-2)]">
              {model.enemyGankWindow.label} ({model.enemyGankWindow.enemyJungler})
            </span>
            <span
              style={CONDENSED_NUMERAL_STYLE}
              className={`hud-numeral text-xs font-extrabold ${
                model.enemyGankWindow.urgent
                  ? 'text-[var(--hud-state-caution)]'
                  : 'text-[var(--hud-text-1)]'
              }`}
            >
              {model.enemyGankWindow.windowText}
            </span>
          </HudCard>
        </div>
      )}

      {/* Zero-prose 3-number Glance Preset Bar */}
      {hudLayoutPreset === 'glance' && !isEditMode && isLiveMatch && !isOffRoleMode && (
        <div
          data-testid="hud-glance-bar"
          className="pointer-events-none fixed bottom-4 left-1/2 z-30 -translate-x-1/2"
        >
          <HudCard pill urgent={model.isUrgent} className="flex items-center gap-4 px-4 py-2">
            <div className="flex items-baseline gap-1.5">
              <span className="text-xs font-bold uppercase tracking-wider text-[var(--hud-text-2)]">
                {objCard?.shortName ?? 'OBJ'}
              </span>
              <span
                style={CONDENSED_NUMERAL_STYLE}
                className={`hud-numeral text-base font-extrabold ${
                  objCard?.isLive ? 'text-[var(--hud-state-ready)]' : 'text-[var(--hud-text-1)]'
                }`}
              >
                {objCard?.timerText ?? '—'}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5 border-l border-[var(--hud-border-subtle)] pl-4">
              <span className="text-xs font-bold uppercase tracking-wider text-[var(--hud-text-2)]">
                CS/M
              </span>
              <span
                style={CONDENSED_NUMERAL_STYLE}
                className="hud-numeral text-base font-extrabold text-[var(--hud-text-1)]"
              >
                {csCard ? csCard.csPerMin.toFixed(1) : '—'}
              </span>
            </div>
            {buyCard && (
              <div className="flex items-baseline gap-1.5 border-l border-[var(--hud-border-subtle)] pl-4">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--hud-text-2)]">
                  GOLD
                </span>
                <span
                  style={CONDENSED_NUMERAL_STYLE}
                  className={`hud-numeral text-base font-extrabold ${
                    buyCard.affordableNow ? 'text-[var(--hud-state-ready)]' : 'text-[var(--hud-state-caution)]'
                  }`}
                >
                  {buyCard.goldStatusText}
                </span>
              </div>
            )}
          </HudCard>
        </div>
      )}

      {/* Fallback armed status chip when idle */}
      {!anyWidgetVisible && (
        <div className="fixed bottom-3 right-3">
          <HudCard pill className="flex items-center gap-2 px-2.5 py-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--hud-accent)]" />
            <span className="text-xs text-[var(--hud-text-1)]">{model.statusChip.label}</span>
            <kbd aria-label={`Expand hotkey ${hotkey}`} className="hud-kbd text-xs">
              {hotkey}
            </kbd>
            {!clickThrough && (
              <button
                type="button"
                onClick={onExpand}
                className="pointer-events-auto rounded bg-[var(--hud-surface-pill)] px-2 py-0.5 text-xs font-semibold text-[var(--hud-text-1)] hover:opacity-90"
              >
                Expand
              </button>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 1: Objective Timers & Off-Role Fundamentals */}
      {showObjectives && (
        <HudWidgetFrame
          {...framePropsFor(
            'objectives',
            'Objective timers',
            'hud-widget-objectives',
            'min-w-[235px] max-w-[300px]'
          )}
        >
          <HudCard urgent={model.isUrgent} className="px-3 py-2">
            <div className="mb-1 flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--hud-text-2)]">
              <span className="flex items-center gap-1.5">
                {isOffRoleMode ? 'OFF-ROLE · FUNDAMENTALS' : routeCard ? 'OPENING CLEAR' : 'OBJECTIVES'}
                {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-[var(--hud-state-caution)]" />}
              {!isEditMode && (
                <kbd aria-label={`Expand hotkey ${hotkey}`} className="hud-kbd text-xs">
                  {hotkey}
                </kbd>
              )}
            </div>
            {routeCard ? (
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--hud-state-ready)]">{routeCard.title}</span>
                  <span
                    style={CONDENSED_NUMERAL_STYLE}
                    className="hud-numeral text-xs text-[var(--hud-text-2)]"
                  >
                    {routeCard.timeWindow}
                  </span>
                </div>
                <div className="text-xs font-medium text-[var(--hud-text-1)]">{routeCard.campsLine}</div>
              </div>
            ) : objCard ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <ObjectiveBroadcastBadge
                      kind={objCard.kind}
                      urgencyPct={objCard.urgencyPct}
                      isLive={objCard.isLive}
                    />
                    <div>
                      <div className="font-bold tracking-wide text-[var(--hud-text-1)]">{objCard.shortName}</div>
                      <div className="text-xs font-semibold text-[var(--hud-state-caution)]">
                        {objCard.actionChip}
                      </div>
                    </div>
                  </div>
                  <div
                    data-testid="hud-objective-timer"
                    style={CONDENSED_NUMERAL_STYLE}
                    className={`hud-numeral text-lg font-extrabold leading-none ${
                      objCard.isLive
                        ? 'text-[var(--hud-state-ready)]'
                        : objCard.isPrep
                          ? 'text-[var(--hud-state-caution)]'
                          : 'text-[var(--hud-text-1)]'
                    }`}
                  >
                    {objCard.timerText}
                  </div>
                </div>
                {objCard.secondary && (
                  <div className="flex items-center justify-between border-t border-[var(--hud-border-subtle)] pt-1 text-xs text-[var(--hud-text-2)]">
                    <span>Next · {objCard.secondary.name}</span>
                    <span
                      style={CONDENSED_NUMERAL_STYLE}
                      className="hud-numeral font-bold text-[var(--hud-text-1)]"
                    >
                      {objCard.secondary.timerText}
                    </span>
                  </div>
                )}
                {isOffRoleMode && offRoleFundamentals && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hud-border-subtle)] pt-1 text-xs text-[var(--hud-text-2)]">
                    <span style={CONDENSED_NUMERAL_STYLE} className="hud-numeral">
                      CS {offRoleFundamentals.csPerMin.toFixed(1)}/m ({offRoleFundamentals.currentCs})
                    </span>
                    {offRoleFundamentals.plateRemainingSec !== null && (
                      <span
                        style={CONDENSED_NUMERAL_STYLE}
                        className="hud-numeral text-[var(--hud-state-caution)]"
                      >
                        Plates {formatClockSafe(offRoleFundamentals.plateRemainingSec)}
                      </span>
                    )}
                    {offRoleFundamentals.currentGold !== null && (
                      <span
                        style={CONDENSED_NUMERAL_STYLE}
                        className="hud-numeral text-[var(--hud-accent)]"
                      >
                        {offRoleFundamentals.currentGold}g
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : isOffRoleMode && offRoleFundamentals ? (
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-[var(--hud-text-1)]">{offRoleFundamentals.objectiveSummary}</div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--hud-text-2)]">
                  <span style={CONDENSED_NUMERAL_STYLE} className="hud-numeral">
                    {offRoleFundamentals.csPerMin.toFixed(1)} CS/m
                  </span>
                  {offRoleFundamentals.plateRemainingSec !== null && (
                    <span
                      style={CONDENSED_NUMERAL_STYLE}
                      className="hud-numeral text-[var(--hud-state-caution)]"
                    >
                      Plates {formatClockSafe(offRoleFundamentals.plateRemainingSec)}
                    </span>
                  )}
                  {offRoleFundamentals.currentGold !== null && (
                    <span
                      style={CONDENSED_NUMERAL_STYLE}
                      className="hud-numeral text-[var(--hud-accent)]"
                    >
                      {offRoleFundamentals.currentGold}g
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--hud-text-1)]">DRG 1:42 · GRB 2:10</span>
                <span className="hud-numeral text-xs font-semibold text-[var(--hud-state-ready)]">TRACKING</span>
              </div>
            )}
          </HudCard>
        </HudWidgetFrame>
      )}

      {/* Widget 2: Next Item & Gold Needed */}
      {showBuild && (
        <HudWidgetFrame
          {...framePropsFor(
            'build',
            'Next item gold status',
            'hud-widget-build',
            'min-w-[215px] max-w-[270px]'
          )}
        >
          <HudCard
            dimmed={!isEditMode && isLiveMatch && !buyCard?.affordableNow}
            className="px-3 py-2"
          >
            {isEditMode && (
              <div className="mb-1 flex items-center justify-between text-xs uppercase tracking-wider text-[var(--hud-state-caution)]">
                <span className="flex items-center gap-1.5">
                  Next Buy {!isLiveMatch && <SampleBadge />}
                </span>
                <GripVertical className="h-3.5 w-3.5" />
              </div>
            )}
            {buyCard ? (
              <div className="flex items-center gap-2.5">
                <img
                  src={getItemIconUrl(buyCard.itemId, patchVersion)}
                  alt={buyCard.itemName}
                  className="h-8 w-8 shrink-0 rounded-[4px] border border-[var(--hud-border-subtle)] bg-[var(--hud-plate-opaque)]"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-[var(--hud-text-1)]">{buyCard.itemName}</div>
                  <div className="truncate text-xs text-[var(--hud-text-2)]">{buyCard.trinketName}</div>
                </div>
                <span
                  style={CONDENSED_NUMERAL_STYLE}
                  className={`hud-numeral shrink-0 rounded px-2 py-0.5 text-xs font-extrabold ${
                    buyCard.affordableNow
                      ? 'bg-[var(--hud-badge-live-bg)] text-[var(--hud-state-ready)] ring-1 ring-[var(--hud-state-ready)]'
                      : 'bg-[var(--hud-surface-pill)] text-[var(--hud-state-caution)]'
                  }`}
                >
                  {buyCard.goldStatusText}
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-[var(--hud-text-1)]">
                  {isLiveMatch ? 'Awaiting build context' : 'Next Core Item'}
                </span>
                <span
                  style={CONDENSED_NUMERAL_STYLE}
                  className="hud-numeral text-xs font-bold text-[var(--hud-state-caution)]"
                >
                  {isLiveMatch ? '—' : '−350g'}
                </span>
              </div>
            )}
          </HudCard>
        </HudWidgetFrame>
      )}

      {/* Widget 3: CS/min vs Target */}
      {showCs && (
        <HudWidgetFrame
          {...framePropsFor('cs', 'CS per minute pace', 'hud-widget-cs', 'min-w-[175px]')}
        >
          <HudCard dimmed={!isEditMode && isLiveMatch && !model.isUrgent} className="px-3 py-1.5">
            <div className="flex items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--hud-text-2)]">
              <span className="flex items-center gap-1.5">
                CS / MIN VS {csCard?.targetLabel ?? 'TARGET'}
                {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-[var(--hud-state-caution)]" />}
            </div>
            {csCard ? (
              <div className="mt-0.5 flex items-baseline justify-between gap-2.5">
                <div
                  style={CONDENSED_NUMERAL_STYLE}
                  className="hud-numeral text-base font-extrabold text-[var(--hud-text-1)]"
                >
                  {csCard.csPerMin.toFixed(1)}{' '}
                  <span className="text-xs font-medium text-[var(--hud-text-2)]">
                    / {csCard.targetCsPerMin.toFixed(1)}
                  </span>
                </div>
                <span
                  style={CONDENSED_NUMERAL_STYLE}
                  className={`hud-numeral rounded px-1.5 py-0.5 text-xs font-bold ${
                    csCard.status === 'ahead'
                      ? 'bg-[var(--hud-badge-ally-bg)] text-[var(--hud-state-ally)]'
                      : csCard.status === 'behind'
                        ? 'bg-[var(--hud-badge-enemy-bg)] text-[var(--hud-state-enemy)]'
                        : 'bg-[var(--hud-surface-pill)] text-[var(--hud-text-1)]'
                  }`}
                >
                  {csCard.deltaPerMin >= 0 ? `+${csCard.deltaPerMin.toFixed(1)}` : csCard.deltaPerMin.toFixed(1)} · {csCard.currentCs} CS
                </span>
              </div>
            ) : (
              <div className="mt-0.5 flex items-baseline justify-between gap-2">
                <span
                  style={CONDENSED_NUMERAL_STYLE}
                  className="hud-numeral text-base font-extrabold text-[var(--hud-text-1)]"
                >
                  7.4 / 7.2
                </span>
                <span className="text-xs font-bold text-[var(--hud-state-ally)]">+0.2</span>
              </div>
            )}
          </HudCard>
        </HudWidgetFrame>
      )}

      {/* Widget 4: Skill Order (What to Skill Next) */}
      {showSkill && (
        <HudWidgetFrame
          {...framePropsFor(
            'skillOrder',
            'Skill order priority',
            'hud-widget-skillOrder',
            'min-w-[180px]'
          )}
        >
          <HudCard urgent={Boolean(skillCard && skillCard.unspentPoints > 0)} className="px-3 py-1.5">
            <div className="flex items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--hud-text-2)]">
              <span className="flex items-center gap-1.5">
                SKILL ORDER {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-[var(--hud-state-caution)]" />}
            </div>
            {skillCard ? (
              <div className="mt-0.5 flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-1.5">
                  {(['Q', 'W', 'E', 'R'] as const).map((k) => {
                    const isNext = skillCard.nextSkill === k;
                    return (
                      <span
                        key={k}
                        className={`flex h-6 w-6 items-center justify-center rounded text-xs font-extrabold ${
                          isNext
                            ? skillCard.unspentPoints > 0
                              ? 'bg-[var(--hud-state-caution)] text-[var(--hud-on-badge-dark)] ring-2 ring-[var(--hud-state-caution)]'
                              : 'bg-[var(--hud-badge-ally-bg)] text-[var(--hud-state-ally)] ring-1 ring-[var(--hud-state-ally)]'
                            : 'bg-[var(--hud-surface-pill)] text-[var(--hud-text-2)]'
                        }`}
                      >
                        {k}
                      </span>
                    );
                  })}
                </div>
                <div className="text-right">
                  <div className="text-xs font-bold text-[var(--hud-state-caution)]">{skillCard.promptLabel}</div>
                  <div className="text-xs text-[var(--hud-text-2)]">{skillCard.maxOrderLabel}</div>
                </div>
              </div>
            ) : (
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <span className="font-bold text-[var(--hud-state-caution)]">LEVEL Q NOW</span>
                <span className="text-xs text-[var(--hud-text-2)]">R &gt; Q &gt; E &gt; W</span>
              </div>
            )}
          </HudCard>
        </HudWidgetFrame>
      )}

      {/* Widget 5: Level-2 Plan, Macro Phases, Spikes & Match Focus */}
      {showGamePlan && (
        <HudWidgetFrame
          {...framePropsFor(
            'gamePlan',
            'Game plan and power spikes',
            'hud-widget-gamePlan',
            'max-w-[290px] min-w-[230px]'
          )}
        >
          <HudCard dimmed={!isEditMode && isLiveMatch && !model.isUrgent} className="px-3 py-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--hud-accent)]">
                {gamePlanCard?.phaseTitle ?? 'Game Plan'}
                {gamePlanCard?.phaseWindow ? ` · ${gamePlanCard.phaseWindow}` : ''}
                {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-[var(--hud-state-caution)]" />}
              {!isEditMode && gamePlanCard?.smiteBadge && (
                <span className="rounded bg-[var(--hud-badge-live-bg)] px-1.5 py-0.5 text-xs font-bold text-[var(--hud-state-ready)]">
                  {gamePlanCard.smiteBadge}
                </span>
              )}
            </div>
            {model.focusGoalTitle && (
              <div
                data-testid="hud-focus-goal"
                className={`mb-1 flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs font-semibold ${
                  model.focusGoalFaded
                    ? 'bg-[var(--hud-surface-pill)] text-[var(--hud-text-2)]'
                    : 'bg-[var(--hud-accent-soft)] text-[var(--hud-accent)] ring-1 ring-[var(--hud-accent)]'
                }`}
              >
                <span>{model.focusGoalFaded ? 'Habit:' : 'Focus:'}</span>
                <span className="truncate">{model.focusGoalTitle}</span>
              </div>
            )}
            {gamePlanCard ? (
              <div className="space-y-1 text-xs">
                <p className="leading-snug text-[var(--hud-text-1)]">{gamePlanCard.planSummary}</p>
                <div className="border-t border-[var(--hud-border-subtle)] pt-1 text-xs text-[var(--hud-state-caution)]">
                  Spike: {gamePlanCard.powerSpikeLabel}
                </div>
              </div>
            ) : (
              <div className="space-y-1 text-xs">
                <p className="text-[var(--hud-text-2)]">
                  {isLiveMatch
                    ? 'Awaiting draft or live telemetry for this match plan.'
                    : 'Preview: Opening plan and item spikes appear here in game.'}
                </p>
              </div>
            )}
          </HudCard>
        </HudWidgetFrame>
      )}

      {/* Widget 6: Glanceable Context Cue */}
      {showCue && (
        <HudWidgetFrame
          {...framePropsFor(
            'cue',
            'Macro coaching cue',
            'hud-widget-cue',
            'max-w-[360px] min-w-[240px]'
          )}
        >
          <HudCard
            testId="hud-macro-cue"
            urgent={Boolean(cueCard?.urgent)}
            className="px-3 py-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="line-clamp-2 text-xs leading-snug text-[var(--hud-text-1)]">
                <span className="font-bold text-[var(--hud-state-caution)]">
                  {cueCard?.title ?? 'Dragon Window (45s)'}
                </span>
                {cueCard?.detail ? ` — ${cueCard.detail}` : ' — River vision & wave priority window.'}
              </div>
              <span className="flex items-center gap-1">
                {isEditMode && !isLiveMatch && <SampleBadge />}
                {isEditMode && <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hud-state-caution)]" />}
              </span>
            </div>
          </HudCard>
        </HudWidgetFrame>
      )}
    </div>
  );
}

function formatClockSafe(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}
