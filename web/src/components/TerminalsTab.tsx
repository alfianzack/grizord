'use client';

import { TerminalGrid } from './TerminalGrid';

function folderName(cwd: string): string {
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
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
      <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
        Shells are only available in the desktop app.
      </p>
    );
  }

  if (terminalIds.length === 0) {
    return (
      // A real button, not just a hint: with no tiles there is no footer tile
      // either, and a mouse-only operator would have no way to open the first.
      <div className="flex items-center gap-3 text-sm text-[var(--color-on-bg)]">
        <button
          type="button"
          onClick={onOpen}
          className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black"
        >
          + New terminal
        </button>
        <span>
          No terminals here yet. Open one (or press <kbd>Ctrl</kbd>+<kbd>N</kbd>).
        </span>
      </div>
    );
  }

  const items = terminalIds.map((id) => {
    const cwd = cwdById[id] ?? '';
    return { id, title: cwd ? folderName(cwd) : 'shell', subtitle: cwd };
  });

  return (
    <TerminalGrid
      items={items}
      onClose={onClose}
      footer={(
        <button
          type="button"
          onClick={onOpen}
          className="flex h-[22rem] items-center justify-center rounded-lg border border-dashed border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          + New terminal
        </button>
      )}
    />
  );
}
