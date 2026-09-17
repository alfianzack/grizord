'use client';

import { useState } from 'react';

/**
 * 'loading' is deliberately distinct from 'ended': the summary is fetched, so
 * there is a window on every page load — and forever if the backend is down —
 * where it is absent. Treating that as "ended" told the operator a live
 * session had finished.
 */
export type ComposerStatus = 'loading' | 'live' | 'ended';

const PLACEHOLDER: Record<ComposerStatus, string> = {
  loading: 'loading session…',
  ended: 'session has ended',
  live: 'say something to this agent…',
};

export function Composer({
  onSend, disabled = false, status = 'live',
}: {
  onSend: (text: string) => void;
  /** An action is in flight; the session itself is fine. */
  disabled?: boolean;
  status?: ComposerStatus;
}) {
  const [text, setText] = useState('');
  const off = disabled || status !== 'live';

  function send() {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText('');
  }

  return (
    <div className="flex gap-2 border-t border-[var(--color-border)] pt-3">
      <input
        value={text}
        disabled={off}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
        placeholder={PLACEHOLDER[status]}
        className="flex-1 rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm disabled:opacity-50"
      />
      <button
        type="button"
        onClick={send}
        disabled={off}
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
      >
        Send
      </button>
    </div>
  );
}
