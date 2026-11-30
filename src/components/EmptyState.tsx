import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { M3Button, M3Card } from './m3';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
  };
  children?: ReactNode;
}

/**
 * Calm, top-left aligned M3 surface empty state used across all gated views.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  children,
}: EmptyStateProps) {
  return (
    <M3Card variant="module" className="!p-6 text-left">
      <div className="flex items-start gap-3.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <h2 className="m3-title-m text-[var(--md-sys-color-on-surface)]">{title}</h2>
          <p className="m3-body-m m3-muted max-w-xl">{description}</p>
          {children}
          {action && (
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <M3Button
                variant="filled"
                size="sm"
                disabled={action.disabled}
                onClick={action.onClick}
              >
                {action.label}
              </M3Button>
            </div>
          )}
        </div>
      </div>
    </M3Card>
  );
}
