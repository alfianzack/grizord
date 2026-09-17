'use client';

import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { useSessionStream } from '@/lib/useSessionStream';
import { Transcript } from '@/components/Transcript';
import { Composer } from '@/components/Composer';
import { PermissionCard } from '@/components/PermissionCard';
import { QuestionCard } from '@/components/QuestionCard';
import { StateDot } from '@/components/StateDot';
import { stateLabel } from '@/lib/format';

export default function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const { events, liveText, connected } = useSessionStream(id);

  // The summary carries the live pendingRequest and the authoritative state;
  // the stream carries the transcript. Poll the list rather than the detail
  // endpoint, because pendingRequest is only attached to summaries.
  const { data: summary } = useQuery({
    queryKey: ['session-summary', id],
    queryFn: async () => (await api.listSessions()).find((s) => s.id === id) ?? null,
    refetchInterval: 1000,
  });

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409
        ? 'The session has already ended, or that request was already resolved.'
        : String(e));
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
            disabled={!summary || ended}
            onClick={() => run(() => api.stop(id))}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 disabled:opacity-40"
          >
            Stop
          </button>
          <button
            type="button"
            onClick={() => run(async () => {
              if (!summary) return;
              const s = await api.startSession({
                agentId: summary.agentId, prompt: 'Continue.', forkOf: id,
              });
              router.push(`/sessions/${s.id}`);
            })}
            className="rounded border border-[var(--color-border)] px-3 py-1.5"
          >
            Fork
          </button>
          <button
            type="button"
            onClick={() => run(async () => {
              if (!summary) return;
              const s = await api.startSession({
                agentId: summary.agentId, prompt: 'Continue.', resumeOf: id,
              });
              router.push(`/sessions/${s.id}`);
            })}
            className="rounded border border-[var(--color-border)] px-3 py-1.5"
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
          request={pending}
          onDecide={(requestId, decision, message) =>
            run(() => api.decidePermission(id, requestId, decision, message))}
        />
      )}
      {pending?.kind === 'question' && (
        <QuestionCard
          request={pending}
          onAnswer={(requestId, answers) => run(() => api.answerQuestion(id, requestId, answers))}
        />
      )}

      <Composer disabled={!summary || ended} onSend={(text) => run(() => api.say(id, text))} />
    </div>
  );
}
