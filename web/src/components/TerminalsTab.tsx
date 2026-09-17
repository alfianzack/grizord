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
      <p className="text-sm text-[var(--color-on-bg)]">
        No terminals in this tab. Hit <strong>+ New terminal</strong> (or <kbd>Ctrl</kbd>+
        <kbd>N</kbd>) to open a shell in a folder.
      </p>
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
