'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { useSessionStream } from '@/lib/useSessionStream';
import { Transcript } from '@/components/Transcript';
import { Composer } from '@/components/Composer';
import { PermissionCard } from '@/components/PermissionCard';
import { QuestionCard } from '@/components/QuestionCard';
import { StateDot } from '@/components/StateDot';
import { stateLabel } from '@/lib/format';

/**
 * The session id is a query parameter rather than a route segment: a static
 * export cannot enumerate session ids, and the desktop app loads the UI from
 * disk with no server to render a dynamic route.
 */
function SessionView({ id }: { id: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { events, liveText, connected } = useSessionStream(id);

  // The summary carries the live pendingRequest and the authoritative state;
  // the stream carries the transcript. Poll the list rather than the detail
  // endpoint, because pendingRequest is only attached to summaries.
  const { data: summary } = useQuery({
    queryKey: ['session-summary', id],
    queryFn: async () => (await api.listSessions()).find((s) => s.id === id) ?? null,
    // Stop scanning the session table once the session is over: an open tab on
    // a finished session would otherwise poll for as long as it stays open.
    refetchInterval: (q) => (q.state.data?.endedAt ? false : 1000),
  });

  // One in-flight guard for every control on this page. Approve/deny only
  // costs a 409 on a double-click, but Fork and Resume each start a REAL
  // Claude session: without this, two clicks on a slow backend spend the
  // operator's credit twice and leave an orphan session running.
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409
        ? 'The session has already ended, or that request was already resolved.'
        : String(e));
    } finally {
      setBusy(false);
    }
  }

  const ended = summary ? summary.endedAt !== null : false;
  const pending = summary?.pendingRequest ?? null;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header className="flex items-center gap-2 border-b border-[var(--color-border)] pb-3">
        {summary && <StateDot state={summary.state} />}
        <h1 className="font-medium">{summary?.agentName ?? 'session'}</h1>
        <span className="font-mono text-xs text-[var(--color-muted)]">
          {summary ? stateLabel(summary.state) : ''}
        </span>
        <div className="ml-auto flex gap-2 text-sm">
          <button
            type="button"
            disabled={busy || !summary || ended}
            onClick={() => run(() => api.stop(id))}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 disabled:opacity-40"
          >
            Stop
          </button>
          <button
            type="button"
            disabled={busy || !summary}
            onClick={() => run(async () => {
              if (!summary) return;
              const s = await api.startSession({
                agentId: summary.agentId, prompt: 'Continue.', forkOf: id,
              });
              router.push(`/session?id=${s.id}`);
            })}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 disabled:opacity-40"
          >
            Fork
          </button>
          <button
            type="button"
            disabled={busy || !summary}
            onClick={() => run(async () => {
              if (!summary) return;
              const s = await api.startSession({
                agentId: summary.agentId, prompt: 'Continue.', resumeOf: id,
              });
              router.push(`/session?id=${s.id}`);
            })}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 disabled:opacity-40"
          >
            Resume
          </button>
        </div>
      </header>

      {!connected && (
        <p className="text-sm text-[var(--color-err)]">Stream disconnected.</p>
      )}
      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      <Transcript events={events} liveText={liveText} />

      {pending?.kind === 'permission' && (
        <PermissionCard
          // Keyed by requestId so React remounts the card when the request
          // changes: otherwise the typed deny reason carries over and ships
          // with the next, unrelated request.
          key={pending.requestId}
          request={pending}
          busy={busy}
          onDecide={(requestId, decision, message) =>
            run(() => api.decidePermission(id, requestId, decision, message))}
        />
      )}
      {pending?.kind === 'question' && (
        <QuestionCard
          key={pending.requestId}
          request={pending}
          busy={busy}
          onAnswer={(requestId, answers) => run(() => api.answerQuestion(id, requestId, answers))}
        />
      )}

      <Composer
        status={!summary ? 'loading' : ended ? 'ended' : 'live'}
        disabled={busy}
        onSend={(text) => run(() => api.say(id, text))}
      />
    </div>
  );
}

export default function SessionPage() {
  return (
    <Suspense fallback={<p className="text-sm text-[var(--color-muted)]">loading…</p>}>
      <SessionParams />
    </Suspense>
  );
}

function SessionParams() {
  const id = useSearchParams().get('id');
  if (!id) return <p className="text-sm text-[var(--color-err)]">No session id.</p>;
  return <SessionView id={id} />;
}
