import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './cx';

export interface M3SegmentedOption<T extends string> {
  value: T;
  label: string;
  badge?: string;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
}

export interface M3SegmentedButtonProps<T extends string> {
  options: ReadonlyArray<M3SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  /** Stretch segments to fill the container width. */
  fullWidth?: boolean;
  className?: string;
}

/** M3 Expressive connected button group (single-select radiogroup). */
export function M3SegmentedButton<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  className,
}: M3SegmentedButtonProps<T>) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const firstEnabledIdx = options.findIndex((o) => !o.disabled);

  function handleKeyDown(idx: number, e: KeyboardEvent<HTMLButtonElement>) {
    let dir = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') dir = 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') dir = -1;
    else if (e.key === 'Home') dir = 99;
    else if (e.key === 'End') dir = -99;
    else return;

    e.preventDefault();
    const enabledIndices = options
      .map((opt, i) => (opt.disabled ? -1 : i))
      .filter((i) => i >= 0);
    if (enabledIndices.length === 0) return;

    let nextIdx = enabledIndices[0]!;
    if (dir === 99) {
      nextIdx = enabledIndices[0]!;
    } else if (dir === -99) {
      nextIdx = enabledIndices[enabledIndices.length - 1]!;
    } else {
      const curPos = enabledIndices.indexOf(idx);
      const basePos = curPos >= 0 ? curPos : 0;
      nextIdx = enabledIndices[(basePos + dir + enabledIndices.length) % enabledIndices.length]!;
    }

    btnRefs.current[nextIdx]?.focus();
    const targetOpt = options[nextIdx];
    if (targetOpt && targetOpt.value !== value) {
      onChange(targetOpt.value);
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cx('m3-seg', size === 'sm' && 'm3-seg--sm', fullWidth && 'm3-seg--full', className)}
    >
      {options.map((option, idx) => {
        const selected = option.value === value;
        const isTabStop = selected || (value === undefined && idx === firstEnabledIdx);
        return (
          <button
            key={option.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={option.disabled ? -1 : isTabStop || idx === firstEnabledIdx && !options.some((o) => o.value === value) ? 0 : -1}
            disabled={option.disabled}
            title={option.title}
            onKeyDown={(e) => handleKeyDown(idx, e)}
            onClick={() => {
              if (!selected) onChange(option.value);
            }}
            className="m3-seg__btn m3-state"
          >
            {option.icon}
            <span className="truncate">{option.label}</span>
            {option.badge !== undefined && <span className="m3-seg__badge">{option.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
