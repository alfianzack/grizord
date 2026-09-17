import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Suspense } from 'react';
import {
  render, screen, waitFor, act,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SessionSummary } from '@rowan/shared';

const { listSessions } = vi.hoisted(() => ({ listSessions: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/lib/useSessionStream', () => ({
  useSessionStream: () => ({ events: [], liveText: '', connected: true }),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, listSessions } };
});

import SessionPage from '@/app/sessions/[id]/page';

function summaryFor(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id: 's1',
    agentId: 'a1',
    agentName: 'demo agent',
    state: 'running',
    endedAt: null,
    pendingRequest: null,
    ...overrides,
  } as SessionSummary;
}

async function renderPage() {
  const client = new QueryClient();
  let utils!: ReturnType<typeof render>;
  // The page suspends on `use(params)` during its first render, so the
  // initial mount itself — not just a later flush — must happen inside an
  // awaited act() call.
  await act(async () => {
    utils = render(
      <QueryClientProvider client={client}>
        <Suspense fallback="loading…">
          <SessionPage params={Promise.resolve({ id: 's1' })} />
        </Suspense>
      </QueryClientProvider>,
    );
  });
  return utils;
}

describe('SessionPage', () => {
  beforeEach(() => {
    listSessions.mockReset();
  });

  it('keeps the composer and stop button disabled until the summary has loaded', async () => {
    // Never resolves during this test, simulating the window before the first poll lands.
    listSessions.mockReturnValue(new Promise(() => {}));
    await renderPage();

    const composerInput = await screen.findByPlaceholderText(
      'session has ended', {}, { timeout: 5000 },
    );
    expect(composerInput).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  });

  it('enables the composer and stop button once a live summary loads', async () => {
    listSessions.mockResolvedValue([summaryFor({ endedAt: null })]);
    await renderPage();

    await waitFor(() => {
      expect(screen.getByPlaceholderText('say something to this agent…')).not.toBeDisabled();
    }, { timeout: 5000 });
    expect(screen.getByRole('button', { name: 'Stop' })).not.toBeDisabled();
  });

  it('keeps the composer and stop button disabled once the summary shows the session ended', async () => {
    listSessions.mockResolvedValue([summaryFor({ endedAt: Date.now() })]);
    await renderPage();

    await waitFor(() => {
      expect(screen.getByPlaceholderText('session has ended')).toBeDisabled();
    }, { timeout: 5000 });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  });
});
