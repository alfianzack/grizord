'use client';

import type { PendingRequest } from '@grid-agent/shared';
import { InputView } from '../PermissionCard';

export type Decide = (
  requestId: string, decision: 'allow' | 'deny', message: string | undefined, always: boolean,
) => void;

/** Claude asking to use a tool, inline in the chat like claude.ai. */
export function PermissionPrompt({ request, busy, onDecide }: {
  request: PendingRequest;
  busy: boolean;
  onDecide: Decide;
}) {
  const btn = 'rounded-lg border px-3 py-1 text-xs disabled:opacity-40';
  return (
    <section className="rounded-xl border border-[var(--color-accent)] bg-[var(--color-panel)] p-3 text-sm">
      <header className="mb-2">
        <span className="font-semibold">Claude wants to use </span>
        <code className="rounded bg-[var(--color-sidebar)] px-1 font-mono text-[0.9em]">{request.toolName}</code>
      </header>
      <InputView input={request.input} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request.requestId, 'allow', undefined, false)}
          className={`${btn} border-[var(--color-accent)] bg-[var(--color-accent)] font-semibold text-black`}
        >
          Allow
        </button>
        {request.canAlwaysAllow && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide(request.requestId, 'allow', undefined, true)}
            className={`${btn} border-[var(--color-border)]`}
          >
            {request.alwaysLabel ?? 'Allow always'}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request.requestId, 'deny', undefined, false)}
          className={`${btn} border-[var(--color-border)]`}
        >
          Deny
        </button>
      </div>
    </section>
  );
}
