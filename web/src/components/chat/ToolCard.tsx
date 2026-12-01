'use client';

import { useState } from 'react';
import type { ChatItem } from '@/lib/chat-items';
import { InputView } from '../PermissionCard';

export const RESULT_CAP = 20_000;

const ICONS: Record<string, string> = {
  Read: '📄', Write: '✎', Edit: '✎', MultiEdit: '✎', NotebookEdit: '✎',
  Bash: '›_', Grep: '⌕', Glob: '⌕', WebFetch: '🌐', WebSearch: '🌐', Task: '◇', Agent: '◇',
};

function summarize(input: Record<string, unknown>): string {
  for (const key of ['command', 'file_path', 'pattern', 'url', 'query', 'description']) {
    const v = input[key];
    if (typeof v === 'string') return v;
  }
  return '';
}

function resultText(content: unknown): string {
  let text: string;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : JSON.stringify(b)))
      .join('\n');
  } else text = content == null ? '' : JSON.stringify(content, null, 2);
  // A multi-megabyte file read would freeze the window if drawn whole.
  return text.length > RESULT_CAP ? `${text.slice(0, RESULT_CAP)}… (truncated)` : text;
}

/** One line per tool call; click to see what it was given and what came back. */
export function ToolCard({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const { toolName, input, result } = item;
  return (
    <div className="rounded-lg border border-[var(--color-border)] text-xs">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--color-muted)] hover:text-[var(--color-text)]"
      >
        <span aria-hidden className="w-4 text-center">{ICONS[toolName] ?? '•'}</span>
        <span className="font-medium text-[var(--color-text)]">{toolName}</span>
        <span className="min-w-0 flex-1 truncate font-mono">{summarize(input)}</span>
        {result === null && <span className="shrink-0 text-[var(--color-accent)]">● running</span>}
        {result && !result.isError && <span className="shrink-0 text-[var(--color-run)]">✓</span>}
        {result?.isError && <span className="shrink-0 text-[var(--color-err)]">error</span>}
        <span aria-hidden className="shrink-0">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-[var(--color-border)] px-3 py-2">
          <InputView input={input} />
          {result && (
            <pre
              data-testid="tool-result"
              className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-[var(--color-sidebar)] p-2 font-mono text-[11.5px]"
            >
              {resultText(result.content)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
