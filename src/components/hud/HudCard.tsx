import type { ReactNode } from 'react';

interface HudCardProps {
  children: ReactNode;
  className?: string;
  urgent?: boolean;
  pill?: boolean;
  testId?: string;
}

/**
 * Sharp broadcast-inspired translucent HUD plate with single-layer alpha via --hud-alpha
 * and accessible colorblind-safe outer ring on urgent telemetry.
 */
export function HudCard({
  children,
  className = '',
  urgent = false,
  pill = false,
  testId,
}: HudCardProps) {
  return (
    <div
      data-testid={testId}
      className={`hud-card text-xs text-white/[0.95] ${
        pill ? 'rounded-[4px]' : ''
      } ${urgent ? 'ring-1 ring-[var(--bj-warning,#f59e0b)]/85' : ''} ${className}`}
    >
      {children}
    </div>
  );
}
