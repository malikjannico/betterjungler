import { useState } from 'react';
import { Crosshair, Trees } from 'lucide-react';
import { saveSettings } from '../../services/tauriBridge';
import type { AppThemeMode, CoachedRole, ColorblindMode, UserSettings } from '../../types/coaching';
import { M3Chip, M3SegmentedButton, type M3SegmentedOption } from '../m3';
import {
  SEG_CONTRAST_CLASS,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSwitch,
  type SettingsNotifier,
} from './AccountSettingsSection';

type PrimaryRoleOption = CoachedRole | 'top' | 'mid' | 'support';
type SecondaryRoleOption = CoachedRole | 'none';

export const ROLE_LABELS: Record<CoachedRole, string> = {
  jungle: 'Jungle',
  bottom: 'ADC',
};

const COMING_LATER = 'Coming later · Universal live fundamentals shown in-game';

const PRIMARY_OPTIONS: ReadonlyArray<M3SegmentedOption<PrimaryRoleOption>> = [
  { value: 'jungle', label: 'Jungle', icon: <Trees aria-hidden /> },
  { value: 'bottom', label: 'ADC', icon: <Crosshair aria-hidden /> },
  { value: 'top', label: 'Top', disabled: true, title: COMING_LATER },
  { value: 'mid', label: 'Mid', disabled: true, title: COMING_LATER },
  { value: 'support', label: 'Support', disabled: true, title: COMING_LATER },
];

const THEME_OPTIONS: ReadonlyArray<M3SegmentedOption<AppThemeMode>> = [
  { value: 'dark', label: 'Dark (Default)' },
  { value: 'high-contrast', label: 'High Contrast' },
  { value: 'light', label: 'Light' },
  { value: 'system', label: 'System' },
];

const COLORBLIND_OPTIONS: ReadonlyArray<M3SegmentedOption<ColorblindMode>> = [
  { value: 'none', label: 'Standard' },
  { value: 'deuteranopia', label: 'Deuteranopia' },
  { value: 'protanopia', label: 'Protanopia' },
  { value: 'tritanopia', label: 'Tritanopia' },
];

const TEXT_SCALE_OPTIONS: ReadonlyArray<M3SegmentedOption<'90' | '100' | '115' | '130'>> = [
  { value: '90', label: '90%' },
  { value: '100', label: '100%' },
  { value: '115', label: '115%' },
  { value: '130', label: '130%' },
];

const FADE_STREAK_OPTIONS: ReadonlyArray<M3SegmentedOption<'0' | '3' | '5' | '8'>> = [
  { value: '0', label: 'Always Full' },
  { value: '3', label: '3 Wins' },
  { value: '5', label: '5 Wins' },
  { value: '8', label: '8 Wins' },
];

/** Category-list summary, e.g. "Jungle Primary · ADC Secondary". */
export function describeRoles(settings: UserSettings): string {
  const primary = settings.primaryRole ?? 'jungle';
  const secondary = settings.secondaryRole;
  const base = `${ROLE_LABELS[primary]} Primary`;
  return secondary && secondary !== primary ? `${base} · ${ROLE_LABELS[secondary]} Secondary` : base;
}

export interface RolesSettingsSectionProps {
  settings: UserSettings;
  notify: SettingsNotifier;
  onSettingsChanged: (next: UserSettings) => void;
}

