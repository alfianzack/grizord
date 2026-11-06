import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Suspense } from 'react';
import {
  render, screen, waitFor, act,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SessionSummary } from '@grid-agent/shared';

const { listSessions, startSession } = vi.hoisted(() => ({
  listSessions: vi.fn(), startSession: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  // The session id moved from a route segment to a query parameter when the UI
  // became a static export the desktop app loads from disk.
  useSearchParams: () => new URLSearchParams('id=s1'),
}));

vi.mock('@/lib/useSessionStream', () => ({
  useSessionStream: () => ({ events: [], liveText: '', connected: true }),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, listSessions, startSession } };
});

import SessionPage from '@/app/session/page';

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
  // The page suspends while reading its search params, so the
  // initial mount itself — not just a later flush — must happen inside an
  // awaited act() call.
  await act(async () => {
    utils = render(
      <QueryClientProvider client={client}>
        <Suspense fallback="loading…">
          <SessionPage />
        </Suspense>
      </QueryClientProvider>,
    );
  });
  return utils;
}

describe('SessionPage', () => {
  beforeEach(() => {
    listSessions.mockReset();
    startSession.mockReset();
  });

  it('keeps the composer and stop button disabled until the summary has loaded', async () => {
    // Never resolves during this test, simulating the window before the first poll lands.
    listSessions.mockReturnValue(new Promise(() => {}));
    await renderPage();

    // It must NOT claim the session has ended: it is simply not known yet.
    const composerInput = await screen.findByPlaceholderText(
      /loading/i, {}, { timeout: 5000 },
    );
    expect(composerInput).toBeDisabled();
    expect(screen.queryByPlaceholderText(/ended/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fork' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();
  });

  it('enables the composer and stop button once a live summary loads', async () => {
    listSessions.mockResolvedValue([summaryFor({ endedAt: null })]);
    await renderPage();

    await waitFor(() => {
      expect(screen.getByPlaceholderText('say something to this agent…')).not.toBeDisabled();
    }, { timeout: 5000 });
    expect(screen.getByRole('button', { name: 'Stop' })).not.toBeDisabled();
  });

  it('stops polling the session table once the session has ended', async () => {
    // An open tab on a finished session otherwise rescans every second for as
    // long as it stays open, forever.
    listSessions.mockResolvedValue([summaryFor({ state: 'done', endedAt: Date.now() })]);
    await renderPage();
    await waitFor(() => {
      expect(screen.getByPlaceholderText('session has ended')).toBeInTheDocument();
    }, { timeout: 5000 });

    const callsAfterLoad = listSessions.mock.calls.length;
    await act(async () => { await new Promise((r) => setTimeout(r, 2500)); });
    expect(listSessions.mock.calls.length).toBe(callsAfterLoad);
  });

  it('keeps polling while the session is still live', async () => {
    listSessions.mockResolvedValue([summaryFor({ endedAt: null })]);
    await renderPage();
    await waitFor(() => {
      expect(screen.getByPlaceholderText('say something to this agent…')).toBeInTheDocument();
    }, { timeout: 5000 });

    const callsAfterLoad = listSessions.mock.calls.length;
    await act(async () => { await new Promise((r) => setTimeout(r, 2500)); });
    expect(listSessions.mock.calls.length).toBeGreaterThan(callsAfterLoad);
  });

  it('starts only one session when Fork is double-clicked', async () => {
    // Fork spawns a REAL Claude session. Without an in-flight guard a
    // double-click on a slow backend creates two and bills the operator twice.
    listSessions.mockResolvedValue([summaryFor({ endedAt: null })]);
    let release!: (s: { id: string }) => void;
    startSession.mockReturnValue(new Promise((r) => { release = r; }));
    await renderPage();

    const fork = await screen.findByRole('button', { name: 'Fork' });
    await waitFor(() => expect(fork).toBeEnabled(), { timeout: 5000 });
    await userEvent.click(fork);
    await waitFor(() => expect(fork).toBeDisabled());
    await userEvent.click(fork);

    expect(startSession).toHaveBeenCalledTimes(1);
    await act(async () => { release({ id: 's2' }); });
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
