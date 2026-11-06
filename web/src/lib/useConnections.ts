'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Connection } from '@grid-agent/shared';
import { getBridge } from '@/lib/bridge';
import { toInput, type ConnectionDraft } from '@/lib/connections';

/** What the connections area is currently asking the operator to do. */
export type ConnectionsMode =
  | { kind: 'idle' }
  | { kind: 'new' }
  | { kind: 'edit'; connection: Connection }
  | { kind: 'delete'; connection: Connection }
  | { kind: 'password'; connection: Connection };

/** A remote pane that is open, tracked well enough to reconnect it. */
export interface OpenPane {
  id: string;
  title: string;
  /**
   * The connection that opened this pane, when known directly — set the
   * moment `connect()` succeeds. Null for a pane recovered from `pty.list()`
   * after a reload, which never went through this hook's own connect().
   */
  connectionId: string | null;
}

/** `user@host:port`, matching the label main assigns a remote shell. */
function labelFor(c: Connection): string {
  return `${c.username}@${c.host}:${c.port}`;
}

export function useConnections(desktop: boolean, onShow: () => void) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [open, setOpen] = useState<OpenPane[]>([]);
  const [mode, setModeRaw] = useState<ConnectionsMode>({ kind: 'idle' });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');

  // Latest onShow without re-creating the callbacks below on every render.
  const onShowRef = useRef(onShow);
  onShowRef.current = onShow;

  /** Anything other than closing brings the forms into view, so the page selects Connections. */
  const setMode = useCallback((m: ConnectionsMode) => {
    setModeRaw(m);
    if (m.kind !== 'idle') onShowRef.current();
  }, []);

  const refresh = useCallback(async () => {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    setConnections(await ssh.list());
  }, []);

  useEffect(() => { if (desktop) void refresh(); }, [desktop, refresh]);

  /**
   * Remote shells outlive this hook. Without re-adopting them, a window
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
          // connectionId is resolved lazily (see `reconnectable` below) against
          // whatever `connections` holds at reconnect time, rather than here —
          // this effect can run before refresh() has loaded that list.
          .map((s) => ({ id: s.sessionId, title: s.label, connectionId: null }));
        return adopted.length === 0 ? prev : [...prev, ...adopted];
      });
    });
  }, [desktop]);

  const connect = useCallback(async (c: Connection, password?: string) => {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    // Up front, not on success: a failure's error renders in the main area, and
    // a slow dial should not leave the operator looking at something else.
    onShowRef.current();
    setError(null);
    setBusyId(c.id);
    try {
      const { terminalId, label } = await ssh.connect(c.id, password);
      setOpen((prev) => [...prev, { id: terminalId, title: label, connectionId: c.id }]);
      setModeRaw({ kind: 'idle' });
      setTyped('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }, []);

  const start = useCallback((c: Connection) => {
    // A connection with no saved password needs one for this attempt only; it is
    // never written anywhere.
    if (c.hasPassword) void connect(c);
    else setMode({ kind: 'password', connection: c });
  }, [connect, setMode]);

  /**
   * The connection a pane can be reopened from.
   *
   * A pane knows its own id, but that is not enough on its own: the row behind
   * it can have been deleted while the shell was still open. So the id only
   * counts if it still resolves. A pane recovered from `pty.list()` after a
   * reload has no id at all and falls back to matching its label.
   */
  const reconnectable = useCallback((pane: OpenPane): Connection | null => {
    const byId = pane.connectionId
      ? connections.find((c) => c.id === pane.connectionId)
      : undefined;
    return byId ?? connections.find((c) => labelFor(c) === pane.title) ?? null;
  }, [connections]);

  /** Kills the dead pane and opens the same connection again. */
  const reconnect = useCallback((pane: OpenPane) => {
    const conn = reconnectable(pane);
    if (!conn) {
      setError('that connection no longer exists — reopen it from the connections list.');
      return;
    }
    setOpen((prev) => prev.filter((i) => i.id !== pane.id));
    void getBridge()?.pty.kill(pane.id);
    // Through `start`, not `connect`: a connection with no saved password must
    // be asked for one again rather than told to go and save one.
    start(conn);
  }, [reconnectable, start]);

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

  return {
    desktop, connections, open, mode, busyId, saving, deleting, error, typed,
    setTyped, setMode, start, connect, reconnect, reconnectable, save, remove, closePane,
  };
}

export type Connections = ReturnType<typeof useConnections>;
