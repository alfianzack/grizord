import type {
  Agent, NewAgent, GridAgentEvent, Session, SessionSummary,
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
    id: string, requestId: string, decision: 'allow' | 'deny', message?: string,
  ) =>
    call<void>('decidePermission', [id, requestId, decision, message], () =>
      post(`/api/sessions/${id}/permission`, { requestId, decision, message })),

  answerQuestion: (id: string, requestId: string, answers: Record<string, string>) =>
    call<void>('answerQuestion', [id, requestId, answers], () =>
      post(`/api/sessions/${id}/question`, { requestId, answers })),
};
