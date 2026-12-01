import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError, API_BASE } from '@/lib/api';

const fetchMock = vi.fn();
beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); });
afterEach(() => { vi.unstubAllGlobals(); });

function ok(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  }));
}

describe('api client', () => {
  it('defaults the base url to the local backend', () => {
    expect(API_BASE).toBe('http://localhost:8787');
  });

  it('lists sessions from the right url', async () => {
    fetchMock.mockReturnValue(ok([]));
    await api.listSessions();
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8787/api/sessions');
  });

  it('sends a permission decision with its requestId', async () => {
    fetchMock.mockReturnValue(Promise.resolve(new Response(null, { status: 204 })));
    await api.decidePermission('s1', 'req-9', 'allow');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8787/api/sessions/s1/permission');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      requestId: 'req-9', decision: 'allow', message: undefined,
    });
  });

  it('throws ApiError carrying the status and the server text', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(
      new Response('session has already ended', { status: 409 }),
    ));
    await expect(api.say('s1', 'hi')).rejects.toMatchObject({
      status: 409, message: 'session has already ended',
    });
    await expect(api.say('s1', 'hi')).rejects.toBeInstanceOf(ApiError);
  });

  it('returns undefined for a 204 rather than trying to parse json', async () => {
    fetchMock.mockReturnValue(Promise.resolve(new Response(null, { status: 204 })));
    await expect(api.stop('s1')).resolves.toBeUndefined();
  });
});

describe('chat operations over the desktop bridge', () => {
  const call = vi.fn();
  beforeEach(() => {
    call.mockReset();
    call.mockResolvedValue({ ok: true, value: 'v' });
    (window as unknown as { gridAgent?: unknown }).gridAgent = { pty: {}, data: { call }, app: {} };
  });
  afterEach(() => { delete (window as { gridAgent?: unknown }).gridAgent; });

  it('passes each chat op and its arguments in order', async () => {
    await api.startChatSession('p1', { prompt: 'hi', parentSessionId: 's0' });
    await api.chatHistory('s1');
    await api.listEarlierChats('p1');
    await api.earlierHistory('p1', 'sdk-1');
    await api.interrupt('s1');
    expect(call.mock.calls).toEqual([
      ['startChatSession', 'p1', { prompt: 'hi', parentSessionId: 's0' }],
      ['chatHistory', 's1'],
      ['listEarlierChats', 'p1'],
      ['earlierHistory', 'p1', 'sdk-1'],
      ['interrupt', 's1'],
    ]);
  });

  it('passes allow-always as the fifth decidePermission argument', async () => {
    await api.decidePermission('s1', 'r1', 'allow', undefined, true);
    expect(call.mock.calls[0]).toEqual(['decidePermission', 's1', 'r1', 'allow', undefined, true]);
  });
});

describe('chat operations in the browser build', () => {
  it('refuses the desktop-only chat ops with 501', async () => {
    await expect(api.listEarlierChats('p1')).rejects.toMatchObject({ status: 501 });
    await expect(api.startChatSession('p1', { prompt: 'x' })).rejects.toMatchObject({ status: 501 });
  });

  it('sends interrupt and allow-always over HTTP', async () => {
    fetchMock.mockReturnValue(Promise.resolve(new Response(null, { status: 204 })));
    await api.interrupt('s1');
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8787/api/sessions/s1/interrupt');
    fetchMock.mockReturnValue(Promise.resolve(new Response(null, { status: 204 })));
    await api.decidePermission('s1', 'r', 'allow', undefined, true);
    expect(JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string)).toMatchObject({ always: true });
  });
});
