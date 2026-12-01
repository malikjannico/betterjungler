import { useEffect, useId, useState } from 'react';
import {
  CircleCheck,
  Keyboard,
  Lock,
  LockOpen,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { HUD_LAYOUT_PRESETS } from '../../domain/hudModel';
import { DEFAULT_HUD_WIDGETS, sanitizeHudWidgetsClient } from '../../services/tauriBridge';
import type {
  AudioCalloutsMode,
  HudLayoutPreset,
  HudMonitorTarget,
  HudScalePercent,
  HudWidgetId,
  HudWidgetMap,
  OverlayHotkeyPreset,
  UserSettings,
} from '../../types/coaching';
import { M3Button, M3Chip, M3SegmentedButton, cx } from '../m3';
import {
  SEG_CONTRAST_CLASS,
  SETTINGS_FIELD_CLASS,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSwitch,
} from './AccountSettingsSection';

export type OverlayPatch = Partial<
  Pick<
    UserSettings,
    | 'hudCorner'
    | 'overlayHotkey'
    | 'bookmarkHotkey'
    | 'hudOpacity'
    | 'hudScale'
    | 'hudMonitor'
    | 'minimapSide'
    | 'audioCalloutsEnabled'
    | 'audioCalloutsMode'
    | 'hudCaptionsEnabled'
    | 'riotStrictHudMode'
  >
>;

const HOTKEY_PRESETS: OverlayHotkeyPreset[] = ['Alt+J', 'Alt+B', 'Ctrl+Shift+J', 'F8'];

function formatRecordedShortcut(e: KeyboardEvent): string | null {
  const key = e.key;
  if (/^F([6-9]|1[0-2])$/i.test(key) && !e.altKey && !e.ctrlKey && !e.shiftKey) {
    return key.toUpperCase();
  }
  const upper = key.length === 1 ? key.toUpperCase() : '';
  if (!/^[A-Z0-9]$/.test(upper)) return null;
  if (e.altKey && !e.ctrlKey && !e.shiftKey) {
    return `Alt+${upper}`;
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey) {
    return `Ctrl+Shift+${upper}`;
  }
  return null;
}

function HotkeyRecorder({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (shortcut: string) => void;
}) {
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    if (!recording) return;
    function onKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecording(false);
        return;
      }
      const formatted = formatRecordedShortcut(e);
      if (formatted) {
        onChange(formatted);
        setRecording(false);
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onChange, recording]);

  return (
    <div className="flex items-center gap-2">
      <M3Button
        type="button"
        variant={recording ? 'filled' : 'outlined'}
        size="sm"
        aria-pressed={recording}
        aria-label={`Record ${label}`}
        icon={<Keyboard aria-hidden className="h-3.5 w-3.5" />}
        onClick={() => setRecording((prev) => !prev)}
      >
        {recording ? 'Press Alt+Key / Ctrl+Shift+Key / F6-F12…' : `Record (${value})`}
      </M3Button>
    </div>
  );
}

const HUD_SCALE_OPTIONS: ReadonlyArray<{ value: `${HudScalePercent}`; label: string; title: string }> = [
  { value: '100', label: '100%', title: 'Standard (1080p)' },
  { value: '125', label: '125%', title: '1440p Comfortable' },
  { value: '150', label: '150%', title: 'Large / High-DPI' },
];

const HUD_PRESET_OPTIONS: ReadonlyArray<{ value: HudLayoutPreset; label: string }> = [
  { value: 'minimap_cluster', label: 'Minimap Cluster' },
  { value: 'left_stack', label: 'Left Stack' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'focus', label: 'Focus (2-Slot)' },
  { value: 'glance', label: 'Glance (3-Number)' },
];

