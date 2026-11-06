'use client';

import { TerminalGrid, type GridItem } from './TerminalGrid';
import { ConnectionForm } from './ConnectionForm';
import { draftFrom, emptyDraft } from '@/lib/connections';
import type { Connections } from '@/lib/useConnections';

/** The main area: forms, dialogs, errors and the grid of open remote panes. */
export function ConnectionsPanes({ c }: { c: Connections }) {
  const { desktop, error, mode, saving, deleting, typed, setTyped, open, connect, save, remove, reconnect, reconnectable, closePane } = c;

  if (!desktop) {
    return (
      <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
        Connections are only available in the desktop app.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">
          {error}
        </p>
      )}

      {mode.kind === 'new' && (
        <ConnectionForm
          initial={emptyDraft()}
          isEdit={false}
          busy={saving}
          onCancel={() => c.setMode({ kind: 'idle' })}
          onSubmit={(d) => void save(d)}
        />
      )}

      {mode.kind === 'edit' && (
        <ConnectionForm
          key={mode.connection.id}
          initial={draftFrom(mode.connection)}
          isEdit
          busy={saving}
          onCancel={() => c.setMode({ kind: 'idle' })}
          onSubmit={(d) => void save(d)}
        />
      )}

      {mode.kind === 'delete' && (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 text-sm">
          <p>Delete the connection <strong>{mode.connection.name}</strong>?</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void remove(mode.connection)}
              disabled={deleting}
              className="rounded bg-[var(--color-err)] px-3 py-1.5 text-xs font-medium text-black disabled:opacity-50"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => c.setMode({ kind: 'idle' })}
              className="rounded px-3 py-1.5 text-xs text-[var(--color-muted)]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode.kind === 'password' && (
        <form
          onSubmit={(e) => { e.preventDefault(); void connect(mode.connection, typed); }}
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 text-sm"
        >
          <label className="block text-xs text-[var(--color-muted)]">
            Password for {mode.connection.name}
            <input
              autoFocus
              type="password"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="mt-1 w-full rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm outline-none focus:border-[var(--color-accent)] sm:w-64"
            />
          </label>
          <p className="mt-1 text-xs text-[var(--color-muted)]">Used for this connection only; not saved.</p>
          <div className="mt-2 flex gap-2">
            <button
              type="submit"
              className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black"
            >
              Connect
            </button>
            <button
              type="button"
              onClick={() => { c.setMode({ kind: 'idle' }); setTyped(''); }}
              className="rounded px-3 py-1.5 text-xs text-[var(--color-muted)]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {open.length === 0 ? (
        <p className="text-sm text-[var(--color-on-bg)]">
          No open connections. Click a saved connection to open a remote shell.
        </p>
      ) : (
        <TerminalGrid
          items={open.map((pane): GridItem => {
            // null hides the control entirely: a pane with nothing to reopen
            // must not offer a button, which is the defect this replaced.
            return {
              id: pane.id,
              title: pane.title,
              onRestart: reconnectable(pane) ? () => reconnect(pane) : null,
            };
          })}
          onClose={closePane}
        />
      )}
    </div>
  );
}
