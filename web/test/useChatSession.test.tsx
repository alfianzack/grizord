import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { PendingRequest, SessionSummary } from '@grid-agent/shared';
import type { Chat } from '@/lib/workspace';

const api = vi.hoisted(() => ({
  say: vi.fn(), startChatSession: vi.fn(), interrupt: vi.fn(), decidePermission: vi.fn(),
  answerQuestion: vi.fn(), chatHistory: vi.fn(), earlierHistory: vi.fn(),
}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<typeof import('@/lib/api')>()), api }));
vi.mock('@/lib/useSessionStream', () => ({
  useSessionStream: () => ({ events: [], liveText: '', connected: true }),
}));

import { useChatSession } from '@/lib/useChatSession';
import { ApiError } from '@/lib/api';

const chat = (over: Partial<Chat> = {}): Chat => ({
  id: 'sdk:1', agentId: 'claude-chat', agentLabel: 'Claude (chat)', title: 't', kind: 'sdk', sessionId: null, ...over,
});
const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's1', agentId: 'grid-agent-chat', agentName: 'Claude (chat)', state: 'running', currentActivity: null,
  turns: 0, costUsd: 0, startedAt: 1, endedAt: null, origin: 'new', parentSessionId: null, pendingRequest: null, ...over,
});
const pending: PendingRequest = {
  requestId: 'r', kind: 'permission', toolName: 'Bash', input: {}, questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
};

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.chatHistory.mockResolvedValue([]);
  api.earlierHistory.mockResolvedValue([]);
  api.say.mockResolvedValue(undefined);
  api.interrupt.mockResolvedValue(undefined);
});

describe('useChatSession', () => {
  it('pending request shows from the summary even when the stream has none', () => {
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1' }), summary: summary({ pendingRequest: pending }), onSession: vi.fn(),
    }));
    expect(result.current.pending).toEqual(pending);
  });

  it('two quick sends with no live session start exactly one session', async () => {
    let resolve!: (v: unknown) => void;
    api.startChatSession.mockReturnValue(new Promise((r) => { resolve = r; }));
    const onSession = vi.fn();
    const { result } = renderHook(() => useChatSession({ projectId: 'p', chat: chat(), summary: null, onSession }));
    let a!: Promise<boolean>;
    let b!: Promise<boolean>;
    act(() => { a = result.current.send('hi'); b = result.current.send('hi'); });
    await act(async () => { resolve({ id: 'new' }); await a; await b; });
    expect(api.startChatSession).toHaveBeenCalledTimes(1);
    expect(await b).toBe(false);
    expect(onSession).toHaveBeenCalledWith('new');
  });

  it('send on a live session uses say', async () => {
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1' }), summary: summary(), onSession: vi.fn(),
    }));
    await act(async () => { expect(await result.current.send('more')).toBe(true); });
    expect(api.say).toHaveBeenCalledWith('s1', 'more');
    expect(api.startChatSession).not.toHaveBeenCalled();
  });

  it('send on an ended session continues with parentSessionId', async () => {
    api.startChatSession.mockResolvedValue({ id: 's2' });
    const onSession = vi.fn();
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1' }), summary: summary({ endedAt: 5, state: 'done' }), onSession,
    }));
    await act(async () => { await result.current.send('again'); });
    expect(api.startChatSession).toHaveBeenCalledWith('p', { prompt: 'again', parentSessionId: 's1' });
    expect(onSession).toHaveBeenCalledWith('s2');
  });

  it('falls back to continuing when say finds the session already ended', async () => {
    api.say.mockRejectedValue(new ApiError(409, 'session has already ended'));
    api.startChatSession.mockResolvedValue({ id: 's2' });
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1' }), summary: summary(), onSession: vi.fn(),
    }));
    await act(async () => { expect(await result.current.send('x')).toBe(true); });
    expect(api.startChatSession).toHaveBeenCalledWith('p', { prompt: 'x', parentSessionId: 's1' });
  });

  it('send on an earlier chat passes resumeSdkSessionId', async () => {
    api.startChatSession.mockResolvedValue({ id: 's9' });
    const onSession = vi.fn();
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ resumeSdkSessionId: 'ext' }), summary: null, onSession,
    }));
    await act(async () => { await result.current.send('continue'); });
    expect(api.startChatSession).toHaveBeenCalledWith('p', { prompt: 'continue', resumeSdkSessionId: 'ext' });
    expect(onSession).toHaveBeenCalledWith('s9');
  });

  it('a failed send returns false and shows the error', async () => {
    api.startChatSession.mockRejectedValue(new Error('folder no longer exists: /x'));
    const { result } = renderHook(() => useChatSession({ projectId: 'p', chat: chat(), summary: null, onSession: vi.fn() }));
    await act(async () => { expect(await result.current.send('hi')).toBe(false); });
    expect(result.current.error).toBe('folder no longer exists: /x');
  });

  it('flags an earlier chat whose history is gone', async () => {
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ resumeSdkSessionId: 'gone' }), summary: null, onSession: vi.fn(),
    }));
    await waitFor(() => expect(result.current.historyMissing).toBe(true));
    expect(api.earlierHistory).toHaveBeenCalledWith('p', 'gone', null);
  });

  it('draws an earlier session only up to where the chat resumed it, once its own history is in', async () => {
    api.chatHistory.mockResolvedValue([{ session: summary() as never, events: [], resumedFromSdk: 'ext', resumedUpTo: 'u-7' }]);
    api.earlierHistory.mockResolvedValue([{ seq: 1, ts: 0, type: 'user_message', payload: { text: 'old' } }]);
    renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1', resumeSdkSessionId: 'ext' }), summary: summary(), onSession: vi.fn(),
    }));
    await waitFor(() => expect(api.earlierHistory).toHaveBeenCalled());
    expect(api.earlierHistory.mock.calls).toEqual([['p', 'ext', 'u-7']]);
  });

  it('loads earlier history for a chat whose first session resumed one', async () => {
    api.chatHistory.mockResolvedValue([{ session: summary() as never, events: [], resumedFromSdk: 'ext', resumedUpTo: null }]);
    api.earlierHistory.mockResolvedValue([{ seq: 1, ts: 0, type: 'user_message', payload: { text: 'old' } }]);
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1' }), summary: summary(), onSession: vi.fn(),
    }));
    await waitFor(() => expect(result.current.items.some((i) => i.kind === 'user')).toBe(true));
    expect(api.earlierHistory).toHaveBeenCalledWith('p', 'ext', null);
  });

  it('stop interrupts the session', async () => {
    const { result } = renderHook(() => useChatSession({
      projectId: 'p', chat: chat({ sessionId: 's1' }), summary: summary(), onSession: vi.fn(),
    }));
    await act(async () => { result.current.stop(); });
    expect(api.interrupt).toHaveBeenCalledWith('s1');
  });
});
