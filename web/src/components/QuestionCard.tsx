'use client';

import { useState } from 'react';
import type { PendingRequest } from '@grid-agent/shared';
import { InputView } from './PermissionCard';

export function QuestionCard({
  request, onAnswer, busy = false,
}: {
  request: PendingRequest;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
  busy?: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = request.questions ?? [];
  // The backend emits questions: [] whenever input.questions is absent or
  // malformed, and a question can arrive with no options. `every` is vacuously
  // true on an empty array, so without this the card rendered a bare header
  // and an ENABLED "Send answer" that submitted {} — a one-click answer of
  // nothing, with the actual request never shown.
  const answerable = questions.length > 0 && questions.every((q) => (q.options?.length ?? 0) > 0);
  const complete = answerable && questions.every((q) => answers[q.question]);

  function toggle(question: string, label: string, multiSelect: boolean) {
    setAnswers((a) => {
      if (!multiSelect) {
        return { ...a, [question]: label };
      }
      const current = a[question] ? a[question].split(', ') : [];
      const next = current.includes(label)
        ? current.filter((l) => l !== label)
        : [...current, label];
      const rest = { ...a };
      if (next.length > 0) {
        rest[question] = next.join(', ');
      } else {
        delete rest[question];
      }
      return rest;
    });
  }

  return (
    <section className="rounded-lg border border-[var(--color-accent)] bg-[var(--color-panel)] p-4">
      <header className="mb-3 text-sm font-semibold text-[var(--color-accent)]">
        Claude has a question
      </header>

      {!answerable && (
        <div className="space-y-2">
          <p className="mb-2 text-sm text-[var(--color-muted)]">
            This question arrived with nothing to choose from. The raw request is
            below; use the composer to reply, or stop the session.
          </p>
          <InputView input={request.input} />
        </div>
      )}

      <div className="space-y-4">
        {answerable && questions.map((q) => (
          <fieldset key={q.question}>
            <legend className="mb-2 text-sm">{q.question}</legend>
            <div className="flex flex-wrap gap-2">
              {q.options.map((o) => {
                const selected = q.multiSelect
                  ? (answers[q.question]?.split(', ') ?? []).includes(o.label)
                  : answers[q.question] === o.label;
                return (
                  <button
                    key={o.label}
                    type="button"
                    onClick={() => toggle(q.question, o.label, q.multiSelect)}
                    title={o.description}
                    className={`rounded border px-3 py-1.5 text-sm ${
                      selected
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-black'
                        : 'border-[var(--color-border)]'
                    }`}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>

      <button
        type="button"
        disabled={busy || !complete}
        onClick={() => onAnswer(request.requestId, answers)}
        className="mt-4 rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
      >
        Send answer
      </button>
    </section>
  );
}
