import type { Database } from 'better-sqlite3';
import type { PendingRequest, Session } from '@grid-agent/shared';
import { getAgent } from './db/agents.ts';
import { createSession, getSession, patchSession, findStaleSessions } from './db/sessions.ts';
import { appendEvent } from './db/events.ts';
import { LiveSession } from './live-session.ts';
import type { Bus } from './bus.ts';
import type { QueryFn } from './sdk.ts';
import { isChatAgent } from './chat-agent.ts';
import { chainOf, chatHistory } from './chat-history.ts';

export interface StartInput {
  agentId: string;
  prompt: string;
  cwd?: string;
  resumeOf?: string;
  forkOf?: string;
  /**
   * Resume a Claude Code session by its own id, for one that was never a Grid
   * Agent session (a terminal or VS Code chat). Excludes resumeOf and forkOf.
   */
  resumeSdkSessionId?: string;
  /** The last message of that session at the moment it was resumed; see ChatSegment.resumedUpTo. */
  resumeSdkUpTo?: string;
}

export class Supervisor {
  #live = new Map<string, LiveSession>();
  private db: Database;
  private bus: Bus;
  private queryFn: QueryFn;

  #projectTrusted: ((cwd: string) => boolean) | undefined;

  constructor(db: Database, bus: Bus, queryFn: QueryFn, projectTrusted?: (cwd: string) => boolean) {
    this.db = db;
    this.bus = bus;
    this.queryFn = queryFn;
    this.#projectTrusted = projectTrusted;
  }

  /** The Claude Code session to resume when continuing a chat from this parent. */
  #resumeTargetOf(parentId: string): string | undefined {
    const chain = chainOf(this.db, parentId);
    // The nearest session that got as far as the SDK's hello. One that died
    // before it has nothing to resume, but an older one does: skipping it keeps
    // the conversation instead of starting Claude over with no memory of it.
    for (let i = chain.length - 1; i >= 0; i--) {
      if (chain[i].sdkSessionId) return chain[i].sdkSessionId!;
    }
    return chatHistory(this.db, chain[0].id)[0]?.resumedFromSdk ?? undefined;
  }

  /** Refuses a second writer on a Claude Code session a live session already holds. */
  #assertNotLive(sdkSessionId: string | undefined, parentId: string | null): void {
    for (const [id, live] of this.#live) {
      if (live.ended) continue;
      const row = getSession(this.db, id);
      if (id === parentId || (sdkSessionId && row?.sdkSessionId === sdkSessionId)) {
        throw new Error('that chat is still running; send to it instead of starting another');
      }
    }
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

    if (input.resumeSdkSessionId && (input.resumeOf || input.forkOf)) {
      throw new Error('only one of resumeSdkSessionId, resumeOf or forkOf may be given');
    }
    const parentId = input.resumeOf ?? input.forkOf ?? null;
    let resume: string | undefined = input.resumeSdkSessionId;
    if (parentId) {
      const parent = getSession(this.db, parentId);
      if (!parent) throw new Error(`Unknown parent session: ${parentId}`);
      if (parent.sdkSessionId) {
        resume = parent.sdkSessionId;
      } else if (isChatAgent(agent) && input.resumeOf) {
        // Died before the SDK said hello: resume the nearest earlier session in
        // the chain, or start fresh if there is none, still linked to the parent.
        resume = this.#resumeTargetOf(parentId);
      } else {
        throw new Error(`Parent session ${parentId} has no sdk session id to resume from`);
      }
    }
    if (isChatAgent(agent)) this.#assertNotLive(resume, input.resumeOf ?? null);

    const row = createSession(this.db, {
      agentId: agent.id,
      prompt: input.prompt,
      cwd: input.cwd ?? agent.cwd,
      parentSessionId: parentId,
      origin: input.forkOf ? 'forked' : (input.resumeOf || input.resumeSdkSessionId) ? 'resumed' : 'new',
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
      projectTrusted: this.#projectTrusted,
      // Without this the map grows for the process lifetime, pinning every
      // LiveSession ever started, and get() keeps returning ended sessions.
      onFinish: (id) => { this.#live.delete(id); },
    });
    this.#live.set(row.id, live);
    if (input.resumeSdkSessionId) {
      // First in the transcript, so the history view knows to draw the
      // earlier session's messages before this one's.
      appendEvent(this.db, row.id, 'state', {
        subtype: 'resumed_from', sdkSessionId: input.resumeSdkSessionId,
        upToUuid: input.resumeSdkUpTo ?? null,
      });
    }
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
