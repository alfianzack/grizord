import type { Database } from 'better-sqlite3';
import type { GridAgentEvent, GridAgentEventType } from '@grid-agent/shared';

export function appendEvent(
  db: Database,
  sessionId: string,
  type: GridAgentEventType,
  payload: Record<string, unknown>,
): GridAgentEvent {
  const row = db.prepare(
    'SELECT COALESCE(MAX(seq), 0) AS max FROM event WHERE session_id = ?',
  ).get(sessionId) as { max: number };
  const seq = row.max + 1;
  const ts = Date.now();
  db.prepare(
    'INSERT INTO event (session_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)',
  ).run(sessionId, seq, ts, type, JSON.stringify(payload));
  return { seq, ts, type, payload };
}

export function listEvents(db: Database, sessionId: string, afterSeq: number): GridAgentEvent[] {
  const rows = db.prepare(
    'SELECT seq, ts, type, payload FROM event WHERE session_id = ? AND seq > ? ORDER BY seq',
  ).all(sessionId, afterSeq) as Array<{ seq: number; ts: number; type: string; payload: string }>;
  return rows.map((r) => ({
    seq: r.seq,
    ts: r.ts,
    type: r.type as GridAgentEventType,
    payload: JSON.parse(r.payload) as Record<string, unknown>,
  }));
}
