import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Command, Search, X } from 'lucide-react';

export interface CommandPaletteItem {
  id: string;
  label: string;
  category: 'Navigate' | 'Action';
  shortcut?: string;
  keywords?: string[];
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  items: CommandPaletteItem[];
  onClose: () => void;
}

function fuzzyScore(query: string, item: CommandPaletteItem): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const haystack = [item.label, item.category, ...(item.keywords ?? [])].join(' ').toLowerCase();
  if (haystack.includes(q)) {
    return item.label.toLowerCase().startsWith(q) ? 100 : 80;
  }
  let qi = 0;
  for (let i = 0; i < haystack.length && qi < q.length; i += 1) {
    if (haystack[i] === q[qi]) {
      qi += 1;
    }
  }
  return qi === q.length ? 40 : 0;
}

/**
 * Keyboard-first quick switcher & action palette (`Ctrl+K` or `?` outside inputs).
 */
export function CommandPalette({ open, items, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const optionRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const listboxId = 'bj-command-palette-listbox';

  const filtered = useMemo(() => {
    const scored = items
      .map((item) => ({ item, score: fuzzyScore(query, item) }))
      .filter((entry) => entry.score > 0);
    scored.sort((a, b) => b.score - a.score);
    return scored.map((entry) => entry.item);
  }, [items, query]);

  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        previousFocusRef.current?.focus?.();
        previousFocusRef.current = null;
      }
      return;
    }
    wasOpenRef.current = true;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setSelectedIdx(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (selectedIdx >= filtered.length) {
      setSelectedIdx(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, selectedIdx]);

  useEffect(() => {
    if (!open) return;
    const activeItem = filtered[selectedIdx];
    if (activeItem) {
      optionRefs.current.get(activeItem.id)?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [open, selectedIdx, filtered]);

  if (!open) return null;

  function executeItem(item: CommandPaletteItem) {
    onClose();
    item.run();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Tab' && dialogRef.current) {
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusables.length > 0) {
        e.preventDefault();
        const currentIndex = focusables.indexOf(document.activeElement as HTMLElement);
        const delta = e.shiftKey ? -1 : 1;
        const nextIndex =
          currentIndex < 0
            ? 0
            : (currentIndex + delta + focusables.length) % focusables.length;
        focusables[nextIndex]?.focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIdx((prev) => (prev + 1) % filtered.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIdx((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === 'Enter' && filtered[selectedIdx]) {
      e.preventDefault();
      executeItem(filtered[selectedIdx]);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-20 px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleKeyDown}
        className="w-full max-w-lg overflow-hidden rounded-[20px] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--md-sys-color-outline-variant)] px-4 py-3">
          <Search aria-hidden className="h-4 w-4 shrink-0 text-[var(--md-sys-color-primary)]" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              filtered[selectedIdx] ? `cmd-opt-${filtered[selectedIdx].id}` : undefined
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            placeholder="Jump to view or run action (Ctrl+K)..."
            aria-label="Search commands and tabs"
            className="m3-body-l w-full bg-transparent text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)] focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close command palette"
            onClick={onClose}
            className="m3-icon-btn m3-state h-8 w-8 text-[var(--md-sys-color-on-surface-variant)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul id={listboxId} role="listbox" aria-label="Matching commands" className="max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <li className="m3-body-m px-3 py-6 text-center text-[var(--md-sys-color-on-surface-variant)]">
              No matching commands found.
            </li>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === selectedIdx;
              return (
                <li
                  key={item.id}
                  id={`cmd-opt-${item.id}`}
                  role="option"
                  aria-selected={active}
                  ref={(el) => {
                    if (el) optionRefs.current.set(item.id, el);
                    else optionRefs.current.delete(item.id);
                  }}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => executeItem(item)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                    active
                      ? 'bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]'
                      : 'hover:bg-[var(--md-sys-color-surface-container-highest)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Command aria-hidden className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    <div className="min-w-0">
                      <div className="m3-label-l truncate font-semibold">{item.label}</div>
                      <div className="m3-label-m text-[var(--md-sys-color-on-surface-variant)]">
                        {item.category}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {item.shortcut && (
                      <kbd className="rounded border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface)] px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                        {item.shortcut}
                      </kbd>
                    )}
                    <ArrowRight aria-hidden className="h-3.5 w-3.5 opacity-60" />
                  </div>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
