'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SessionSummary } from '@rowan/shared';
import { StateDot } from './StateDot';
import { PermissionCard } from './PermissionCard';
import { QuestionCard } from './QuestionCard';
import { formatCost, formatElapsed, stateLabel } from '@/lib/format';

export function SessionCard({
  summary, onDecide, onAnswer, busy = false,
}: {
  summary: SessionSummary;
  onDecide: (requestId: string, decision: 'allow' | 'deny', message?: string) => void;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
  busy?: boolean;
}) {
  // The backend only pushes on change, so the clock ticks client-side.
  const [, tick] = useState(0);
  const live = summary.endedAt === null;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live]);

  const pending = summary.pendingRequest;

  return (
    <article className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-4">
      <header className="flex items-center gap-2">
        <StateDot state={summary.state} />
        <Link href={`/sessions/${summary.id}`} className="font-medium hover:underline">
          {summary.agentName}
        </Link>
        {summary.origin !== 'new' && (
          <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--color-muted)]">
            {summary.origin}
          </span>
        )}
        <span className="ml-auto font-mono text-xs text-[var(--color-muted)]">
          {summary.id.slice(-4)}
        </span>
      </header>

      <p className="mt-2 truncate text-sm text-[var(--color-muted)]">
        {summary.currentActivity ?? stateLabel(summary.state)}
      </p>

      <p className="mt-1 font-mono text-xs text-[var(--color-muted)]">
        {formatElapsed(summary.startedAt, summary.endedAt ?? undefined)}
        {' · '}{summary.turns} turns{' · '}{formatCost(summary.costUsd)}
      </p>

      {pending?.kind === 'permission' && (
        <div className="mt-3">
          <PermissionCard request={pending} onDecide={onDecide} busy={busy} />
        </div>
      )}
      {pending?.kind === 'question' && (
        <div className="mt-3">
          <QuestionCard request={pending} onAnswer={onAnswer} busy={busy} />
        </div>
      )}
    </article>
  );
}
