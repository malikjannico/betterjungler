import type { ReactNode } from 'react';

interface HudCardProps {
  children: ReactNode;
  className?: string;
  urgent?: boolean;
  pill?: boolean;
  dimmed?: boolean;
  testId?: string;
}

/**
 * Broadcast-inspired translucent HUD plate backed by shared tokens.css custom properties,
 * Okabe-Ito urgent edge ring, idle dimming, and 150ms cross-fade state transitions.
 */
export function HudCard({
  children,
  className = '',
  urgent = false,
  pill = false,
  dimmed = false,
  testId,
}: HudCardProps) {
  return (
    <div
      data-testid={testId}
      className={`hud-plate text-xs text-[var(--hud-text-1,#eef4f2)] transition-opacity duration-150 ${
        pill ? 'rounded-[8px]' : ''
      } ${urgent ? 'ring-1 ring-[var(--hud-state-caution,#fbbf24)]/85' : ''} ${
        dimmed ? 'opacity-80' : 'opacity-100'
      } ${className}`}
    >
      {children}
    </div>
  );
}
