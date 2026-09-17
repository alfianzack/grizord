'use client';

import { useState } from 'react';

export function Composer({
  onSend, disabled = false,
}: { onSend: (text: string) => void; disabled?: boolean }) {
  const [text, setText] = useState('');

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
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
        placeholder={disabled ? 'session has ended' : 'say something to this agent…'}
        className="flex-1 rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm disabled:opacity-50"
      />
      <button
        type="button"
        onClick={send}
        disabled={disabled}
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
      >
        Send
      </button>
    </div>
  );
}
