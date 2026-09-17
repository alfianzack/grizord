'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Connection } from '@rowan/shared';
import { getBridge } from '@/lib/bridge';
import { TerminalGrid, type GridItem } from './TerminalGrid';
import { ConnectionForm } from './ConnectionForm';
import { draftFrom, emptyDraft, toInput, type ConnectionDraft } from '@/lib/connections';

/** What the tab is currently asking the operator to do. */
type Mode =
  | { kind: 'idle' }
  | { kind: 'new' }
  | { kind: 'edit'; connection: Connection }
  | { kind: 'delete'; connection: Connection }
  | { kind: 'password'; connection: Connection };

export function ConnectionsTab({ desktop }: { desktop: boolean }) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [open, setOpen] = useState<GridItem[]>([]);
  const [mode, setMode] = useState<Mode>({ kind: 'idle' });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');

  const refresh = useCallback(async () => {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    setConnections(await ssh.list());
  }, []);

  useEffect(() => { if (desktop) void refresh(); }, [desktop, refresh]);

  /**
   * Remote shells outlive this component. Without re-adopting them, a window
   * reload leaves them running in main against the shell cap with nothing able
   * to show or close them — the same trap `reconcileTerminals` exists to avoid.
   *
   * Merged, not replaced: `pty.list()` is a snapshot that can resolve after a
   * connect made during this same mount has already added its pane. Replacing
   * `open` wholesale would let that stale snapshot erase a live pane from the
   * UI while it keeps running in main against the shell cap — the very trap
   * this effect exists to avoid.
   */
  useEffect(() => {
    if (!desktop) return;
    void getBridge()?.pty.list().then((shells) => {
      setOpen((prev) => {
        const known = new Set(prev.map((i) => i.id));
        const adopted = shells
          .filter((s) => s.kind === 'ssh' && !known.has(s.sessionId))
          .map((s) => ({ id: s.sessionId, title: s.label }));
        return adopted.length === 0 ? prev : [...prev, ...adopted];
      });
    });
  }, [desktop]);

  const connect = useCallback(async (c: Connection, password?: string) => {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    setError(null);
    setBusyId(c.id);
    try {
      const { terminalId, label } = await ssh.connect(c.id, password);
      setOpen((prev) => [...prev, { id: terminalId, title: label }]);
      setMode({ kind: 'idle' });
      setTyped('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }, []);

  function start(c: Connection) {
    // A connection with no saved password needs one for this attempt only; it is
    // never written anywhere.
    if (c.hasPassword) void connect(c);
    else setMode({ kind: 'password', connection: c });
  }

  async function save(draft: ConnectionDraft) {
    const ssh = getBridge()?.ssh;
    if (!ssh || saving) return;
    setError(null);
    setSaving(true);
    try {
      if (mode.kind === 'edit') await ssh.update(mode.connection.id, toInput(draft, true));
      else await ssh.create(toInput(draft, false));
      // The write is what decides success: close now, then refresh. A stale
      // `connections` list after a failed refresh is harmless — main enforces
      // "a typed password never overrides a stored one" on its own, so the
      // worst case is a password prompt offered for a connection that
      // already has one saved, which the service simply ignores. Holding the
      // form open until refresh() settles bought nothing but a window where
      // a second click re-submits the same draft as a duplicate.
      setMode({ kind: 'idle' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(c: Connection) {
    const ssh = getBridge()?.ssh;
    if (!ssh || deleting) return;
    setError(null);
    setDeleting(true);
    try {
      await ssh.remove(c.id);
      // Same reasoning as `save`: the removal itself decided success, so the
      // dialog closes now rather than staying captioned for a row that is
      // already gone while refresh() is still in flight.
      setMode({ kind: 'idle' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  }

  function closePane(id: string) {
    setOpen((prev) => prev.filter((i) => i.id !== id));
    void getBridge()?.pty.kill(id);
  }

  if (!desktop) {
    return (
      <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
        Connections are only available in the desktop app.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {connections.map((c) => (
          <span
            key={c.id}
            className="flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-panel)] px-3 py-1.5 text-sm"
          >
            <button
              type="button"
              onClick={() => start(c)}
              disabled={busyId === c.id}
              aria-label={`connect to ${c.name}`}
              className="flex items-baseline gap-2 disabled:opacity-50"
            >
              <span className="font-medium">{c.name}</span>
              <span className="text-xs text-[var(--color-muted)]">
                {`${c.username}@${c.host}:${c.port}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMode({ kind: 'edit', connection: c })}
              aria-label={`edit ${c.name}`}
              className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
            >
              ✎
            </button>
            <button
              type="button"
              onClick={() => setMode({ kind: 'delete', connection: c })}
              aria-label={`delete ${c.name}`}
              className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
            >
              ✕
            </button>
          </span>
        ))}

        <button
          type="button"
          onClick={() => setMode({ kind: 'new' })}
          className="rounded-full border border-dashed border-[var(--color-border)] px-3 py-1.5 text-sm text-[var(--color-on-bg-muted)] hover:text-[var(--color-on-bg)]"
        >
          + New connection
        </button>
      </div>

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
          onCancel={() => setMode({ kind: 'idle' })}
          onSubmit={(d) => void save(d)}
        />
      )}

      {mode.kind === 'edit' && (
        <ConnectionForm
          key={mode.connection.id}
          initial={draftFrom(mode.connection)}
          isEdit
          busy={saving}
          onCancel={() => setMode({ kind: 'idle' })}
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
              onClick={() => setMode({ kind: 'idle' })}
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
              onClick={() => { setMode({ kind: 'idle' }); setTyped(''); }}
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
        <TerminalGrid items={open} onClose={closePane} />
      )}
    </div>
  );
}
