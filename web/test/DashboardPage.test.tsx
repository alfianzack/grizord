import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SessionSummary } from '@grid-agent/shared';

const { useDashboardStream, decidePermission, answerQuestion } = vi.hoisted(() => ({
  useDashboardStream: vi.fn(),
  decidePermission: vi.fn(),
  answerQuestion: vi.fn(),
}));

vi.mock('@/lib/useDashboardStream', () => ({ useDashboardStream }));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, decidePermission, answerQuestion } };
});

import DashboardPage from '@/app/sessions/page';

function summary(over: Partial<SessionSummary>): SessionSummary {
  return {
    id: 's1',
    agentId: 'a1',
    agentName: 'test-fixer',
    state: 'running',
    currentActivity: null,
    turns: 0,
    costUsd: 0,
    startedAt: 0,
    endedAt: null,
    origin: 'new',
    parentSessionId: null,
    pendingRequest: null,
    ...over,
  };
}

const parked = (over: Partial<SessionSummary> = {}): SessionSummary => summary({
  state: 'awaiting_permission',
  pendingRequest: {
    requestId: 'req-1',
    kind: 'permission',
    toolName: 'Bash',
    input: { command: 'rm -rf build/' },
    questions: null,
    since: 0, canAlwaysAllow: false, alwaysLabel: null,
  },
  ...over,
});

function mountWith(summaries: SessionSummary[], connected = true) {
  useDashboardStream.mockReturnValue({ summaries, connected });
  return render(<DashboardPage />);
}

beforeEach(() => {
  useDashboardStream.mockReset();
  decidePermission.mockReset();
  decidePermission.mockResolvedValue(undefined);
  answerQuestion.mockReset();
  answerQuestion.mockResolvedValue(undefined);
});

describe('DashboardPage', () => {
  it('renders approve and deny for a session whose summary arrives already parked', () => {
    // The common entry path: the operator opens or refreshes the dashboard
    // while an agent is already blocked. A blocked agent emits nothing more,
    // so a card without buttons here never heals itself.
    mountWith([parked()]);

    expect(screen.getByRole('button', { name: /approve/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /deny/i })).toBeEnabled();
    expect(screen.getByText(/rm -rf build\//)).toBeInTheDocument();
  });

  it('puts the sessions that need the operator above everything else', () => {
    mountWith([
      summary({ id: 'run', state: 'running', agentName: 'runner' }),
      summary({ id: 'idle', state: 'awaiting_input', agentName: 'idler' }),
      parked({ id: 'park', agentName: 'parked-one' }),
      summary({ id: 'fin', state: 'done', endedAt: 1, agentName: 'finisher' }),
    ]);

    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Needs you (1)', 'Running (1)', 'Idle (1)', 'Finished (1)']);
  });

  it('sends the decision with the requestId of the card that was clicked', async () => {
    mountWith([
      parked({
        id: 'other',
        agentName: 'other-agent',
        pendingRequest: {
          requestId: 'req-other',
          kind: 'permission',
          toolName: 'Write',
          input: { file_path: '/tmp/x' },
          questions: null,
          since: 0, canAlwaysAllow: false, alwaysLabel: null,
        },
      }),
      parked({ id: 's1' }),
    ]);

    const cards = screen.getAllByRole('article');
    const mine = cards.find((c) => c.textContent?.includes('rm -rf build/'))!;
    await userEvent.click(within(mine).getByRole('button', { name: /approve/i }));

    expect(decidePermission).toHaveBeenCalledTimes(1);
    expect(decidePermission).toHaveBeenCalledWith('s1', 'req-1', 'allow', undefined);
  });
});
