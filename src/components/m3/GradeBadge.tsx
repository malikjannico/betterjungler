import { cx } from './cx';

export type BadgeGrade = 'S' | 'A' | 'B' | 'C' | 'D' | 'N/A';

export interface GradeBadgeProps {
  grade: BadgeGrade;
  kind?: 'jungle' | 'adc' | 'off_role';
  size?: 'sm' | 'md';
  title?: string;
  className?: string;
}

function gradeClasses(grade: BadgeGrade): string {
  switch (grade) {
    case 'S':
      return 'bg-[color:var(--md-ext-warning-container)] text-[color:var(--md-ext-on-warning-container)]';
    case 'A':
      return 'bg-[color:var(--md-ext-success-container)] text-[color:var(--md-ext-on-success-container)]';
    case 'B':
      return 'bg-[color:var(--md-sys-color-secondary-container)] text-[color:var(--md-sys-color-on-secondary-container)]';
    case 'N/A':
      return 'bg-[color:var(--md-sys-color-surface-container-highest)] text-[color:var(--md-sys-color-on-surface)]';
    default:
      return 'bg-[color:var(--md-sys-color-error-container)] text-[color:var(--md-sys-color-on-error-container)]';
  }
}

/** Semantic Material 3 badge displaying a single post-game performance grade. */
export function GradeBadge({
  grade,
  kind,
  size = 'md',
  title,
  className,
}: GradeBadgeProps) {
  const effectiveTitle =
    title ?? (kind === 'off_role' ? 'Scoreboard only · no grade for off-role games' : 'Match grade');
  const ariaLabel =
    kind === 'off_role' || grade === 'N/A'
      ? 'Grade N/A (scoreboard only)'
      : `Grade ${grade}`;

  return (
    <span
      title={effectiveTitle}
      aria-label={ariaLabel}
      className={cx(
        'num grid shrink-0 place-items-center rounded-[var(--md-sys-shape-corner-medium)] font-extrabold',
        size === 'sm' ? 'm3-label-m h-7 min-w-7 px-1.5' : 'm3-title-s h-9 min-w-9 px-1.5',
        gradeClasses(grade),
        className
      )}
    >
      {grade}
    </span>
  );
}
