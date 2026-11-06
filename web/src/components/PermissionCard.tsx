'use client';

import { useState } from 'react';
import type { PendingRequest } from '@grid-agent/shared';

/**
 * Bash reads better as a command line; everything else as labelled fields.
 * Exported because every card that asks the operator to decide something must
 * show the raw request rather than hide it (ruling W5).
 */
export function InputView({ input }: { input: Record<string, unknown> }) {
  const command = typeof input.command === 'string' ? input.command : null;
  const rest = Object.entries(input).filter(([k]) => k !== 'command' || command === null);
  return (
    <div className="space-y-2">
      {command !== null && (
        <pre className="overflow-x-auto rounded bg-black/40 p-3 font-mono text-sm">
          <code>$ {command}</code>
        </pre>
      )}
      {rest.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs text-[var(--color-muted)]">
          {rest.map(([k, v]) => (
            <div key={k} className="contents">
              <dt>{k}:</dt>
              <dd className="break-all text-[var(--color-text)]">
                {typeof v === 'string' ? v : JSON.stringify(v)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function PermissionCard({
  request, onDecide, busy = false,
}: {
  request: PendingRequest;
  onDecide: (requestId: string, decision: 'allow' | 'deny', message?: string) => void;
  busy?: boolean;
}) {
  const [reason, setReason] = useState('');
  return (
    <section className="rounded-lg border border-[var(--color-wait)] bg-[var(--color-panel)] p-4">
      <header className="mb-3 flex items-center gap-2 text-sm">
        <span className="font-semibold text-[var(--color-wait)]">Permission requested</span>
        <span className="ml-auto font-mono text-xs text-[var(--color-muted)]">
          {request.toolName}
        </span>
      </header>

      <InputView input={request.input} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request.requestId, 'allow', undefined)}
          className="rounded bg-[var(--color-run)] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
        >
          ✓ Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request.requestId, 'deny', reason || undefined)}
          className="rounded bg-[var(--color-err)] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
        >
          ✕ Deny
        </button>
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="reason sent back to the agent (optional)"
          className="min-w-48 flex-1 rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm"
        />
      </div>
    </section>
  );
}
