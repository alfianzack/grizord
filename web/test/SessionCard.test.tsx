import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SessionCard } from '@/components/SessionCard';
import type { SessionSummary } from '@rowan/shared';

function summary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1', agentId: 'a1', agentName: 'test-fixer', state: 'running',
    currentActivity: 'Bash: npm test', turns: 14, costUsd: 0.42,
    startedAt: Date.now() - 158_000, endedAt: null, origin: 'new',
    parentSessionId: null, pendingRequest: null, ...over,
  };
}

describe('SessionCard', () => {
  it('shows agent, activity, turns and cost', () => {
    render(<SessionCard summary={summary()} onDecide={vi.fn()} onAnswer={vi.fn()} />);
    expect(screen.getByText('test-fixer')).toBeInTheDocument();
    expect(screen.getByText('Bash: npm test')).toBeInTheDocument();
    expect(screen.getByText(/14 turns/)).toBeInTheDocument();
    expect(screen.getByText(/\$0\.4200/)).toBeInTheDocument();
  });

  it('renders approve/deny inline when a permission is parked', () => {
    render(
      <SessionCard
        summary={summary({
          state: 'awaiting_permission',
          pendingRequest: {
            requestId: 'r1', kind: 'permission', toolName: 'Bash',
            input: { command: 'rm -rf build/' }, questions: null, since: 0,
          },
        })}
        onDecide={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
    expect(screen.getByText(/rm -rf build\//)).toBeInTheDocument();
  });

  it('renders a question card instead when the park is a question', () => {
    render(
      <SessionCard
        summary={summary({
          state: 'awaiting_input',
          pendingRequest: {
            requestId: 'r2', kind: 'question', toolName: 'AskUserQuestion', input: {},
            questions: [{
              question: 'Which runner?', header: 'Runner',
              options: [{ label: 'vitest', description: 'fast' }], multiSelect: false,
            }],
            since: 0,
          },
        })}
        onDecide={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByText('Which runner?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve/i })).not.toBeInTheDocument();
  });

  it('marks a forked session with its parent', () => {
    render(
      <SessionCard
        summary={summary({ origin: 'forked', parentSessionId: 'sPARENT' })}
        onDecide={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByText(/forked/i)).toBeInTheDocument();
  });

  it('disables the approve/deny buttons when busy, enables them otherwise', () => {
    const pendingSummary = summary({
      state: 'awaiting_permission',
      pendingRequest: {
        requestId: 'r1', kind: 'permission', toolName: 'Bash',
        input: { command: 'rm -rf build/' }, questions: null, since: 0,
      },
    });

    const { rerender } = render(
      <SessionCard summary={pendingSummary} onDecide={vi.fn()} onAnswer={vi.fn()} busy />,
    );
    expect(screen.getByRole('button', { name: /approve/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /deny/i })).toBeDisabled();

    rerender(
      <SessionCard summary={pendingSummary} onDecide={vi.fn()} onAnswer={vi.fn()} busy={false} />,
    );
    expect(screen.getByRole('button', { name: /approve/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /deny/i })).toBeEnabled();
  });
});
