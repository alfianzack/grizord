'use client';

import { useMemo, useState } from 'react';
import { useDashboardStream } from '@/lib/useDashboardStream';
import { SessionCard } from '@/components/SessionCard';
import { GROUP_ORDER, GROUP_TITLE, stateGroup, type StateGroup } from '@/lib/format';
import { api, ApiError } from '@/lib/api';

export default function DashboardPage() {
  const { summaries, connected } = useDashboardStream();
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const m = new Map<StateGroup, typeof summaries>();
    for (const g of GROUP_ORDER) m.set(g, []);
    for (const s of summaries) m.get(stateGroup(s.state))!.push(s);
    for (const list of m.values()) list.sort((a, b) => b.startedAt - a.startedAt);
    return m;
  }, [summaries]);

  async function run(sessionId: string, fn: () => Promise<void>) {
    setBusy((prev) => new Set(prev).add(sessionId));
    setError(null);
    try {
      await fn();
    } catch (e) {
      // 409 means the park was already settled — an abort, a stop, or a second click.
      setError(e instanceof ApiError && e.status === 409
        ? 'That request was already resolved.'
        : String(e));
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
    }
  }

  return (
    <div className="space-y-8">
      {!connected && (
        <p className="rounded border border-[var(--color-err)] px-3 py-2 text-sm">
          Not connected to the backend. Is <code>npm run dev:server</code> running?
        </p>
      )}
      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      {GROUP_ORDER.map((group) => {
        const list = grouped.get(group)!;
        if (!list.length) return null;
        return (
          <section key={group}>
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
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

      {summaries.length === 0 && connected && (
        <p className="text-sm text-[var(--color-muted)]">
          No sessions yet. Start one with <strong>+ New session</strong>.
        </p>
      )}
    </div>
  );
}
