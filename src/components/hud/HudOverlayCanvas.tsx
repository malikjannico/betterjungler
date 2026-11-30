import { useEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { GripVertical, Lock, RotateCcw } from 'lucide-react';
import {
  HUD_LAYOUT_PRESETS,
  deriveHudCards,
  type ObjectiveBadgeKind,
} from '../../domain/hudModel';
import type { SkillOrderAdvice } from '../../domain/skillOrderEngine';
import type { AdcWinConditionPlan } from '../../domain/adc/types';
import { getItemIconUrl } from '../../services/ddragonService';
import { DEFAULT_HUD_WIDGETS } from '../../services/tauriBridge';
import type {
  AdaptiveBuildPlan,
  HudLayoutPreset,
  HudScalePercent,
  HudWidgetId,
  HudWidgetMap,
  JungleRoute,
  MacroCue,
  ObjectiveWindow,
  SmiteTierStatus,
  WinConditionPlan,
} from '../../types/coaching';
import type { GamePhase } from '../../types/riot';
import { HudCard } from './HudCard';

export const HUD_WIDGET_META: ReadonlyArray<{ id: HudWidgetId; label: string; previewHint: string }> = [
  { id: 'objectives', label: 'Objectives', previewHint: 'DRG 1:42 · GRB 2:10' },
  { id: 'build', label: 'Next Item', previewHint: 'Kraken Slayer · −350g' },
  { id: 'cs', label: 'CS / min', previewHint: '7.4 / 7.2 CS/min (+0.2)' },
  { id: 'skillOrder', label: 'Skill Order', previewHint: 'LEVEL Q NOW · R > Q > E > W' },
  { id: 'gamePlan', label: 'Lv2 & Spikes', previewHint: 'Lv2 Plan · 1-Item Spike' },
  { id: 'cue', label: 'Macro Cue', previewHint: 'Setup Dragon Vision (45s)' },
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
  showAdaptiveBuilds?: boolean;
  onSaveWidgets?: (widgets: HudWidgetMap) => void;
  onResetWidgets?: () => void;
  onLockHud?: () => void;
  onExpand: () => void;
}

function ObjectiveBroadcastBadge({ kind }: { kind: ObjectiveBadgeKind }) {
  const tone =
    kind === 'scuttle'
      ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-300'
      : kind === 'grubs'
        ? 'border-violet-400/55 bg-violet-500/20 text-violet-300'
        : kind === 'herald'
          ? 'border-fuchsia-400/55 bg-fuchsia-500/20 text-fuchsia-300'
          : kind === 'baron'
            ? 'border-purple-400/60 bg-purple-500/25 text-purple-200'
            : kind === 'objective'
              ? 'border-slate-400/55 bg-slate-500/20 text-slate-200'
              : 'border-emerald-400/55 bg-emerald-500/20 text-emerald-300';

  return (
    <span
      aria-hidden="true"
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border ${tone}`}
    >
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
  );
}

const PRESET_LABELS: ReadonlyArray<{ id: HudLayoutPreset; label: string }> = [
  { id: 'minimap_cluster', label: 'Minimap Cluster' },
  { id: 'left_stack', label: 'Left Stack' },
  { id: 'minimal', label: 'Minimal' },
];

function SampleBadge() {
  return (
    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300 ring-1 ring-amber-400/40">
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
  showAdaptiveBuilds = true,
  onSaveWidgets,
  onResetWidgets,
  onLockHud,
  onExpand,
}: HudOverlayCanvasProps) {
  const effectiveLocked = hudLocked && clickThrough;
  const isEditMode = !effectiveLocked;
  const scaleFactor = scalePercent / 100;
  const isLiveMatch = phase === 'in_game';

  const model = deriveHudCards({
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
    showAdaptiveBuilds,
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
  const widgetsRef = useRef(hudWidgets);
  widgetsRef.current = hudWidgets;
  const widgetNodeRefs = useRef<Partial<Record<HudWidgetId, HTMLDivElement | null>>>({});

  function clampPctForWidget(id: HudWidgetId, rawX: number, rawY: number): { xPct: number; yPct: number } {
    const vw = Math.max(640, window.innerWidth || 1920);
    const vh = Math.max(360, window.innerHeight || 1080);
    const rect = widgetNodeRefs.current[id]?.getBoundingClientRect();
    const maxXPct =
      rect && rect.width > 0
        ? Math.min(92, Math.max(0, ((vw - rect.width) / vw) * 100))
        : 92;
    const maxYPct =
      rect && rect.height > 0
        ? Math.min(92, Math.max(0, ((vh - rect.height) / vh) * 100))
        : 92;
    return {
      xPct: Math.max(0, Math.min(maxXPct, Math.round(rawX * 100) / 100)),
      yPct: Math.max(0, Math.min(maxYPct, Math.round(rawY * 100) / 100)),
    };
  }

  // Re-clamp persisted widget coords on viewport resize / scale changes
  useEffect(() => {
    function handleResize() {
      const current = widgetsRef.current;
      let changed = false;
      const clamped: HudWidgetMap = { ...current };
      for (const id of Object.keys(current) as HudWidgetId[]) {
        const nextPos = clampPctForWidget(id, current[id].xPct, current[id].yPct);
        if (nextPos.xPct !== current[id].xPct || nextPos.yPct !== current[id].yPct) {
          clamped[id] = { ...current[id], ...nextPos };
          changed = true;
        }
      }
      if (changed) {
        onSaveWidgets?.(clamped);
      }
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [onSaveWidgets, scalePercent]);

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
    const { curXPct, curYPct } = computeDraggedPct(active, e.clientX, e.clientY);
    const next: HudWidgetMap = {
      ...widgetsRef.current,
      [id]: {
        ...widgetsRef.current[id],
        xPct: curXPct,
        yPct: curYPct,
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
    onSaveWidgets?.({
      ...widgetsRef.current,
      [id]: { ...cur, ...clamped },
    });
  }

  function handleLockClick() {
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
      onSaveWidgets?.(next);
    }
    onLockHud?.();
  }

  function toggleWidgetEnabled(id: HudWidgetId) {
    const next: HudWidgetMap = {
      ...hudWidgets,
      [id]: {
        ...hudWidgets[id],
        enabled: !hudWidgets[id].enabled,
      },
    };
    onSaveWidgets?.(next);
  }

  function applyPreset(preset: HudLayoutPreset) {
    onSaveWidgets?.(HUD_LAYOUT_PRESETS[preset]);
  }

  function widgetPos(id: HudWidgetId): { left: string; top: string } {
    if (dragState?.id === id) {
      return { left: `${dragState.curXPct}%`, top: `${dragState.curYPct}%` };
    }
    const clamped = clampPctForWidget(id, hudWidgets[id].xPct, hudWidgets[id].yPct);
    return { left: `${clamped.xPct}%`, top: `${clamped.yPct}%` };
  }

  const wrapInteractive = isEditMode
    ? 'pointer-events-auto cursor-grab active:cursor-grabbing ring-1 ring-amber-400/75 shadow-[0_0_24px_rgba(251,191,36,0.22)] focus:outline-none focus:ring-2 focus:ring-amber-300'
    : 'pointer-events-none';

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
  const showObjectives =
    hudWidgets.objectives.enabled &&
    (Boolean(objCard || routeCard || offRoleFundamentals) || isEditMode);
  const showBuild =
    hudWidgets.build.enabled &&
    showAdaptiveBuilds &&
    !isOffRoleMode &&
    (Boolean(buyCard) || isEditMode);
  const showCs =
    hudWidgets.cs.enabled && !isOffRoleMode && (Boolean(csCard) || isEditMode);
  const showSkill =
    hudWidgets.skillOrder.enabled && !isOffRoleMode && (Boolean(skillCard) || isEditMode);
  const showGamePlan =
    hudWidgets.gamePlan.enabled &&
    !isOffRoleMode &&
    (Boolean(gamePlanCard || model.focusGoalTitle) || isEditMode);
  const showCue =
    hudWidgets.cue.enabled && !isOffRoleMode && (Boolean(cueCard) || isEditMode);

  const anyWidgetVisible =
    showObjectives || showBuild || showCs || showSkill || showGamePlan || showCue || isEditMode;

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
          <div className="fixed right-2 bottom-2 flex h-[22%] w-[16%] items-center justify-center rounded border border-dashed border-cyan-400/35 bg-cyan-500/5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200/60">
            LoL Minimap Safe Zone
          </div>
          <div className="fixed bottom-1 left-1/2 flex h-[14%] w-[36%] -translate-x-1/2 items-center justify-center rounded border border-dashed border-cyan-400/35 bg-cyan-500/5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200/60">
            LoL Ability &amp; Item Bar Safe Zone
          </div>
          <div className="fixed top-1.5 right-2 flex h-[6%] w-[18%] items-center justify-center rounded border border-dashed border-cyan-400/35 bg-cyan-500/5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200/60">
            LoL Scoreboard / FPS Safe Zone
          </div>
          <div className="fixed bottom-6 left-2 flex h-[22%] w-[20%] items-center justify-center rounded border border-dashed border-cyan-400/35 bg-cyan-500/5 text-[10px] font-semibold uppercase tracking-wider text-cyan-200/60">
            LoL Chat Safe Zone
          </div>
        </div>
      )}

      {/* Floating Layout Editor Toolbar (only visible when HUD is unlocked for dragging) */}
      {isEditMode && (
        <div className="pointer-events-auto fixed top-3 left-1/2 z-50 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border border-amber-400/45 bg-[#0c1018]/95 px-3 py-2 text-xs text-white shadow-2xl">
          <span className="font-semibold text-amber-300">
            HUD Layout Edit — Drag or select &amp; use Arrow keys (Shift = fine)
          </span>
          <div className="flex flex-wrap items-center gap-1 border-l border-white/15 pl-2">
            {PRESET_LABELS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset.id)}
                className="rounded-md border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[11px] font-semibold text-teal-200 hover:bg-teal-500/25"
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1 border-l border-white/15 pl-2">
            {HUD_WIDGET_META.map((meta) => {
              const active = hudWidgets[meta.id].enabled;
              return (
                <button
                  key={meta.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleWidgetEnabled(meta.id)}
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                    active
                      ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                      : 'border-white/15 bg-white/[0.05] text-slate-400'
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
              className="flex items-center gap-1 rounded-md border border-white/15 bg-white/[0.08] px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-white/[0.15]"
            >
              <RotateCcw className="h-3 w-3" /> Reset Layout
            </button>
          )}
          {onLockHud && (
            <button
              type="button"
              onClick={handleLockClick}
              className="flex items-center gap-1 rounded-md bg-emerald-400 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-300"
            >
              <Lock className="h-3 w-3" /> Lock &amp; Save
            </button>
          )}
        </div>
      )}

      {/* Fallback armed status chip when idle */}
      {!anyWidgetVisible && (
        <div className="fixed bottom-3 right-3">
          <HudCard pill className="flex items-center gap-2 px-2.5 py-1">
            <span className="h-1.5 w-1.5 rounded-full bg-teal-300" />
            <span className="t-micro text-white/[0.86]">{model.statusChip.label}</span>
            <kbd aria-label={`Expand hotkey ${hotkey}`} className="hud-kbd t-micro">
              {hotkey}
            </kbd>
            {!clickThrough && (
              <button
                type="button"
                onClick={onExpand}
                className="pointer-events-auto rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/80 hover:bg-white/20"
              >
                Expand
              </button>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 1: Objective Timers & Off-Role Fundamentals */}
      {showObjectives && (
        <div
          ref={(el) => {
            widgetNodeRefs.current.objectives = el;
          }}
          tabIndex={isEditMode ? 0 : undefined}
          onKeyDown={(e) => handleWidgetKeyDown('objectives', e)}
          data-testid="hud-widget-objectives"
          onPointerDown={(e) => beginWidgetDrag('objectives', e)}
          onPointerMove={(e) => moveWidgetDrag('objectives', e)}
          onPointerUp={(e) => endWidgetDrag('objectives', e)}
          onPointerCancel={(e) => endWidgetDrag('objectives', e)}
          style={{
            ...widgetPos('objectives'),
            transform: `scale(${scaleFactor})`,
            transformOrigin: 'top left',
          }}
          className={`fixed z-20 min-w-[235px] max-w-[300px] ${wrapInteractive}`}
        >
          <HudCard urgent={model.isUrgent} className="px-3 py-2">
            <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span className="flex items-center gap-1.5">
                {isOffRoleMode ? 'OFF-ROLE · FUNDAMENTALS' : routeCard ? 'OPENING CLEAR' : 'OBJECTIVES'}
                {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-amber-300" />}
              {!isEditMode && (
                <kbd aria-label={`Expand hotkey ${hotkey}`} className="hud-kbd t-micro">
                  {hotkey}
                </kbd>
              )}
            </div>
            {routeCard ? (
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-300">{routeCard.title}</span>
                  <span className="tabular-nums font-mono text-[10px] text-slate-300">
                    {routeCard.timeWindow}
                  </span>
                </div>
                <div className="text-[11px] font-medium text-white/[0.9]">{routeCard.campsLine}</div>
              </div>
            ) : objCard ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <ObjectiveBroadcastBadge kind={objCard.kind} />
                    <div>
                      <div className="font-bold tracking-wide text-white">{objCard.shortName}</div>
                      <div className="text-[10px] font-semibold text-amber-200/90">
                        {objCard.actionChip}
                      </div>
                    </div>
                  </div>
                  <div
                    data-testid="hud-objective-timer"
                    className={`tabular-nums font-mono text-lg font-extrabold leading-none ${
                      objCard.isLive
                        ? 'text-emerald-300'
                        : objCard.isPrep
                          ? 'text-amber-300'
                          : 'text-white'
                    }`}
                  >
                    {objCard.timerText}
                  </div>
                </div>
                {objCard.secondary && (
                  <div className="flex items-center justify-between border-t border-white/[0.08] pt-1 text-[11px] text-slate-300">
                    <span>Next · {objCard.secondary.name}</span>
                    <span className="tabular-nums font-mono font-bold text-white">
                      {objCard.secondary.timerText}
                    </span>
                  </div>
                )}
                {isOffRoleMode && offRoleFundamentals && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-1 text-[10px] text-slate-300">
                    <span className="tabular-nums font-mono">
                      CS {offRoleFundamentals.csPerMin.toFixed(1)}/m ({offRoleFundamentals.currentCs})
                    </span>
                    {offRoleFundamentals.plateRemainingSec !== null && (
                      <span className="tabular-nums font-mono text-amber-200">
                        Plates {formatClockSafe(offRoleFundamentals.plateRemainingSec)}
                      </span>
                    )}
                    {offRoleFundamentals.currentGold !== null && (
                      <span className="tabular-nums font-mono text-teal-200">
                        {offRoleFundamentals.currentGold}g
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : isOffRoleMode && offRoleFundamentals ? (
              <div className="space-y-1 text-[11px]">
                <div className="font-semibold text-white">{offRoleFundamentals.objectiveSummary}</div>
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-300">
                  <span className="tabular-nums font-mono">
                    {offRoleFundamentals.csPerMin.toFixed(1)} CS/m
                  </span>
                  {offRoleFundamentals.plateRemainingSec !== null && (
                    <span className="tabular-nums font-mono text-amber-200">
                      Plates {formatClockSafe(offRoleFundamentals.plateRemainingSec)}
                    </span>
                  )}
                  {offRoleFundamentals.currentGold !== null && (
                    <span className="tabular-nums font-mono text-teal-200">
                      {offRoleFundamentals.currentGold}g
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">DRG 1:42 · GRB 2:10</span>
                <span className="font-mono text-[11px] text-emerald-300">TRACKING</span>
              </div>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 2: Next Item & Gold Needed */}
      {showBuild && (
        <div
          ref={(el) => {
            widgetNodeRefs.current.build = el;
          }}
          tabIndex={isEditMode ? 0 : undefined}
          onKeyDown={(e) => handleWidgetKeyDown('build', e)}
          data-testid="hud-widget-build"
          onPointerDown={(e) => beginWidgetDrag('build', e)}
          onPointerMove={(e) => moveWidgetDrag('build', e)}
          onPointerUp={(e) => endWidgetDrag('build', e)}
          onPointerCancel={(e) => endWidgetDrag('build', e)}
          style={{
            ...widgetPos('build'),
            transform: `scale(${scaleFactor})`,
            transformOrigin: 'top left',
          }}
          className={`fixed z-20 min-w-[215px] max-w-[270px] ${wrapInteractive}`}
        >
          <HudCard className="px-3 py-2">
            {isEditMode && (
              <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-amber-300">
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
                  className="h-8 w-8 shrink-0 rounded-[4px] border border-white/15 bg-black/50"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-white">{buyCard.itemName}</div>
                  <div className="truncate text-[10px] text-slate-400">{buyCard.trinketName}</div>
                </div>
                <span
                  className={`tabular-nums font-mono shrink-0 rounded px-2 py-0.5 text-[11px] font-extrabold ${
                    buyCard.affordableNow
                      ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/50'
                      : 'bg-white/[0.08] text-amber-200'
                  }`}
                >
                  {buyCard.goldStatusText}
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-white">Kraken Slayer</span>
                <span className="font-mono text-[11px] font-bold text-amber-200">−350g</span>
              </div>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 3: CS/min vs Target */}
      {showCs && (
        <div
          ref={(el) => {
            widgetNodeRefs.current.cs = el;
          }}
          tabIndex={isEditMode ? 0 : undefined}
          onKeyDown={(e) => handleWidgetKeyDown('cs', e)}
          data-testid="hud-widget-cs"
          onPointerDown={(e) => beginWidgetDrag('cs', e)}
          onPointerMove={(e) => moveWidgetDrag('cs', e)}
          onPointerUp={(e) => endWidgetDrag('cs', e)}
          onPointerCancel={(e) => endWidgetDrag('cs', e)}
          style={{
            ...widgetPos('cs'),
            transform: `scale(${scaleFactor})`,
            transformOrigin: 'top left',
          }}
          className={`fixed z-20 min-w-[175px] ${wrapInteractive}`}
        >
          <HudCard className="px-3 py-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-slate-400">
              <span className="flex items-center gap-1.5">
                CS / MIN VS {csCard?.targetLabel ?? 'TARGET'}
                {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-amber-300" />}
            </div>
            {csCard ? (
              <div className="mt-0.5 flex items-baseline justify-between gap-2.5">
                <div className="tabular-nums font-mono text-base font-extrabold text-white">
                  {csCard.csPerMin.toFixed(1)}{' '}
                  <span className="text-[11px] font-medium text-slate-400">
                    / {csCard.targetCsPerMin.toFixed(1)}
                  </span>
                </div>
                <span
                  className={`tabular-nums rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    csCard.status === 'ahead'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : csCard.status === 'behind'
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'bg-sky-500/20 text-sky-200'
                  }`}
                >
                  {csCard.deltaPerMin >= 0 ? `+${csCard.deltaPerMin.toFixed(1)}` : csCard.deltaPerMin.toFixed(1)} · {csCard.currentCs} CS
                </span>
              </div>
            ) : (
              <div className="mt-0.5 flex items-baseline justify-between gap-2">
                <span className="tabular-nums font-mono text-base font-extrabold text-white">7.4 / 7.2</span>
                <span className="text-[11px] font-bold text-emerald-300">+0.2</span>
              </div>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 4: Skill Order (What to Skill Next) */}
      {showSkill && (
        <div
          ref={(el) => {
            widgetNodeRefs.current.skillOrder = el;
          }}
          tabIndex={isEditMode ? 0 : undefined}
          onKeyDown={(e) => handleWidgetKeyDown('skillOrder', e)}
          data-testid="hud-widget-skillOrder"
          onPointerDown={(e) => beginWidgetDrag('skillOrder', e)}
          onPointerMove={(e) => moveWidgetDrag('skillOrder', e)}
          onPointerUp={(e) => endWidgetDrag('skillOrder', e)}
          onPointerCancel={(e) => endWidgetDrag('skillOrder', e)}
          style={{
            ...widgetPos('skillOrder'),
            transform: `scale(${scaleFactor})`,
            transformOrigin: 'top left',
          }}
          className={`fixed z-20 min-w-[180px] ${wrapInteractive}`}
        >
          <HudCard urgent={Boolean(skillCard && skillCard.unspentPoints > 0)} className="px-3 py-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-slate-400">
              <span className="flex items-center gap-1.5">
                SKILL ORDER {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-amber-300" />}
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
                              ? 'bg-amber-400 text-slate-950 ring-2 ring-amber-200'
                              : 'bg-sky-400/25 text-sky-200 ring-1 ring-sky-400/60'
                            : 'bg-white/[0.06] text-slate-400'
                        }`}
                      >
                        {k}
                      </span>
                    );
                  })}
                </div>
                <div className="text-right">
                  <div className="text-[11px] font-bold text-amber-200">{skillCard.promptLabel}</div>
                  <div className="text-[10px] text-slate-400">{skillCard.maxOrderLabel}</div>
                </div>
              </div>
            ) : (
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <span className="font-bold text-amber-300">LEVEL Q NOW</span>
                <span className="text-[10px] text-slate-400">R &gt; Q &gt; E &gt; W</span>
              </div>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 5: Level-2 Plan, Macro Phases, Spikes & Match Focus */}
      {showGamePlan && (
        <div
          ref={(el) => {
            widgetNodeRefs.current.gamePlan = el;
          }}
          tabIndex={isEditMode ? 0 : undefined}
          onKeyDown={(e) => handleWidgetKeyDown('gamePlan', e)}
          data-testid="hud-widget-gamePlan"
          onPointerDown={(e) => beginWidgetDrag('gamePlan', e)}
          onPointerMove={(e) => moveWidgetDrag('gamePlan', e)}
          onPointerUp={(e) => endWidgetDrag('gamePlan', e)}
          onPointerCancel={(e) => endWidgetDrag('gamePlan', e)}
          style={{
            ...widgetPos('gamePlan'),
            transform: `scale(${scaleFactor})`,
            transformOrigin: 'top left',
          }}
          className={`fixed z-20 max-w-[290px] min-w-[230px] ${wrapInteractive}`}
        >
          <HudCard className="px-3 py-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-teal-300">
                {gamePlanCard?.phaseTitle ?? 'Level-2 Plan'}
                {gamePlanCard?.phaseWindow ? ` · ${gamePlanCard.phaseWindow}` : ''}
                {isEditMode && !isLiveMatch && <SampleBadge />}
              </span>
              {isEditMode && <GripVertical className="h-3.5 w-3.5 text-amber-300" />}
              {!isEditMode && gamePlanCard?.smiteBadge && (
                <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200">
                  {gamePlanCard.smiteBadge}
                </span>
              )}
            </div>
            {model.focusGoalTitle && (
              <div
                data-testid="hud-focus-goal"
                className="mb-1 flex items-center gap-1.5 rounded bg-teal-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-teal-200 ring-1 ring-teal-400/35"
              >
                <span>Focus:</span>
                <span className="truncate">{model.focusGoalTitle}</span>
              </div>
            )}
            {gamePlanCard ? (
              <div className="space-y-1 text-[11px]">
                <p className="leading-snug text-white/[0.92]">{gamePlanCard.planSummary}</p>
                <div className="border-t border-white/[0.08] pt-1 text-[10px] text-amber-200">
                  Spike: {gamePlanCard.powerSpikeLabel}
                </div>
              </div>
            ) : (
              <div className="space-y-1 text-[11px]">
                <p className="text-white/[0.9]">Wave 1 + 3 melees on wave 2 for Lv2 window</p>
                <div className="text-[10px] text-amber-200">Spike: 1-Item Kraken + Q Evolve</div>
              </div>
            )}
          </HudCard>
        </div>
      )}

      {/* Widget 6: Glanceable Context Cue */}
      {showCue && (
        <div
          ref={(el) => {
            widgetNodeRefs.current.cue = el;
          }}
          tabIndex={isEditMode ? 0 : undefined}
          onKeyDown={(e) => handleWidgetKeyDown('cue', e)}
          data-testid="hud-widget-cue"
          onPointerDown={(e) => beginWidgetDrag('cue', e)}
          onPointerMove={(e) => moveWidgetDrag('cue', e)}
          onPointerUp={(e) => endWidgetDrag('cue', e)}
          onPointerCancel={(e) => endWidgetDrag('cue', e)}
          style={{
            ...widgetPos('cue'),
            transform: `scale(${scaleFactor})`,
            transformOrigin: 'top left',
          }}
          className={`fixed z-20 max-w-[360px] min-w-[240px] ${wrapInteractive}`}
        >
          <HudCard
            testId="hud-macro-cue"
            urgent={Boolean(cueCard?.urgent)}
            className="px-3 py-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="line-clamp-2 text-[11px] leading-snug text-white/[0.95]">
                <span className="font-bold text-amber-200">
                  {cueCard?.title ?? 'Dragon Window (45s)'}
                </span>
                {cueCard?.detail ? ` — ${cueCard.detail}` : ' — River vision & wave priority window.'}
              </div>
              <span className="flex items-center gap-1">
                {isEditMode && !isLiveMatch && <SampleBadge />}
                {isEditMode && <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />}
              </span>
            </div>
          </HudCard>
        </div>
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
