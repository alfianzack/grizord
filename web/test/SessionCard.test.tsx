import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SessionCard } from '@/components/SessionCard';
import type { SessionSummary } from '@grid-agent/shared';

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
            input: { command: 'rm -rf build/' }, questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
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
            since: 0, canAlwaysAllow: false, alwaysLabel: null,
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

  it('does not carry a typed deny reason into the next request', async () => {
    const withRequest = (requestId: string, command: string) => summary({
      state: 'awaiting_permission',
      pendingRequest: {
        requestId, kind: 'permission', toolName: 'Bash',
        input: { command }, questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
      },
    });
    const onDecide = vi.fn();

    const { rerender } = render(
      <SessionCard summary={withRequest('r1', 'rm -rf build/')} onDecide={onDecide} onAnswer={vi.fn()} />,
    );
    await userEvent.type(
      screen.getByPlaceholderText(/reason/i), 'never delete the build',
    );

    // A sibling park is revealed, or the agent parks again: same card slot,
    // different request. Without key={requestId} React reuses the instance and
    // the old reason ships with the new decision.
    rerender(
      <SessionCard summary={withRequest('r2', 'git push --force')} onDecide={onDecide} onAnswer={vi.fn()} />,
    );
    expect(screen.getByPlaceholderText(/reason/i)).toHaveValue('');

    await userEvent.click(screen.getByRole('button', { name: /deny/i }));
    expect(onDecide).toHaveBeenCalledWith('r2', 'deny', undefined);
  });

  it('does not carry answers into the next question', async () => {
    const questionSummary = (requestId: string) => summary({
      state: 'awaiting_input',
      pendingRequest: {
        requestId, kind: 'question', toolName: 'AskUserQuestion', input: {},
        questions: [{
          question: 'Which runner?', header: 'Runner',
          options: [{ label: 'vitest', description: 'fast' }], multiSelect: false,
        }],
        since: 0, canAlwaysAllow: false, alwaysLabel: null,
      },
    });
    const onAnswer = vi.fn();

    const { rerender } = render(
      <SessionCard summary={questionSummary('q1')} onDecide={vi.fn()} onAnswer={onAnswer} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'vitest' }));
    expect(screen.getByRole('button', { name: /send answer/i })).toBeEnabled();

    // The answers map is keyed by question TEXT and submitted whole, so a
    // reused instance would arrive already "complete" and send a choice the
    // operator never made for this request.
    rerender(
      <SessionCard summary={questionSummary('q2')} onDecide={vi.fn()} onAnswer={onAnswer} />,
    );
    expect(screen.getByRole('button', { name: /send answer/i })).toBeDisabled();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('disables the approve/deny buttons when busy, enables them otherwise', () => {
    const pendingSummary = summary({
      state: 'awaiting_permission',
      pendingRequest: {
        requestId: 'r1', kind: 'permission', toolName: 'Bash',
        input: { command: 'rm -rf build/' }, questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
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
