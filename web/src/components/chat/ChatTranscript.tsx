'use client';

import type { PendingRequest } from '@grid-agent/shared';
import type { ChatItem } from '@/lib/chat-items';
import { Markdown } from '../Markdown';
import { QuestionCard } from '../QuestionCard';
import { ToolCard } from './ToolCard';
import { PermissionPrompt, type Decide } from './PermissionPrompt';

const SOURCE_LABEL = { terminal: 'the terminal', vscode: 'VS Code' } as const;

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

function dayOf(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'today';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function Star() {
  return <span aria-hidden className="mt-0.5 text-base leading-none text-[var(--color-accent)]">✻</span>;
}

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'from':
      return (
        <div className="self-center rounded-full border border-[var(--color-border)] px-3 py-0.5 text-[11.5px] text-[var(--color-muted)]">
          Started in {item.source ? SOURCE_LABEL[item.source] : 'Claude Code'}
          {item.at ? ` · ${when(item.at)}` : ''}
        </div>
      );
    case 'divider':
      return (
        <div className="flex items-center gap-3 text-[11.5px] text-[var(--color-accent)] before:flex-1 before:border-t before:border-[var(--color-border)] after:flex-1 after:border-t after:border-[var(--color-border)]">
          resumed {dayOf(item.at)}
        </div>
      );
    case 'user':
      return (
        <div
          data-testid="user-bubble"
          className="max-w-[80%] self-end whitespace-pre-wrap rounded-[14px_14px_4px_14px] bg-[var(--color-panel)] px-3 py-2 text-sm"
        >
          {item.text}
        </div>
      );
    case 'assistant':
      return (
        <div className="flex gap-2.5">
          <Star />
          <div className="min-w-0 flex-1"><Markdown text={item.text} /></div>
        </div>
      );
    case 'tool':
      return <div className="pl-6"><ToolCard item={item} /></div>;
    case 'resolved':
      return <p className="pl-6 text-xs text-[var(--color-muted)]">{item.text}</p>;
    case 'error':
      return <p className="pl-6 text-sm text-[var(--color-err)]">{item.text}</p>;
  }
}

/** The conversation, centred like claude.ai, with any request waiting on the operator at the end. */
export function ChatTranscript({ items, liveText, pending, busy, onDecide, onAnswer }: {
  items: ChatItem[];
  liveText: string;
  pending: PendingRequest | null;
  busy: boolean;
  onDecide: Decide;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-col gap-3 px-5">
      {items.map((item) => <Item key={item.key} item={item} />)}
      {liveText && (
        <div className="flex gap-2.5">
          <Star />
          <div className="min-w-0 flex-1"><Markdown text={liveText} /></div>
        </div>
      )}
      {pending?.kind === 'permission' && (
        <PermissionPrompt request={pending} busy={busy} onDecide={onDecide} />
      )}
      {pending?.kind === 'question' && (
        <QuestionCard request={pending} busy={busy} onAnswer={onAnswer} />
      )}
    </div>
  );
}
