'use client';

import { TerminalPane } from './TerminalPane';

function folderName(cwd: string): string {
  const parts = cwd.replace(/[\/]+$/, '').split(/[\/]/);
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
  if (!desktop) {
    return (
      <p className="rounded bg-[#0e0c0b] px-3 py-2 text-sm text-[var(--color-muted)]">
        Shells are only available in the desktop app.
      </p>
    );
  }

  if (terminalIds.length === 0) {
    return (
      <p className="text-sm text-[#2a1a06]">
        No terminals in this tab. Hit <strong>+ New terminal</strong> (or <kbd>Ctrl</kbd>+
        <kbd>N</kbd>) to open a shell in a folder.
      </p>
    );
  }

  return (
    <div className={`grid gap-3 ${columnsFor(terminalIds.length)}`}>
      {terminalIds.map((id) => {
        const cwd = cwdById[id] ?? '';
        return (
          <section
            key={id}
            className="flex h-[22rem] flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)]"
          >
            <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2 text-sm">
              <span aria-hidden className="text-[var(--color-muted)]">$</span>
              <span className="font-medium">{cwd ? folderName(cwd) : 'shell'}</span>
              <span className="truncate text-xs text-[var(--color-muted)]">{cwd}</span>
              <button
                type="button"
                onClick={() => onClose(id)}
                title="close terminal"
                className="ml-auto shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                ✕
              </button>
            </header>
            <div className="min-h-0 flex-1 bg-black p-1">
              <TerminalPane sessionId={id} />
            </div>
          </section>
        );
      })}
      <button
        type="button"
        onClick={onOpen}
        className="flex h-[22rem] items-center justify-center rounded-lg border border-dashed border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]"
      >
        + New terminal
      </button>
    </div>
  );
}
