import type {
  Agent, NewAgent, RowanEvent, Session, SessionSummary,
} from '@rowan/shared';

export const API_BASE =
  process.env.NEXT_PUBLIC_ROWAN_API ?? 'http://localhost:8787';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      message = (await res.text()) || res.statusText;
    } catch {
      // body already consumed (e.g. reused mock Response in tests) — fall back to statusText
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const post = (path: string, body: unknown) =>
  request<void>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  listAgents: () => request<Agent[]>('/api/agents'),
  createAgent: (input: NewAgent) =>
    request<Agent>('/api/agents', { method: 'POST', body: JSON.stringify(input) }),
  updateAgent: (id: string, input: NewAgent) =>
    request<Agent>(`/api/agents/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  deleteAgent: (id: string) =>
    request<void>(`/api/agents/${id}`, { method: 'DELETE' }),

  listSessions: () => request<SessionSummary[]>('/api/sessions'),
  getSession: (id: string) =>
    request<{ session: Session; events: RowanEvent[] }>(`/api/sessions/${id}`),
  startSession: (input: {
    agentId: string; prompt: string; cwd?: string; resumeOf?: string; forkOf?: string;
  }) => request<Session>('/api/sessions', { method: 'POST', body: JSON.stringify(input) }),

  say: (id: string, text: string) => post(`/api/sessions/${id}/say`, { text }),
  stop: (id: string) => request<void>(`/api/sessions/${id}/stop`, { method: 'POST' }),
  decidePermission: (
    id: string, requestId: string, decision: 'allow' | 'deny', message?: string,
  ) => post(`/api/sessions/${id}/permission`, { requestId, decision, message }),
  answerQuestion: (id: string, requestId: string, answers: Record<string, string>) =>
    post(`/api/sessions/${id}/question`, { requestId, answers }),
};
