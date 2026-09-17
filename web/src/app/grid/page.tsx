'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { SessionSummary } from '@rowan/shared';
import { useDashboardStream } from '@/lib/useDashboardStream';
import { api, ApiError } from '@/lib/api';
import { isDesktop, getBridge } from '@/lib/bridge';
import { TerminalPane } from '@/components/TerminalPane';
import { PermissionCard } from '@/components/PermissionCard';
import { QuestionCard } from '@/components/QuestionCard';
import { StateDot } from '@/components/StateDot';
import { GROUP_ORDER, stateGroup, stateLabel } from '@/lib/format';

/** Needs-attention first, then running, then idle — same order as the dashboard. */
function ordered(summaries: SessionSummary[]): SessionSummary[] {
  return [...summaries].sort((a, b) => {
    const ga = GROUP_ORDER.indexOf(stateGroup(a.state));
    const gb = GROUP_ORDER.indexOf(stateGroup(b.state));
    return ga !== gb ? ga - gb : b.startedAt - a.startedAt;
  });
}

function columnsFor(n: number): string {
  if (n <= 1) return 'grid-cols-1';
  if (n <= 4) return 'grid-cols-2';
  return 'grid-cols-3';
}

export default function GridPage() {
  const { summaries, connected } = useDashboardStream();
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const desktop = isDesktop();

  const tiles = useMemo(
    () => ordered(summaries).filter((s) => !closed.has(s.id)),
    [summaries, closed],
  );

  // Tell main when a session finishes so its shell becomes reapable — the shell
  // itself deliberately stays open so the work can be inspected.
  useEffect(() => {
    if (!desktop) return;
    const bridge = getBridge();
    for (const s of summaries) {
      if (s.endedAt !== null) void bridge?.pty.markSessionEnded(s.id);
    }
  }, [summaries, desktop]);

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

  function closeTile(sessionId: string) {
    setClosed((c) => new Set(c).add(sessionId));
    void getBridge()?.pty.kill(sessionId);
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-sm">
        <h1 className="font-medium">Sessions</h1>
        <span className="text-xs text-[var(--color-muted)]">
          {tiles.length} open{desktop ? '' : ' · terminals need the desktop app'}
        </span>
        <Link href="/" className="ml-auto text-xs text-[var(--color-muted)] hover:underline">
          dashboard →
        </Link>
      </div>

      {!connected && (
        <p className="rounded border border-[var(--color-err)] px-3 py-2 text-sm">
          Not connected to the backend.
        </p>
      )}
      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      {tiles.length === 0 ? (
        <p className="text-sm text-[var(--color-muted)]">
          No sessions. Start one from <Link href="/sessions/new" className="underline">New session</Link>.
        </p>
      ) : (
        <div className={`grid gap-3 ${columnsFor(tiles.length)}`}>
          {tiles.map((s) => {
            const pending = s.pendingRequest;
            return (
              <section
                key={s.id}
                className="flex h-[22rem] flex-col overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)]"
              >
                <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2 text-sm">
                  <StateDot state={s.state} />
                  <Link href={`/session?id=${s.id}`} className="font-medium hover:underline">
                    {s.agentName}
                  </Link>
                  <span className="truncate text-xs text-[var(--color-muted)]">
                    {s.currentActivity ?? stateLabel(s.state)}
                  </span>
                  <button
                    type="button"
                    onClick={() => closeTile(s.id)}
                    title="close tile and its shell"
                    className="ml-auto shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
                  >
                    ✕
                  </button>
                </header>

                {pending?.kind === 'permission' && (
                  <div className="shrink-0 overflow-auto border-b border-[var(--color-border)] p-2">
                    <PermissionCard
                      key={pending.requestId}
                      request={pending}
                      busy={busy.has(s.id)}
                      onDecide={(requestId, decision, message) =>
                        run(s.id, () => api.decidePermission(s.id, requestId, decision, message))}
                    />
                  </div>
                )}
                {pending?.kind === 'question' && (
                  <div className="shrink-0 overflow-auto border-b border-[var(--color-border)] p-2">
                    <QuestionCard
                      key={pending.requestId}
                      request={pending}
                      busy={busy.has(s.id)}
                      onAnswer={(requestId, answers) =>
                        run(s.id, () => api.answerQuestion(s.id, requestId, answers))}
                    />
                  </div>
                )}

                <div className="min-h-0 flex-1 bg-black/30 p-1">
                  {desktop ? (
                    <TerminalPane sessionId={s.id} />
                  ) : (
                    <div className="flex h-full items-center justify-center px-3 text-center text-xs text-[var(--color-muted)]">
                      Shells are only available in the desktop app.
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