const RECOMMENDED_LOL_HUD: Array<{ setting: string; value: string; why: string }> = [
  {
    setting: 'Video → Window Mode',
    value: 'Borderless',
    why: 'Exclusive Fullscreen hides desktop overlays.',
  },
  {
    setting: 'Interface → HUD Scale',
    value: '≤ 50 (35 – 50)',
    why: 'Prevents the bottom bar from overlapping the Compact HUD.',
  },
  {
    setting: 'Interface → Minimap Scale',
    value: '100 (min. 50)',
    why: 'Leaves click-through room around your HUD layout widgets.',
  },
  {
    setting: 'Interface → Show Timestamps',
    value: 'ON',
    why: 'Chat timestamps make summoner spell & objective tracking easy.',
  },
  {
    setting: 'Interface → Colorblind Mode',
    value: 'Optional',
    why: 'High-contrast tokens stay readable with League colorblind mode on or off.',
  },
];

const HUD_WIDGET_TOGGLES: ReadonlyArray<{ id: HudWidgetId; name: string; detail: string }> = [
  { id: 'objectives', name: 'Objective Timers', detail: 'Dragon, Voidgrubs, Herald & Baron timers.' },
  { id: 'build', name: 'Next Item & Gold', detail: 'Recommended next item & gold needed.' },
  { id: 'cs', name: 'CS / min vs Target', detail: 'Live CS/min pace compared to division target.' },
  { id: 'skillOrder', name: 'Skill Order', detail: 'Highlights which ability (Q/W/E/R) to level next.' },
  { id: 'gamePlan', name: 'Lv2 Plan & Spikes', detail: 'Early Lv2 wave/route plan, macro phase & spikes.' },
  { id: 'cue', name: 'Tactical Macro Cues', detail: 'Urgent objective setup & wave telemetry.' },
];

export interface OverlaySettingsSectionProps {
  draft: UserSettings;
  isTauri: boolean;
  hudLocked: boolean;
  onOverlayPatch: (patch: OverlayPatch, persistNow?: boolean) => void;
  onToggleHudLock: () => void;
  onSaveHudWidgets?: (widgets: HudWidgetMap) => void;
  onResetHudWidgets?: () => void;
  onSelectHudPreset?: (preset: HudLayoutPreset, widgets: HudWidgetMap) => void;
  onToggleAutoShowHud?: (enabled: boolean) => void;
}

