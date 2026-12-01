import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { SessionSummary } from '@grid-agent/shared';

const { listSessions } = vi.hoisted(() => ({ listSessions: vi.fn() }));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, listSessions } };
});

import { useDashboardStream } from '@/lib/useDashboardStream';

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
  emit(data: unknown) { this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) })); }
}

function summary(over: Partial<SessionSummary>): SessionSummary {
  return {
    id: 's1', agentId: 'a1', agentName: 'test-fixer', state: 'running',
    currentActivity: null, turns: 0, costUsd: 0, startedAt: 0, endedAt: null,
    origin: 'new', parentSessionId: null, pendingRequest: null, ...over,
  };
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource);
  listSessions.mockReset();
  listSessions.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllGlobals(); FakeEventSource.last = null; });

describe('useDashboardStream', () => {
  it('connects to the dashboard stream', () => {
    renderHook(() => useDashboardStream());
    expect(FakeEventSource.last!.url).toContain('/api/stream');
  });

  it('collects summaries', async () => {
    const { result } = renderHook(() => useDashboardStream());
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1' })); });
    await waitFor(() => expect(result.current.summaries).toHaveLength(1));
  });

  it('replaces a summary by id rather than appending a duplicate', async () => {
    const { result } = renderHook(() => useDashboardStream());
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1', turns: 1 })); });
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1', turns: 5 })); });
    await waitFor(() => {
      expect(result.current.summaries).toHaveLength(1);
      expect(result.current.summaries[0].turns).toBe(5);
    });
  });

  it('seeds from the enriched sessions list so a parked session has its buttons on load', async () => {
    const pendingRequest: SessionSummary['pendingRequest'] = {
      requestId: 'req-1', kind: 'permission', toolName: 'Bash',
      input: { command: 'ls' }, questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
    };
    listSessions.mockResolvedValue([
      summary({ id: 'parked', state: 'awaiting_permission', pendingRequest }),
    ]);
    const { result } = renderHook(() => useDashboardStream());
    await waitFor(() => {
      expect(result.current.summaries[0]?.pendingRequest).toEqual(pendingRequest);
    });
  });

  it('never lets a late seed overwrite what the stream already pushed', async () => {
    let release!: (v: SessionSummary[]) => void;
    listSessions.mockReturnValue(new Promise<SessionSummary[]>((r) => { release = r; }));
    const { result } = renderHook(() => useDashboardStream());
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1', turns: 7 })); });
    await act(async () => { release([summary({ id: 's1', turns: 0 })]); });
    await waitFor(() => expect(result.current.summaries[0].turns).toBe(7));
  });

  it('closes the stream on unmount so reconnects do not pile up', () => {
    const { unmount } = renderHook(() => useDashboardStream());
    const es = FakeEventSource.last!;
    unmount();
    expect(es.closed).toBe(true);
  });
});
