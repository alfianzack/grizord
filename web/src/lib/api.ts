import type {
  Agent, ChatSegment, EarlierChat, NewAgent, GridAgentEvent, Session, SessionSummary,
} from '@grid-agent/shared';
import { getBridge } from './bridge';

export const API_BASE =
  process.env.NEXT_PUBLIC_GRID_AGENT_API ?? 'http://localhost:8787';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Two transports, one surface. Inside the desktop app the bridge is present and
 * everything goes over IPC to the in-process supervisor; in a browser it falls
 * back to HTTP. Callers never know which — they only see `ApiError.status`, and
 * main maps its errors onto the same statuses the routes return.
 */
async function viaBridge<T>(op: string, args: unknown[]): Promise<T> {
  const result = (await getBridge()!.data.call(op, ...args)) as
    | { ok: true; value: T }
    | { ok: false; status: number; message: string };
  if (!result.ok) throw new ApiError(result.status, result.message);
  return result.value;
}

async function viaHttp<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) throw new ApiError(res.status, (await res.text()) || res.statusText);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function call<T>(op: string, args: unknown[], http: () => Promise<T>): Promise<T> {
  return getBridge() ? viaBridge<T>(op, args) : http();
}

/** Chat view lives in the desktop app; the browser build has no project folders. */
const desktopOnly = <T>(): Promise<T> =>
  Promise.reject(new ApiError(501, 'only in the desktop app'));

const post = (path: string, body: unknown) =>
  viaHttp<void>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  listAgents: () =>
    call<Agent[]>('listAgents', [], () => viaHttp('/api/agents')),

  createAgent: (input: NewAgent) =>
    call<Agent>('createAgent', [input], () =>
      viaHttp('/api/agents', { method: 'POST', body: JSON.stringify(input) })),

  updateAgent: (id: string, input: NewAgent) =>
    call<Agent>('updateAgent', [id, input], () =>
      viaHttp(`/api/agents/${id}`, { method: 'PUT', body: JSON.stringify(input) })),

  deleteAgent: (id: string) =>
    call<void>('deleteAgent', [id], () =>
      viaHttp(`/api/agents/${id}`, { method: 'DELETE' })),

  listSessions: () =>
    call<SessionSummary[]>('listSessions', [], () => viaHttp('/api/sessions')),

  getSession: (id: string) =>
    call<{ session: Session; events: GridAgentEvent[] }>('getSession', [id], () =>
      viaHttp(`/api/sessions/${id}`)),

  startSession: (input: {
    agentId: string; prompt: string; cwd?: string; resumeOf?: string; forkOf?: string;
  }) =>
    call<Session>('startSession', [input], () =>
      viaHttp('/api/sessions', { method: 'POST', body: JSON.stringify(input) })),

  say: (id: string, text: string) =>
    call<void>('say', [id, text], () => post(`/api/sessions/${id}/say`, { text })),

  stop: (id: string) =>
    call<void>('stop', [id], () =>
      viaHttp(`/api/sessions/${id}/stop`, { method: 'POST' })),

  decidePermission: (
    id: string, requestId: string, decision: 'allow' | 'deny', message?: string, always?: boolean,
  ) =>
    call<void>(
      'decidePermission',
      always === undefined ? [id, requestId, decision, message] : [id, requestId, decision, message, always],
      () => post(`/api/sessions/${id}/permission`, { requestId, decision, message, ...(always ? { always } : {}) }),
    ),

  /** Stops the current turn only; the session stays open. */
  interrupt: (id: string) =>
    call<void>('interrupt', [id], () =>
      viaHttp(`/api/sessions/${id}/interrupt`, { method: 'POST' })),

  startChatSession: (
    projectId: string,
    input: { prompt: string; parentSessionId?: string; resumeSdkSessionId?: string },
  ) => call<Session>('startChatSession', [projectId, input], desktopOnly),

  chatHistory: (sessionId: string) =>
    call<ChatSegment[]>('chatHistory', [sessionId], desktopOnly),

  listEarlierChats: (projectId: string) =>
    call<EarlierChat[]>('listEarlierChats', [projectId], desktopOnly),

  /** upToUuid: draw only up to where this chat resumed it (later turns are the chat's own). */
  earlierHistory: (projectId: string, sdkSessionId: string, upToUuid?: string | null) =>
    call<GridAgentEvent[]>(
      'earlierHistory',
      upToUuid ? [projectId, sdkSessionId, upToUuid] : [projectId, sdkSessionId],
      desktopOnly,
    ),

  answerQuestion: (id: string, requestId: string, answers: Record<string, string>) =>
    call<void>('answerQuestion', [id, requestId, answers], () =>
      post(`/api/sessions/${id}/question`, { requestId, answers })),
};
