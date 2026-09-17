'use client';

import { useState } from 'react';
import type { PendingRequest } from '@rowan/shared';

export function QuestionCard({
  request, onAnswer, busy = false,
}: {
  request: PendingRequest;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
  busy?: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = request.questions ?? [];
  const complete = questions.every((q) => answers[q.question]);

  return (
    <section className="rounded-lg border border-[var(--color-accent)] bg-[var(--color-panel)] p-4">
      <header className="mb-3 text-sm font-semibold text-[var(--color-accent)]">
        Claude has a question
      </header>

      <div className="space-y-4">
        {questions.map((q) => (
          <fieldset key={q.question}>
            <legend className="mb-2 text-sm">{q.question}</legend>
            <div className="flex flex-wrap gap-2">
              {q.options.map((o) => {
                const selected = answers[q.question] === o.label;
                return (
                  <button
                    key={o.label}
                    type="button"
                    onClick={() => setAnswers((a) => ({ ...a, [q.question]: o.label }))}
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