export function RolesSettingsSection({ settings, notify, onSettingsChanged }: RolesSettingsSectionProps) {
  const [saving, setSaving] = useState(false);
  const primaryRole: CoachedRole = settings.primaryRole ?? 'jungle';
  const secondaryRole: CoachedRole | undefined =
    settings.secondaryRole && settings.secondaryRole !== primaryRole ? settings.secondaryRole : undefined;
  const autoDetectRole = settings.autoDetectRole !== false;
  const autoSwitchTabs = settings.autoSwitchTabs !== false;
  const showAdaptiveBuilds = settings.showAdaptiveBuilds !== false;
  const theme: AppThemeMode = settings.theme ?? 'dark';
  const colorblindMode: ColorblindMode = settings.colorblindMode ?? 'none';
  const textScaleVal = (
    [90, 100, 115, 130].includes(settings.textScalePct ?? 100)
      ? String(settings.textScalePct ?? 100)
      : '100'
  ) as '90' | '100' | '115' | '130';
  const fadeStreakVal = (
    [0, 3, 5, 8].includes(settings.hudFocusFadeStreak ?? 3)
      ? String(settings.hudFocusFadeStreak ?? 3)
      : '3'
  ) as '0' | '3' | '5' | '8';

  /** Preferences apply instantly with optimistic update + rollback on failure. */
  function persist(patch: Partial<UserSettings>, message = 'Role & interface preferences saved.') {
    const previous = settings;
    const next: UserSettings = { ...settings, ...patch };
    notify.clear();
    setSaving(true);
    onSettingsChanged(next);
    void saveSettings(next)
      .then(() => {
        notify.status(message);
      })
      .catch((err) => {
        onSettingsChanged(previous);
        notify.error(err instanceof Error ? err.message : 'Failed to save preferences.');
      })
      .finally(() => setSaving(false));
  }

  const secondaryOptions: ReadonlyArray<M3SegmentedOption<SecondaryRoleOption>> = [
    { value: 'none', label: 'None' },
    {
      value: 'jungle',
      label: 'Jungle',
      icon: <Trees aria-hidden />,
      disabled: primaryRole === 'jungle',
      title: primaryRole === 'jungle' ? 'Already your primary role' : undefined,
    },
    {
      value: 'bottom',
      label: 'ADC',
      icon: <Crosshair aria-hidden />,
      disabled: primaryRole === 'bottom',
      title: primaryRole === 'bottom' ? 'Already your primary role' : undefined,
    },
  ];

  return (
    <div className="space-y-3">
      <SettingsGroup
        title="Coached Roles"
        description="BetterJungler deep-coaches Jungle and ADC. Changes apply instantly."
        aside={
          <M3Chip
            tone="primary"
            size="sm"
            label={saving ? 'Saving…' : describeRoles({ ...settings, secondaryRole })}
          />
        }
      >
        <SettingsRow
          label="Primary Role"
          description="Default coaching pack, KPIs and benchmarks."
          stacked
        >
          <M3SegmentedButton<PrimaryRoleOption>
            ariaLabel="Primary Role"
            options={PRIMARY_OPTIONS}
            value={primaryRole}
            className={SEG_CONTRAST_CLASS}
            onChange={(value) => {
              if (value !== 'jungle' && value !== 'bottom') return;
              const nextSecondary =
                secondaryRole === value ? primaryRole : secondaryRole;
              persist(
                { primaryRole: value, secondaryRole: nextSecondary, autoDetectRole },
                'Role preferences saved.'
              );
            }}
          />
          <p className="m3-body-s m3-muted">
            Top, Mid &amp; Support: {COMING_LATER}.
          </p>
        </SettingsRow>

        <SettingsRow
          label="Secondary Role"
          description="Used when you are filled or swap roles in Champ Select."
          stacked
        >
          <M3SegmentedButton<SecondaryRoleOption>
            ariaLabel="Secondary Role"
            options={secondaryOptions}
            value={secondaryRole ?? 'none'}
            className={SEG_CONTRAST_CLASS}
            onChange={(value) =>
              persist(
                {
                  primaryRole,
                  secondaryRole: value === 'none' ? undefined : value,
                  autoDetectRole,
                },
                'Role preferences saved.'
              )
            }
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title="Detection & App Preferences">
        <SettingsRow
          label="Auto-detect role from Champ Select & Live Game"
          description="Reads your assigned position via the LCU / Live Client Data and switches the coaching pack automatically. Off-role games show universal CS, 14:00 plate & objective telemetry."
        >
          <SettingsSwitch
            ariaLabel="Auto-detect role from Champ Select & Live Game"
            checked={autoDetectRole}
            onChange={(next) =>
              persist({ primaryRole, secondaryRole, autoDetectRole: next }, 'Role preferences saved.')
            }
          />
        </SettingsRow>
        {!autoDetectRole && (
          <div className="px-2 pb-2">
            <SettingsNotice tone="info">
              Manual mode: the {ROLE_LABELS[primaryRole]} coaching pack is used for every game
              until you switch roles here.
            </SettingsNotice>
          </div>
        )}

        <SettingsRow
          label="Theme"
          description="Switch between Rift Teal Dark, WCAG High-Contrast Dark, Light, or follow Windows System theme."
          stacked
        >
          <M3SegmentedButton<AppThemeMode>
            ariaLabel="App Theme"
            size="sm"
            options={THEME_OPTIONS}
            value={theme}
            className={SEG_CONTRAST_CLASS}
            onChange={(nextTheme) => persist({ theme: nextTheme }, 'Theme preference saved.')}
          />
        </SettingsRow>

        <SettingsRow
          label="Colorblind Palette"
          description="Okabe-Ito verified status and team palette synchronized across companion and live HUD."
          stacked
        >
          <M3SegmentedButton<ColorblindMode>
            ariaLabel="Colorblind Palette"
            size="sm"
            options={COLORBLIND_OPTIONS}
            value={colorblindMode}
            className={SEG_CONTRAST_CLASS}
            onChange={(nextCb) =>
              persist({ colorblindMode: nextCb }, 'Colorblind palette preference saved.')
            }
          />
        </SettingsRow>

        <SettingsRow
          label="UI Text Scale"
          description="Scales text size globally across companion views and HUD labels (90%–130%)."
          stacked
        >
          <M3SegmentedButton<'90' | '100' | '115' | '130'>
            ariaLabel="UI Text Scale"
            size="sm"
            options={TEXT_SCALE_OPTIONS}
            value={textScaleVal}
            className={SEG_CONTRAST_CLASS}
            onChange={(val) =>
              persist({ textScalePct: Number(val) }, 'Text scale preference saved.')
            }
          />
        </SettingsRow>

        <SettingsRow
          label="HUD Focus Goal Fade Threshold"
          description="Condenses the in-game Focus Goal banner to a minimal pill after N consecutive successful focus check-ins."
          stacked
        >
          <M3SegmentedButton<'0' | '3' | '5' | '8'>
            ariaLabel="HUD Focus Goal Fade Threshold"
            size="sm"
            options={FADE_STREAK_OPTIONS}
            value={fadeStreakVal}
            className={SEG_CONTRAST_CLASS}
            onChange={(val) =>
              persist({ hudFocusFadeStreak: Number(val) }, 'Focus scaffold fade threshold saved.')
            }
          />
        </SettingsRow>

        <SettingsRow
          label="Auto-switch tabs on game phase change"
          description="Automatically jumps between Champ Select, Win Plan, Live Coach, and Post-Game when League transitions."
        >
          <SettingsSwitch
            ariaLabel="Auto-switch tabs on game phase change"
            checked={autoSwitchTabs}
            onChange={(next) => persist({ autoSwitchTabs: next }, 'Tab switching preference saved.')}
          />
        </SettingsRow>

        <SettingsRow
          label="Show live adaptive build suggestions"
          description="Display reactive item pivots and next-buy cards during live matches (can be disabled for clean Riot-conservative telemetry)."
        >
          <SettingsSwitch
            ariaLabel="Show live adaptive build suggestions"
            checked={showAdaptiveBuilds}
            onChange={(next) => persist({ showAdaptiveBuilds: next }, 'Build preference saved.')}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
