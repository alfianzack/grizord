'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { TerminalPane } from './TerminalPane';

/**
 * The tiling grid, shared by the local-terminal tabs and the Connection tab.
 *
 * Both layouts render the SAME flat list of tiles in the same parent, placed by
 * CSS. Splitting them into a big element and a sidebar element would make React
 * unmount and remount a pane when it moves between the two, tearing down xterm
 * and blanking what is on screen.
 */

export interface GridItem {
  id: string;
  title: string;
  subtitle?: string;
  /**
   * Overrides the pane's default "restart in place" on exit.
   *
   * Omitted: the pane falls back to `bridge.pty.restart`, right for a local
   * shell. A function: used instead, labeled "reconnect" — a remote shell has
   * no command to re-run, so ConnectionsTab wires this to kill the dead pane
   * and connect the same connection again. `null`: no control at all — used
   * when a remote pane's connection cannot be resolved, since a button that
   * cannot work must not be shown.
   */
  onRestart?: (() => void) | null;
}

function columnsFor(n: number): string {
  if (n <= 1) return 'grid-cols-1';
  if (n <= 4) return 'grid-cols-2';
  return 'grid-cols-3';
}

export function TerminalGrid({
  items, onClose, footer,
}: {
  items: GridItem[];
  onClose: (id: string) => void;
  footer?: ReactNode;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // A focused tile that has been closed must not leave the grid stuck in a
  // layout with nothing in the big slot.
  const focused = focusedId && items.some((i) => i.id === focusedId) ? focusedId : null;
  useEffect(() => {
    if (focusedId && !items.some((i) => i.id === focusedId)) setFocusedId(null);
  }, [focusedId, items]);

  useEffect(() => {
    if (!focused) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocusedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focused]);

  const sidebarCount = focused ? items.length - 1 : 0;

  const containerStyle: CSSProperties | undefined = focused
    ? {
        gridTemplateColumns: '1fr 18rem',
        gridTemplateRows: `repeat(${Math.max(sidebarCount, 1)}, minmax(9rem, 1fr))`,
        height: 'calc(100vh - 9rem)',
      }
    : undefined;

  return (
    <div
      className={focused ? 'grid gap-3' : `grid gap-3 ${columnsFor(items.length)}`}
      style={containerStyle}
    >
      {items.map((item) => {
        const isBig = item.id === focused;

        const tileStyle: CSSProperties | undefined = focused
          ? isBig
            ? { gridColumn: 1, gridRow: '1 / -1', minHeight: 0 }
            : { gridColumn: 2, minHeight: 0 }
          : undefined;

        return (
          <section
            key={item.id}
            style={tileStyle}
            className={`flex flex-col overflow-hidden rounded-lg border bg-[var(--color-panel)] ${
              isBig ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'
            } ${focused ? '' : 'h-[22rem]'}`}
          >
            <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2 text-sm">
              <span aria-hidden className="text-[var(--color-muted)]">$</span>
              <span className="truncate font-medium">{item.title}</span>
              {(!focused || isBig) && item.subtitle && (
                <span className="truncate text-xs text-[var(--color-muted)]">{item.subtitle}</span>
              )}
              <button
                type="button"
                onClick={() => setFocusedId(isBig ? null : item.id)}
                title={isBig ? 'Small mode (Esc)' : 'Big mode'}
                aria-label={`${isBig ? 'small' : 'big'} mode for ${item.title}`}
                className="ml-auto shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                {isBig ? '⤡' : '⤢'}
              </button>
              <button
                type="button"
                onClick={() => onClose(item.id)}
                title="close terminal"
                aria-label={`close ${item.title}`}
                className="shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                ✕
              </button>
            </header>
            <div className="min-h-0 flex-1 bg-[var(--terminal-bg)] p-1">
              <TerminalPane sessionId={item.id} onRestart={item.onRestart} />
            </div>
          </section>
        );
      })}

      {!focused && footer}
    </div>
  );
}
