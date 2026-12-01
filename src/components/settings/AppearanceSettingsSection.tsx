import { useState } from 'react';
import { saveSettings } from '../../services/tauriBridge';
import type { AppThemeMode, ColorblindMode, UserSettings } from '../../types/coaching';
import { M3SegmentedButton, type M3SegmentedOption } from '../m3';
import {
  SEG_CONTRAST_CLASS,
  SettingsGroup,
  SettingsRow,
  type SettingsNotifier,
} from './AccountSettingsSection';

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

export interface AppearanceSettingsSectionProps {
  settings: UserSettings;
  notify: SettingsNotifier;
  onSettingsChanged: (next: UserSettings) => void;
}

export function describeAppearance(settings: UserSettings): string {
  const themeLabel =
    settings.theme === 'high-contrast'
      ? 'High Contrast'
      : settings.theme === 'light'
        ? 'Light'
        : settings.theme === 'system'
          ? 'System'
          : 'Dark';
  const scale = [90, 100, 115, 130].includes(settings.textScalePct ?? 100)
    ? (settings.textScalePct ?? 100)
    : 100;
  return `${themeLabel} · ${scale}% text`;
}

export function AppearanceSettingsSection({
  settings,
  notify,
  onSettingsChanged,
}: AppearanceSettingsSectionProps) {
  const [saving, setSaving] = useState(false);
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

  async function persist(patch: Partial<UserSettings>, message: string) {
    if (saving) return;
    setSaving(true);
    notify.clear();
    const next: UserSettings = { ...settings, ...patch };
    try {
      await saveSettings(next);
      onSettingsChanged(next);
      notify.status(message);
    } catch (err) {
      notify.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <SettingsGroup
        title="Theme & Visual Accessibility"
        description="Customize companion contrast, Okabe-Ito colorblind palettes, global text scaling, and HUD focus goal behavior."
      >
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
      </SettingsGroup>
    </div>
  );
}
