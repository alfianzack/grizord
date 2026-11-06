'use client';

import { useState } from 'react';
import type { GridAgentEvent } from '@grid-agent/shared';

function summarize(input: Record<string, unknown>): string {
  for (const key of ['command', 'file_path', 'pattern', 'url']) {
    const v = input[key];
    if (typeof v === 'string') return v;
  }
  return '';
}

function asText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content == null) return '';
  return JSON.stringify(content, null, 2);
}

export function ToolCallCard({ use, result }: { use: GridAgentEvent; result?: GridAgentEvent }) {
  const [open, setOpen] = useState(false);
  const toolName = String(use.payload.toolName ?? '');
  const input = (use.payload.input ?? {}) as Record<string, unknown>;
  const isError = result?.payload.isError === true;

  return (
    <div className="rounded border border-[var(--color-border)] bg-black/20">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <span className="font-medium">{toolName}</span>
        <span className="truncate font-mono text-xs text-[var(--color-muted)]">
          {summarize(input)}
        </span>
        {result && (
          <span
            className="ml-auto shrink-0 font-mono text-xs"
            style={{ color: isError ? 'var(--color-err)' : 'var(--color-muted)' }}
          >
            {isError ? 'error' : 'ok'}
          </span>
        )}
        {!result && (
          <span className="ml-auto shrink-0 font-mono text-xs text-[var(--color-wait)]">
            running…
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-2 border-t border-[var(--color-border)] px-3 py-2">
          <pre className="overflow-x-auto font-mono text-xs text-[var(--color-muted)]">
            <code>{JSON.stringify(input, null, 2)}</code>
          </pre>
          {result && (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs">
              <code>{asText(result.payload.content)}</code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