export function OverlaySettingsSection({
  draft,
  isTauri,
  hudLocked,
  onOverlayPatch,
  onToggleHudLock,
  onSaveHudWidgets,
  onResetHudWidgets,
  onSelectHudPreset,
  onToggleAutoShowHud,
}: OverlaySettingsSectionProps) {
  const ids = useId();
  const hotkeyId = `${ids}-hotkey`;
  const monitorId = `${ids}-monitor`;
  const opacityId = `${ids}-opacity`;
  const opacity = Math.max(70, draft.hudOpacity);
  const opacityPct = ((opacity - 70) / 30) * 100;
  const activeWidgets = sanitizeHudWidgetsClient(draft.hudWidgets ?? DEFAULT_HUD_WIDGETS);
  const activePreset: HudLayoutPreset = draft.hudLayoutPreset ?? 'minimap_cluster';
  const autoShowHudInGame = draft.autoShowHudInGame !== false;

  function toggleWidget(id: HudWidgetId) {
    const next: HudWidgetMap = {
      ...activeWidgets,
      [id]: {
        ...activeWidgets[id],
        enabled: !activeWidgets[id].enabled,
      },
    };
    onSaveHudWidgets?.(next);
  }

  return (
    <div className="space-y-3">
      <SettingsGroup
        title="HUD Drag Positioning & Behavior"
        description="Changes apply immediately in-game — no save needed."
        aside={
          hudLocked ? (
            <M3Chip tone="success" size="sm" icon={<Lock aria-hidden />} label="Locked · click-through" />
          ) : (
            <M3Chip tone="warning" size="sm" icon={<LockOpen aria-hidden />} label="Unlocked · dragging" />
          )
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">Modular HUD Canvas</div>
            <p className="m3-body-s m3-muted mt-1">
              Click <strong>Unlock HUD for Dragging</strong> (or use the system tray), drag widgets
              into clear lanes away from League safe-zone guides (or nudge with Arrow keys), then click{' '}
              <strong>Lock &amp; Save</strong>. Unlocked HUDs auto-lock after 90s in game.
            </p>
          </div>
          <M3Button
            variant={hudLocked ? 'tonal' : 'filled'}
            size="sm"
            disabled={!isTauri}
            icon={hudLocked ? <LockOpen aria-hidden className="h-4 w-4" /> : <Lock aria-hidden className="h-4 w-4" />}
            onClick={onToggleHudLock}
            className={cx(
              !hudLocked &&
                '!bg-[var(--md-ext-warning-container)] !text-[var(--md-ext-on-warning-container)]'
            )}
          >
            {hudLocked ? 'Unlock HUD for Dragging' : 'Lock HUD Position'}
          </M3Button>
        </div>

        <SettingsRow
          label="HUD Layout Preset"
          description="Applies curated widget positions designed to avoid League's native UI."
          stacked
        >
          <M3SegmentedButton<HudLayoutPreset>
            ariaLabel="HUD Layout Preset"
            size="sm"
            className={SEG_CONTRAST_CLASS}
            options={HUD_PRESET_OPTIONS}
            value={activePreset}
            onChange={(preset) => {
              const widgets = HUD_LAYOUT_PRESETS[preset];
              if (onSelectHudPreset) {
                onSelectHudPreset(preset, widgets);
              } else {
                onSaveHudWidgets?.(widgets);
              }
            }}
          />
        </SettingsRow>

        <SettingsRow
          label="Auto-show & lock HUD in-game"
          description="Automatically displays and locks click-through HUD when a live League match starts, and hides it after game end."
        >
          <SettingsSwitch
            ariaLabel="Auto-show & lock HUD in-game"
            checked={autoShowHudInGame}
            onChange={(next) => onToggleAutoShowHud?.(next)}
          />
        </SettingsRow>

        <SettingsRow
          label="Riot Strict HUD Mode"
          description="Hides proactive macro cues, enemy gank-window banners, and tactical plans in-game while keeping public objective timers, adaptive builds, and CS pace."
        >
          <SettingsSwitch
            ariaLabel="Riot Strict HUD Mode"
            checked={Boolean(draft.riotStrictHudMode)}
            onChange={(checked) => onOverlayPatch({ riotStrictHudMode: checked })}
          />
        </SettingsRow>

        <SettingsRow
          label="Global Hotkey"
          htmlFor={hotkeyId}
          description="Manually show or hide the Compact HUD while in game (presets or custom shortcut)."
        >
          <div className="flex flex-wrap items-center gap-2">
            <select
              id={hotkeyId}
              value={HOTKEY_PRESETS.includes(draft.overlayHotkey as OverlayHotkeyPreset) ? draft.overlayHotkey : '__custom__'}
              onChange={(e) => {
                if (e.target.value !== '__custom__') {
                  onOverlayPatch({ overlayHotkey: e.target.value });
                }
              }}
              className={cx(SETTINGS_FIELD_CLASS, 'sm:w-44')}
            >
              {!HOTKEY_PRESETS.includes(draft.overlayHotkey as OverlayHotkeyPreset) && (
                <option value="__custom__" className="bg-zinc-900">
                  Custom: {draft.overlayHotkey}
                </option>
              )}
              {HOTKEY_PRESETS.map((k) => (
                <option key={k} value={k} className="bg-zinc-900">
                  {k}
                </option>
              ))}
            </select>
            <HotkeyRecorder
              label="Global Hotkey"
              value={draft.overlayHotkey}
              onChange={(shortcut) => onOverlayPatch({ overlayHotkey: shortcut })}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          label="Live Bookmark Hotkey"
          description="Saves a timestamped coaching bookmark (and auto-attaches to your active recording clip)."
        >
          <HotkeyRecorder
            label="Live Bookmark Hotkey"
            value={draft.bookmarkHotkey ?? 'Alt+M'}
            onChange={(shortcut) => onOverlayPatch({ bookmarkHotkey: shortcut })}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Appearance">
        <SettingsRow
          label="HUD Scale"
          description="Quick 100% / 125% / 150% presets or fine-tune between 90% and 200%."
          stacked
        >
          <div className="flex flex-wrap items-center gap-4">
            <M3SegmentedButton
              ariaLabel="HUD Scale"
              size="sm"
              className={SEG_CONTRAST_CLASS}
              options={HUD_SCALE_OPTIONS}
              value={`${draft.hudScale ?? 100}` as `${HudScalePercent}`}
              onChange={(value) => onOverlayPatch({ hudScale: Number(value) as HudScalePercent })}
            />
            <div className="flex min-w-[200px] items-center gap-2.5">
              <input
                type="range"
                aria-label="HUD Scale Fine-Tune"
                min={90}
                max={200}
                step={5}
                value={draft.hudScale ?? 100}
                onChange={(e) => onOverlayPatch({ hudScale: Number(e.target.value) })}
                className="w-full accent-[var(--md-sys-color-primary)]"
              />
              <span className="m3-label-m num w-11 text-right font-semibold">
                {draft.hudScale ?? 100}%
              </span>
            </div>
          </div>
        </SettingsRow>

        <SettingsRow
          label="Audio Objective Callouts"
          description="Plays a subtle Web Audio chime or spoken countdown at 60s and 30s before major objectives."
        >
          <div className="flex flex-wrap items-center gap-3">
            <SettingsSwitch
              ariaLabel="Audio Objective Callouts"
              checked={Boolean(draft.audioCalloutsEnabled)}
              onChange={(checked) => onOverlayPatch({ audioCalloutsEnabled: checked })}
            />
            <select
              aria-label="Audio callout mode"
              value={draft.audioCalloutsMode ?? 'chime'}
              onChange={(e) =>
                onOverlayPatch({ audioCalloutsMode: e.target.value as AudioCalloutsMode })
              }
              className={cx(SETTINGS_FIELD_CLASS, 'sm:w-36')}
            >
              <option value="chime" className="bg-zinc-900">
                Subtle Chime
              </option>
              <option value="speech" className="bg-zinc-900">
                Spoken Cue
              </option>
            </select>
          </div>
        </SettingsRow>

        <SettingsRow
          label="Live HUD Audio Captions"
          description="Displays accessible live caption pills inside the HUD window whenever objective countdowns trigger."
        >
          <SettingsSwitch
            ariaLabel="Live HUD Audio Captions"
            checked={draft.hudCaptionsEnabled !== false}
            onChange={(checked) => onOverlayPatch({ hudCaptionsEnabled: checked })}
          />
        </SettingsRow>

        <SettingsRow
          label="HUD Monitor Target"
          htmlFor={monitorId}
          description="Where the transparent overlay canvas is drawn."
        >
          <select
            id={monitorId}
            value={draft.hudMonitor ?? 'primary'}
            onChange={(e) => onOverlayPatch({ hudMonitor: e.target.value as HudMonitorTarget })}
            className={cx(SETTINGS_FIELD_CLASS, 'sm:w-60')}
          >
            <option value="primary" className="bg-zinc-900">
              Primary Display (League)
            </option>
            <option value="active" className="bg-zinc-900">
              Same Display as App
            </option>
          </select>
        </SettingsRow>

        <SettingsRow
          label="HUD Card Alpha"
          htmlFor={opacityId}
          description="Adjusts backdrop alpha (70–100%) on each HUD card without dimming text readability."
        >
          <div className="flex min-w-[240px] items-center gap-3">
            <input
              id={opacityId}
              type="range"
              min={70}
              max={100}
              value={opacity}
              onChange={(e) => onOverlayPatch({ hudOpacity: Number(e.target.value) }, false)}
              onPointerUp={(e) => onOverlayPatch({ hudOpacity: Number(e.currentTarget.value) })}
              onKeyUp={(e) => onOverlayPatch({ hudOpacity: Number(e.currentTarget.value) })}
              style={{
                background: `linear-gradient(90deg, var(--md-sys-color-primary) 0 ${opacityPct}%, var(--md-sys-color-secondary-container) ${opacityPct}% 100%)`,
              }}
              className="h-2 flex-1 cursor-pointer appearance-none rounded-full accent-[var(--md-sys-color-primary)]"
            />
            <output
              htmlFor={opacityId}
              className="m3-label-l w-11 text-right num text-[var(--md-sys-color-on-surface)]"
            >
              {draft.hudOpacity}%
            </output>
          </div>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title="Modular HUD Widgets"
        description="Toggle individual widgets ON/OFF and click Unlock HUD for Dragging above to reposition each component independently."
        aside={
          onResetHudWidgets && (
            <M3Button
              size="sm"
              variant="text"
              icon={<RotateCcw aria-hidden className="h-4 w-4" />}
              onClick={onResetHudWidgets}
            >
              Reset Widget Layout
            </M3Button>
          )
        }
      >
        <div className="grid gap-2 px-4 py-3 sm:grid-cols-2">
          {HUD_WIDGET_TOGGLES.map((widget) => {
            const layout = activeWidgets[widget.id];
            return (
              <button
                key={widget.id}
                type="button"
                role="switch"
                aria-checked={layout.enabled}
                onClick={() => toggleWidget(widget.id)}
                className={cx(
                  'm3-focus-ring flex items-center justify-between gap-3 rounded-[14px] border px-3.5 py-2.5 text-left transition',
                  layout.enabled
                    ? 'border-[var(--md-sys-color-primary)] bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)]'
                    : 'border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] opacity-80'
                )}
              >
                <div className="min-w-0">
                  <div className="m3-title-s truncate">{widget.name}</div>
                  <div className="m3-body-s m3-muted truncate">{widget.detail}</div>
                </div>
                <span
                  className={cx(
                    'shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                    layout.enabled
                      ? 'bg-[var(--md-ext-success-container)] text-[var(--md-ext-on-success-container)]'
                      : 'bg-[var(--md-sys-color-surface-container-highest)] text-[var(--md-sys-color-on-surface-variant)]'
                  )}
                >
                  {layout.enabled ? 'ON' : 'OFF'}
                </span>
              </button>
            );
          })}
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Recommended In-Game League HUD Settings"
        description="Set these in the League client so the Compact HUD stays visible and click-through."
      >
        <ul className="grid gap-2 px-2 pb-2 pt-1.5 sm:grid-cols-2">
          {RECOMMENDED_LOL_HUD.map((item) => (
            <li
              key={item.setting}
              className="flex items-start gap-2.5 rounded-[12px] bg-[var(--md-sys-color-surface-container-high)] px-3 py-2.5"
            >
              {item.value === 'Optional' ? (
                <TriangleAlert aria-hidden className="mt-0.5 h-[18px] w-[18px] flex-none text-[var(--md-ext-warning)]" />
              ) : (
                <CircleCheck aria-hidden className="mt-0.5 h-[18px] w-[18px] flex-none text-[var(--md-ext-success)]" />
              )}
              <div className="min-w-0">
                <div className="m3-title-s text-[var(--md-sys-color-on-surface)]">
                  {item.setting}: <span className="text-[var(--md-ext-success)]">{item.value}</span>
                </div>
                <div className="m3-body-s m3-muted">{item.why}</div>
              </div>
            </li>
          ))}
        </ul>
        <div className="px-4 py-3">
          <SettingsNotice tone="info">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <ShieldCheck aria-hidden className="h-4 w-4 text-[var(--md-ext-success)]" />
              Riot Policy Compliant:
            </span>{' '}
            Official APIs + LCU Champ Select read/manual apply + Live Client Data (127.0.0.1:2999).
            No memory reading, no enemy cooldown tracking, and Solo/Duo anonymity enforced.
          </SettingsNotice>
        </div>
      </SettingsGroup>
    </div>
  );
}
