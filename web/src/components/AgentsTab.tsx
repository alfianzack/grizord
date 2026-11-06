'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { SessionSummary } from '@grid-agent/shared';
import { SessionCard } from './SessionCard';
import { api, ApiError } from '@/lib/api';
import { GROUP_ORDER, GROUP_TITLE, stateGroup, type StateGroup } from '@/lib/format';

/** The agent session dashboard, as a tab. Approve/deny lives on the cards. */
export function AgentsTab({ summaries }: { summaries: SessionSummary[] }) {
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const m = new Map<StateGroup, SessionSummary[]>();
    for (const g of GROUP_ORDER) m.set(g, []);
    for (const s of summaries) m.get(stateGroup(s.state))!.push(s);
    for (const list of m.values()) list.sort((a, b) => b.startedAt - a.startedAt);
    return m;
  }, [summaries]);

  async function run(sessionId: string, fn: () => Promise<void>) {
    if (busy.has(sessionId)) return;
    setBusy((b) => new Set(b).add(sessionId));
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409
        ? 'That request was already resolved.'
        : String(e));
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(sessionId); return n; });
    }
  }

  if (summaries.length === 0) {
    return (
      <p className="text-sm text-[var(--color-on-bg)]">
        No agent sessions. Start one from{' '}
        <Link href="/sessions/new" className="underline">New session</Link>.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">{error}</p>
      )}
      {GROUP_ORDER.map((group) => {
        const list = grouped.get(group)!;
        if (!list.length) return null;
        return (
          <section key={group} className="bg-transparent">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-on-bg)]">
              {GROUP_TITLE[group]} ({list.length})
            </h2>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.map((s) => (
                <SessionCard
                  key={s.id}
                  summary={s}
                  busy={busy.has(s.id)}
                  onDecide={(requestId, decision, message) =>
                    run(s.id, () => api.decidePermission(s.id, requestId, decision, message))}
                  onAnswer={(requestId, answers) =>
                    run(s.id, () => api.answerQuestion(s.id, requestId, answers))}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
