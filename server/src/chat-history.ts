import type { Database } from 'better-sqlite3';
import type { ChatSegment, Session } from '@grid-agent/shared';
import { getSession } from './db/sessions.ts';
import { listEvents } from './db/events.ts';

/**
 * A chat-view chat is one conversation that may span several session rows:
 * every restart, Stop-ended or failed session is continued by a new row whose
 * parent is the previous one. Root first.
 */
export function chainOf(db: Database, sessionId: string): Session[] {
  const chain: Session[] = [];
  const seen = new Set<string>();
  let cur = getSession(db, sessionId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentSessionId ? getSession(db, cur.parentSessionId) : null;
  }
  return chain;
}

/** The whole chain's transcript, one segment per session row. */
export function chatHistory(db: Database, sessionId: string): ChatSegment[] {
  return chainOf(db, sessionId).map((session) => {
    const events = listEvents(db, session.id, 0);
    const from = events.find((e) => e.type === 'state' && e.payload.subtype === 'resumed_from');
    return {
      session,
      events,
      resumedFromSdk: from ? String(from.payload.sdkSessionId) : null,
      resumedUpTo: from && typeof from.payload.upToUuid === 'string' ? from.payload.upToUuid : null,
    };
  });
}
