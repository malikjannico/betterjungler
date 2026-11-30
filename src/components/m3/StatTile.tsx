import type { ReactNode } from 'react';
import { cx } from './cx';

export type StatTileTone = 'default' | 'positive' | 'warning' | 'danger';

export interface StatTileProps {
  label: string;
  value: ReactNode;
  delta?: string | null;
  tone?: StatTileTone;
  subtitle?: string | null;
  className?: string;
}

const VALUE_TONE_CLASS: Record<StatTileTone, string> = {
  default: 'text-[var(--md-sys-color-on-surface)]',
  positive: 'text-[var(--md-ext-success)]',
  warning: 'text-[var(--md-ext-warning)]',
  danger: 'text-[var(--md-sys-color-error)]',
};

const DELTA_TONE_CLASS: Record<StatTileTone, string> = {
  default: 'bg-[var(--md-sys-color-surface-container-highest)] text-[var(--md-sys-color-on-surface-variant)]',
  positive: 'bg-[var(--md-ext-success-container)] text-[var(--md-ext-on-success-container)]',
  warning: 'bg-[var(--md-ext-warning-container)] text-[var(--md-ext-on-warning-container)]',
  danger: 'bg-[var(--md-sys-color-error-container)] text-[var(--md-sys-color-on-error-container)]',
};

/** Compact KPI stat tile using tabular numerals and semantic M3 tokens. */
export function StatTile({
  label,
  value,
  delta,
  tone = 'default',
  subtitle,
  className,
}: StatTileProps) {
  return (
    <div
      className={cx(
        'rounded-[var(--md-sys-shape-corner-medium)] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-3 py-2.5',
        className
      )}
    >
      <div className="m3-label-m text-[var(--md-sys-color-on-surface-variant)]">{label}</div>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <span className={cx('m3-title-l num font-bold', VALUE_TONE_CLASS[tone])}>{value}</span>
        {delta && (
          <span
            className={cx(
              'm3-label-m num rounded-full px-2 py-0.5 font-semibold',
              DELTA_TONE_CLASS[tone]
            )}
          >
            {delta}
          </span>
        )}
      </div>
      {subtitle && (
        <div className="m3-body-s mt-0.5 text-[var(--md-sys-color-on-surface-variant)]">{subtitle}</div>
      )}
    </div>
  );
}
