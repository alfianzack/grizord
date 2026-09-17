'use client';

import { useState } from 'react';
import {
  validateDraft, type ConnectionDraft,
} from '@/lib/connections';

/**
 * Add or edit a saved connection.
 *
 * On edit the password field starts blank and blank means "keep the saved one".
 * There is no way to show the stored password, because the renderer is never
 * told it.
 */
export function ConnectionForm({
  initial, isEdit, busy, onCancel, onSubmit,
}: {
  initial: ConnectionDraft;
  isEdit: boolean;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (draft: ConnectionDraft) => void;
}) {
  const [draft, setDraft] = useState<ConnectionDraft>(initial);
  const [error, setError] = useState<string | null>(null);

  function set<K extends keyof ConnectionDraft>(key: K, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateDraft(draft);
    setError(problem);
    if (!problem) onSubmit(draft);
  }

  const field = 'w-full rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]';

  return (
    <form
      onSubmit={submit}
      aria-label={isEdit ? 'edit connection' : 'new connection'}
      className="grid gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 sm:grid-cols-2"
    >
      <label className="text-xs text-[var(--color-muted)]">
        Name
        <input className={field} value={draft.name} onChange={(e) => set('name', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)]">
        Username
        <input className={field} value={draft.username} onChange={(e) => set('username', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)]">
        Host or IP
        <input className={field} value={draft.host} onChange={(e) => set('host', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)]">
        Port
        <input className={field} value={draft.port} onChange={(e) => set('port', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)] sm:col-span-2">
        Password
        <input
          type="password"
          className={field}
          value={draft.password}
          onChange={(e) => set('password', e.target.value)}
        />
        {isEdit && (
          <span className="mt-1 block text-[var(--color-muted)]">
            Leave blank to keep the saved password.
          </span>
        )}
      </label>

      {error && <p className="text-xs text-[var(--color-err)] sm:col-span-2">{error}</p>}

      <div className="flex gap-2 sm:col-span-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-3 py-1.5 text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
