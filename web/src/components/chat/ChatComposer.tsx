'use client';

import { useState, type ReactNode } from 'react';

/**
 * The prompt box at the bottom of a chat. The text is cleared only once the
 * message actually went, so a failed send never loses it.
 */
export function ChatComposer({ busy, working, disabledReason, onSend, onStop }: {
  busy: boolean;
  working: boolean;
  /** Shown instead of the box, e.g. when the chat is open in a terminal. */
  disabledReason?: ReactNode;
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
}) {
  const [text, setText] = useState('');

  if (disabledReason) {
    return (
      <div className="mx-auto w-full max-w-[600px] rounded-[14px] border border-[var(--color-wait)] bg-[var(--color-panel)] px-3 py-2.5 text-sm">
        {disabledReason}
      </div>
    );
  }

  const send = async () => {
    if (busy || !text.trim()) return;
    if (await onSend(text)) setText('');
  };

  return (
    <div className="mx-auto flex w-full max-w-[600px] items-end gap-2 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-panel)] px-3 py-2.5">
      <textarea
        aria-label="message"
        rows={1}
        value={text}
        placeholder="Reply to Claude…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey) return;
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          void send();
        }}
        className="max-h-48 min-h-6 flex-1 resize-none bg-transparent text-sm text-[var(--color-text)] outline-none [field-sizing:content] placeholder:text-[var(--color-muted)]"
      />
      {working ? (
        <button
          type="button"
          onClick={onStop}
          className="shrink-0 rounded-lg border border-[var(--color-border)] px-2.5 py-1 text-xs"
        >
          Stop
        </button>
      ) : (
        <button
          type="button"
          aria-label="send"
          disabled={busy || !text.trim()}
          onClick={() => void send()}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent)] font-bold text-black disabled:opacity-40"
        >
          ↑
        </button>
      )}
    </div>
  );
}
