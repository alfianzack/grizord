'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { TerminalPane } from './TerminalPane';

function folderName(cwd: string): string {
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
}

function columnsFor(n: number): string {
  if (n <= 1) return 'grid-cols-1';
  if (n <= 4) return 'grid-cols-2';
  return 'grid-cols-3';
}

export function TerminalsTab({
  terminalIds, cwdById, desktop, onOpen, onClose,
}: {
  terminalIds: string[];
  cwdById: Record<string, string>;
  desktop: boolean;
  onOpen: () => void;
  onClose: (terminalId: string) => void;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // A focused terminal that has been closed must not leave the tab stuck in a
  // layout with nothing in the big slot.
  const focused = focusedId && terminalIds.includes(focusedId) ? focusedId : null;
  useEffect(() => {
    if (focusedId && !terminalIds.includes(focusedId)) setFocusedId(null);
  }, [focusedId, terminalIds]);

  useEffect(() => {
    if (!focused) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocusedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focused]);

  if (!desktop) {
    return (
      <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
        Shells are only available in the desktop app.
      </p>
    );
  }

  if (terminalIds.length === 0) {
    return (
      <p className="text-sm text-[var(--color-on-bg)]">
        No terminals in this tab. Hit <strong>+ New terminal</strong> (or <kbd>Ctrl</kbd>+
        <kbd>N</kbd>) to open a shell in a folder.
      </p>
    );
  }

  const sidebarCount = focused ? terminalIds.length - 1 : 0;

  /**
   * Both layouts render the SAME flat list of tiles in the same parent, placed
   * by CSS. Splitting them into a big element and a sidebar element would make
   * React unmount and remount a pane when it moves between the two, tearing
   * down xterm and blanking what is on screen.
   */
  const containerStyle: CSSProperties | undefined = focused
    ? {
        gridTemplateColumns: '1fr 18rem',
        gridTemplateRows: `repeat(${Math.max(sidebarCount, 1)}, minmax(9rem, 1fr))`,
        height: 'calc(100vh - 9rem)',
      }
    : undefined;

  return (
    <div
      className={focused ? 'grid gap-3' : `grid gap-3 ${columnsFor(terminalIds.length)}`}
      style={containerStyle}
    >
      {terminalIds.map((id) => {
        const cwd = cwdById[id] ?? '';
        const isBig = id === focused;

        const tileStyle: CSSProperties | undefined = focused
          ? isBig
            ? { gridColumn: 1, gridRow: '1 / -1', minHeight: 0 }
            : { gridColumn: 2, minHeight: 0 }
          : undefined;

        return (
          <section
            key={id}
            style={tileStyle}
            className={`flex flex-col overflow-hidden rounded-lg border bg-[var(--color-panel)] ${
              isBig ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'
            } ${focused ? '' : 'h-[22rem]'}`}
          >
            <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2 text-sm">
              <span aria-hidden className="text-[var(--color-muted)]">$</span>
              <span className="truncate font-medium">{cwd ? folderName(cwd) : 'shell'}</span>
              {(!focused || isBig) && (
                <span className="truncate text-xs text-[var(--color-muted)]">{cwd}</span>
              )}
              <button
                type="button"
                onClick={() => setFocusedId(isBig ? null : id)}
                title={isBig ? 'Small mode (Esc)' : 'Big mode'}
                aria-label={isBig ? 'small mode' : 'big mode'}
                className="ml-auto shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                {isBig ? '⤡' : '⤢'}
              </button>
              <button
                type="button"
                onClick={() => onClose(id)}
                title="close terminal"
                aria-label={`close ${cwd ? folderName(cwd) : 'shell'}`}
                className="shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                ✕
              </button>
            </header>
            <div className="min-h-0 flex-1 bg-[var(--terminal-bg)] p-1">
              <TerminalPane sessionId={id} />
            </div>
          </section>
        );
      })}

      {!focused && (
        <button
          type="button"
          onClick={onOpen}
          className="flex h-[22rem] items-center justify-center rounded-lg border border-dashed border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          + New terminal
        </button>
      )}
    </div>
  );
}
