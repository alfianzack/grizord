'use client';

import { useEffect, useState } from 'react';
import type { Connection } from '@grid-agent/shared';
import type { Connections } from '@/lib/useConnections';

/** Right-click menu for one row: the same two actions as the hover icons. */
function RowMenu({ c, at, connection, onDone }: {
  c: Connections;
  at: { x: number; y: number };
  connection: Connection;
  onDone: () => void;
}) {
  useEffect(() => {
    const close = () => onDone();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDone(); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [onDone]);

  const item = 'block w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--color-border)]';
  return (
    <div
      role="menu"
      style={{ left: at.x, top: at.y }}
      className="fixed z-50 min-w-28 rounded border border-[var(--color-border)] bg-[var(--color-panel)] py-1 shadow-lg"
    >
      <button type="button" role="menuitem" className={item}
        onClick={() => { c.setMode({ kind: 'edit', connection }); onDone(); }}>
        Edit
      </button>
      <button type="button" role="menuitem" className={`${item} text-[var(--color-err)]`}
        onClick={() => { c.setMode({ kind: 'delete', connection }); onDone(); }}>
        Delete
      </button>
    </div>
  );
}

/** The sidebar section: saved connections, one compact row each. */
export function ConnectionsList({ c, selected = false, onShowOpen }: {
  c: Connections;
  /** True while the main area shows the remote panes. */
  selected?: boolean;
  /**
   * Shows every open remote shell without dialling anything. Clicking a row
   * always opens a NEW session, so without this there was no way back to the
   * shells already open once you had looked at something else.
   */
  onShowOpen?: () => void;
}) {
  const [menu, setMenu] = useState<{ connection: Connection; x: number; y: number } | null>(null);
  const icon = 'rounded px-1 text-xs text-[var(--color-muted)] opacity-0 hover:text-[var(--color-text)] focus:opacity-100 group-hover:opacity-100';
  const openCount = c.open.length;

  return (
    <section>
      <div className="flex items-center justify-between px-2 py-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-muted)]">
          <button
            type="button"
            onClick={onShowOpen}
            aria-current={selected ? 'page' : undefined}
            aria-label={`show open connections (${openCount})`}
            className={`uppercase tracking-wide hover:text-[var(--color-text)] ${selected ? 'text-[var(--color-text)]' : ''}`}
          >
            Connections
            {openCount > 0 && (
              <span className="ml-1.5 rounded-full bg-[var(--color-accent)] px-1.5 text-[10px] font-semibold text-black">
                {openCount}
              </span>
            )}
          </button>
        </h2>
        <button
          type="button"
          onClick={() => c.setMode({ kind: 'new' })}
          aria-label="new connection"
          className="rounded px-1.5 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          +
        </button>
      </div>

      <ul>
        {c.connections.map((conn) => (
          <li
            key={conn.id}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ connection: conn, x: e.clientX, y: e.clientY });
            }}
            className="group flex items-center gap-1 rounded px-2 py-1 text-sm hover:bg-[var(--color-panel)]"
          >
            <button
              type="button"
              onClick={() => c.start(conn)}
              disabled={c.busyId === conn.id}
              aria-label={`connect to ${conn.name}`}
              className="flex min-w-0 flex-1 flex-col text-left disabled:opacity-50"
            >
              <span className="truncate font-medium">{conn.name}</span>
              <span className="truncate text-xs text-[var(--color-muted)]">
                {`${conn.username}@${conn.host}:${conn.port}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => c.setMode({ kind: 'edit', connection: conn })}
              aria-label={`edit ${conn.name}`}
              className={icon}
            >
              ✎
            </button>
            <button
              type="button"
              onClick={() => c.setMode({ kind: 'delete', connection: conn })}
              aria-label={`delete ${conn.name}`}
              className={icon}
            >
              ✕
            </button>
          </li>
        ))}
      </ul>

      {menu && (
        <RowMenu
          c={c}
          at={menu}
          connection={menu.connection}
          onDone={() => setMenu(null)}
        />
      )}
    </section>
  );
}
