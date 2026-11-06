import type { Database } from 'better-sqlite3';
import type { PendingRequest, Session } from '@grid-agent/shared';
import { getAgent } from './db/agents.ts';
import { createSession, getSession, patchSession, findStaleSessions } from './db/sessions.ts';
import { appendEvent } from './db/events.ts';
import { LiveSession } from './live-session.ts';
import type { Bus } from './bus.ts';
import type { QueryFn } from './sdk.ts';

export interface StartInput {
  agentId: string;
  prompt: string;
  cwd?: string;
  resumeOf?: string;
  forkOf?: string;
}

export class Supervisor {
  #live = new Map<string, LiveSession>();
  private db: Database;
  private bus: Bus;
  private queryFn: QueryFn;

  constructor(db: Database, bus: Bus, queryFn: QueryFn) {
    this.db = db;
    this.bus = bus;
    this.queryFn = queryFn;
  }

  get(id: string): LiveSession | undefined {
    return this.#live.get(id);
  }

  /** Null when the session is not live or has nothing parked. */
  pendingRequestOf(id: string): PendingRequest | null {
    return this.#live.get(id)?.pendingRequest ?? null;
  }

  start(input: StartInput): Session {
    const agent = getAgent(this.db, input.agentId);
    if (!agent) throw new Error(`Unknown agent: ${input.agentId}`);

    const parentId = input.resumeOf ?? input.forkOf ?? null;
    let resume: string | undefined;
    if (parentId) {
      const parent = getSession(this.db, parentId);
      if (!parent) throw new Error(`Unknown parent session: ${parentId}`);
      if (!parent.sdkSessionId) {
        throw new Error(`Parent session ${parentId} has no sdk session id to resume from`);
      }
      resume = parent.sdkSessionId;
    }

    const row = createSession(this.db, {
      agentId: agent.id,
      prompt: input.prompt,
      cwd: input.cwd ?? agent.cwd,
      parentSessionId: parentId,
      origin: input.forkOf ? 'forked' : input.resumeOf ? 'resumed' : 'new',
    });

    const live = new LiveSession({
      db: this.db,
      bus: this.bus,
      queryFn: this.queryFn,
      sessionId: row.id,
      agent,
      prompt: input.prompt,
      cwd: row.cwd,
      resume,
      fork: Boolean(input.forkOf),
      // Without this the map grows for the process lifetime, pinning every
      // LiveSession ever started, and get() keeps returning ended sessions.
      onFinish: (id) => { this.#live.delete(id); },
    });
    this.#live.set(row.id, live);
    live.start();
    return getSession(this.db, row.id)!;
  }

  /** Any session still marked live belongs to a process that no longer exists. */
  recoverStaleSessions(): number {
    const stale = findStaleSessions(this.db);
    for (const s of stale) {
      patchSession(this.db, s.id, {
        state: 'error',
        endedAt: Date.now(),
        errorText: 'interrupted by backend restart',
        currentActivity: null,
      });
      appendEvent(this.db, s.id, 'error', { reason: 'interrupted by backend restart' });
    }
    return stale.length;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#live.values()].map((l) => l.stop()));
    this.#live.clear();
  }
}
