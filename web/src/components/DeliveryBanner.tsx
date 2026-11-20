'use client';

const button =
  'rounded-md border border-[var(--color-border)] px-2 py-0.5 text-xs text-[var(--color-text)] hover:bg-[var(--color-border)]';

/**
 * Shown above a chat whose first message main could not hand over (the CLI's
 * input box never appeared). The task is kept here, never typed anywhere on
 * its own: the user copies it or asks for it to be pasted with Send now.
 */
export function DeliveryBanner({ text, note, sending = false, onSendNow, onDismiss }: {
  text: string;
  /** Why the last Send now did not go through, shown under the task. */
  note?: string;
  /** A Send now is in flight; the button stays off so a double click pastes once. */
  sending?: boolean;
  onSendNow: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="mb-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 text-sm">
      <div className="flex items-start gap-2">
        <p className="flex-1 text-[var(--color-text)]">{"Couldn't hand your task to Claude."}</p>
        <button
          type="button"
          aria-label="dismiss"
          onClick={onDismiss}
          className="rounded px-1 text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          ✕
        </button>
      </div>
      <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-[var(--color-bg)] p-2 font-mono text-xs text-[var(--color-text)]">
        {text}
      </pre>
      {note && <p className="mt-2 text-xs text-[var(--color-err)]">{note}</p>}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => { void navigator.clipboard?.writeText(text).catch(() => {}); }}
          className={button}
        >
          Copy
        </button>
        <button
          type="button"
          disabled={sending}
          onClick={onSendNow}
          className={`${button} disabled:opacity-50`}
        >
          Send now
        </button>
      </div>
    </div>
  );
}
