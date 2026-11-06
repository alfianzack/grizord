import type { Database } from 'better-sqlite3';
import { ulid } from 'ulid';
import type { Session, SessionSummary, SessionState, SessionOrigin } from '@grid-agent/shared';

export interface NewSessionRow {
  agentId: string;
  prompt: string;
  cwd: string;
  parentSessionId: string | null;
  origin: SessionOrigin;
}

const LIVE_STATES = ['starting', 'running', 'awaiting_permission', 'awaiting_input', 'stopping'];

interface Row {
  id: string; sdk_session_id: string | null; agent_id: string; prompt: string; cwd: string;
  state: string; current_activity: string | null; turns: number; input_tokens: number;
  output_tokens: number; cost_usd: number; started_at: number; ended_at: number | null;
  error_text: string | null; parent_session_id: string | null; origin: string;
}

interface SummaryRow {
  id: string; agent_id: string; agent_name: string; state: string;
  current_activity: string | null; turns: number; cost_usd: number;
  started_at: number; ended_at: number | null; origin: string;
  parent_session_id: string | null;
}

function toSession(r: Row): Session {
  return {
    id: r.id,
    sdkSessionId: r.sdk_session_id,
    agentId: r.agent_id,
    prompt: r.prompt,
    cwd: r.cwd,
    state: r.state as Session['state'],
    currentActivity: r.current_activity,
    turns: r.turns,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costUsd: r.cost_usd,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    errorText: r.error_text,
    parentSessionId: r.parent_session_id,
    origin: r.origin as SessionOrigin,
  };
}

export function createSession(db: Database, input: NewSessionRow): Session {
  const id = ulid();
  db.prepare(
    `INSERT INTO session (id, agent_id, prompt, cwd, state, started_at, parent_session_id, origin)
     VALUES (?, ?, ?, ?, 'starting', ?, ?, ?)`,
  ).run(id, input.agentId, input.prompt, input.cwd, Date.now(), input.parentSessionId, input.origin);
  return getSession(db, id)!;
}

export function getSession(db: Database, id: string): Session | null {
  const row = db.prepare('SELECT * FROM session WHERE id = ?').get(id) as Row | undefined;
  return row ? toSession(row) : null;
}

const COLUMN_OF: Record<string, string> = {
  sdkSessionId: 'sdk_session_id', state: 'state', currentActivity: 'current_activity',
  turns: 'turns', inputTokens: 'input_tokens', outputTokens: 'output_tokens',
  costUsd: 'cost_usd', endedAt: 'ended_at', errorText: 'error_text',
};

export function patchSession(db: Database, id: string, patch: Partial<Session>): void {
  const entries = Object.entries(patch).filter(([k]) => k in COLUMN_OF);
  if (!entries.length) return;
  const sets = entries.map(([k]) => `${COLUMN_OF[k]} = ?`).join(', ');
  const values = entries.map(([, v]) => v as string | number | null);
  db.prepare(`UPDATE session SET ${sets} WHERE id = ?`).run(...values, id);
}

export function listSessionSummaries(db: Database): SessionSummary[] {
  const rows = db.prepare(
    `SELECT s.id, s.agent_id, a.name AS agent_name, s.state, s.current_activity,
            s.turns, s.cost_usd, s.started_at, s.ended_at, s.origin, s.parent_session_id
     FROM session s JOIN agent a ON a.id = s.agent_id
     ORDER BY s.started_at DESC`,
  ).all() as SummaryRow[];
  return rows.map((r) => ({
    id: r.id,
    agentId: r.agent_id,
    agentName: r.agent_name,
    state: r.state as SessionState,
    currentActivity: r.current_activity,
    turns: r.turns,
    costUsd: r.cost_usd,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    origin: r.origin as SessionOrigin,
    parentSessionId: r.parent_session_id,
    pendingRequest: null,
  }));
}

export function findStaleSessions(db: Database): Session[] {
  const placeholders = LIVE_STATES.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT * FROM session WHERE state IN (${placeholders}) ORDER BY started_at`,
  ).all(...LIVE_STATES) as Row[];
  return rows.map(toSession);
}
