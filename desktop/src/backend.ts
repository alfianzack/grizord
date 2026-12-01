/**
 * The session supervisor, running inside Electron main.
 *
 * This replaces the Hono HTTP layer for the desktop app: the same repositories
 * and the same Supervisor, exposed as plain methods for IPC instead of routes.
 * The HTTP server still exists for browser use; neither wraps the other, so the
 * one thing to watch is that both keep calling `summariesWithPending` rather
 * than growing their own copy — that drift is what broke the dashboard once.
 */
import type { Database } from 'better-sqlite3';
import type {
  Agent, ChatSegment, EarlierChat, NewAgent, GridAgentEvent, Session, SessionSummary,
} from '@grid-agent/shared';
import { openDb } from '../../server/src/db/index.ts';
import {
  createAgent, listAgents, getAgent, updateAgent, deleteAgent,
} from '../../server/src/db/agents.ts';
import { getSession } from '../../server/src/db/sessions.ts';
import { listEvents } from '../../server/src/db/events.ts';
import { summariesWithPending } from '../../server/src/summaries.ts';
import { Supervisor, type StartInput } from '../../server/src/supervisor.ts';
import { Bus } from '../../server/src/bus.ts';
import { realQuery } from '../../server/src/sdk.ts';
import { ensureChatAgent, CHAT_AGENT_ID } from '../../server/src/chat-agent.ts';
import { chatHistory } from '../../server/src/chat-history.ts';
import {
  listEarlierChats, earlierHistory, lastMessageUuid, readProjectTrusted, realEarlierDeps, type EarlierDeps,
} from '../../server/src/earlier.ts';
import type { QueryFn } from '../../server/src/sdk.ts';

const ALLOWED_MODES = ['default', 'plan'];

export class Backend {
  readonly db: Database;
  readonly bus: Bus;
  readonly supervisor: Supervisor;
  readonly #earlier: EarlierDeps;

  /**
   * queryFn and the earlier-session readers are injected, like everywhere else
   * that touches the Agent SDK, so these behaviours can be tested without
   * spawning a real agent or reading ~/.claude.
   */
  constructor(
    dbPath: string,
    queryFn: QueryFn = realQuery,
    earlier: EarlierDeps = realEarlierDeps,
    projectTrusted: (cwd: string) => boolean = readProjectTrusted,
  ) {
    this.#earlier = earlier;
    this.db = openDb(dbPath);
    ensureChatAgent(this.db);
    this.bus = new Bus();
    this.supervisor = new Supervisor(this.db, this.bus, queryFn, projectTrusted);
  }

  /** Sessions left live by a previous run belong to a process that is gone. */
  recover(): number {
    return this.supervisor.recoverStaleSessions();
  }

  // ---- agents -------------------------------------------------------------

  listAgents(): Agent[] { return listAgents(this.db); }

  createAgent(input: NewAgent): Agent {
    this.#validateAgent(input);
    return createAgent(this.db, input);
  }

  updateAgent(id: string, input: NewAgent): Agent {
    if (!getAgent(this.db, id)) throw new Error('not found');
    this.#validateAgent(input);
    return updateAgent(this.db, id, input);
  }

  deleteAgent(id: string): void {
    try {
      deleteAgent(this.db, id);
    } catch (err) {
      if (String(err).includes('FOREIGN KEY')) {
        throw new Error('That agent has sessions, so it cannot be deleted.');
      }
      throw err;
    }
  }

  // ---- sessions -----------------------------------------------------------

  listSessions(): SessionSummary[] {
    return summariesWithPending(this.db, this.supervisor);
  }

  getSession(id: string): { session: Session; events: GridAgentEvent[] } {
    const session = getSession(this.db, id);
    if (!session) throw new Error('not found');
    return { session, events: listEvents(this.db, id, 0) };
  }

  startSession(input: StartInput): Session {
    if (!input?.agentId) throw new Error('agentId is required');
    if (!input?.prompt) throw new Error('prompt is required');
    return this.supervisor.start(input);
  }

  /**
   * A chat-view message that needs a new session: the chat's first, or one
   * continuing a chat whose session has ended (parentSessionId), or one
   * continuing an earlier Claude Code session (resumeSdkSessionId). The cwd
   * comes from main's project lookup, never from the renderer.
   */
  async startChatSession(input: {
    cwd: string; prompt: string; parentSessionId?: string; resumeSdkSessionId?: string;
  }): Promise<Session> {
    if (!input?.cwd) throw new Error('cwd is required');
    if (!input.prompt?.trim()) throw new Error('prompt is required');
    if (input.parentSessionId) {
      // Only a chat-view chat of this same project can be continued here: a
      // saved agent's session would lose its own settings and gain the
      // project's, and another folder's would run somewhere unexpected.
      const parent = getSession(this.db, input.parentSessionId);
      if (!parent || parent.agentId !== CHAT_AGENT_ID || parent.cwd !== input.cwd) {
        throw new Error('that session is not a chat of this project');
      }
    }
    // Resuming keeps the same Claude Code session, so note where it stood:
    // history is drawn up to there and the rest comes from this chat's events.
    const upTo = input.resumeSdkSessionId
      ? await lastMessageUuid(this.#earlier, input.resumeSdkSessionId, input.cwd).catch(() => null)
      : null;
    return this.supervisor.start({
      agentId: CHAT_AGENT_ID,
      prompt: input.prompt,
      cwd: input.cwd,
      resumeOf: input.parentSessionId,
      resumeSdkSessionId: input.resumeSdkSessionId,
      resumeSdkUpTo: upTo ?? undefined,
    });
  }

  chatHistory(sessionId: string): ChatSegment[] {
    if (!getSession(this.db, sessionId)) throw new Error('not found');
    return chatHistory(this.db, sessionId);
  }

  listEarlierChats(cwd: string): Promise<EarlierChat[]> {
    return listEarlierChats(this.db, this.#earlier, cwd);
  }

  earlierHistory(sdkSessionId: string, cwd: string, upToUuid?: string | null): Promise<GridAgentEvent[]> {
    if (!sdkSessionId) throw new Error('sdkSessionId is required');
    return earlierHistory(this.#earlier, sdkSessionId, cwd, upToUuid);
  }

  // ---- controls -----------------------------------------------------------

  say(sessionId: string, text: string): void {
    const live = this.#live(sessionId);
    if (!text) throw new Error('text is required');
    if (!live.say(text)) throw new Error('session has already ended');
  }

  async stop(sessionId: string): Promise<void> {
    await this.#live(sessionId).stop();
  }

  /** Stops the current turn; the session stays open for the next message. */
  async interrupt(sessionId: string): Promise<void> {
    if (!(await this.#live(sessionId).interrupt())) throw new Error('session has already ended');
  }

  decidePermission(
    sessionId: string, requestId: string, decision: 'allow' | 'deny', message?: string,
    always?: boolean,
  ): void {
    if (!requestId) throw new Error('requestId is required');
    if (decision !== 'allow' && decision !== 'deny') {
      throw new Error('decision must be allow or deny');
    }
    if (!this.#live(sessionId).resolvePermission(requestId, decision, message, always === true)) {
      throw new Error(`no permission request ${requestId} is parked on this session`);
    }
  }

  answerQuestion(sessionId: string, requestId: string, answers: Record<string, string>): void {
    if (!requestId) throw new Error('requestId is required');
    if (!answers) throw new Error('answers is required');
    if (!this.#live(sessionId).resolveQuestion(requestId, answers)) {
      throw new Error(`no question ${requestId} is parked on this session`);
    }
  }

  // ---- streams ------------------------------------------------------------

  onSummary(cb: (s: SessionSummary) => void): () => void {
    return this.bus.onSummary(cb);
  }

  onSessionEvent(sessionId: string, cb: (e: GridAgentEvent) => void): () => void {
    return this.bus.onEvent(sessionId, cb);
  }

  /** Replay for a client attaching mid-session, matching the SSE `after` cursor. */
  eventsAfter(sessionId: string, afterSeq: number): GridAgentEvent[] {
    return listEvents(this.db, sessionId, afterSeq);
  }

  async dispose(): Promise<void> {
    await this.supervisor.stopAll();
    this.db.close();
  }

  #live(sessionId: string) {
    const live = this.supervisor.get(sessionId);
    if (!live || live.ended) {
      throw new Error(
        getSession(this.db, sessionId) ? 'session has already ended' : 'not found',
      );
    }
    return live;
  }

  /**
   * acceptEdits and bypassPermissions auto-approve tool calls before canUseTool
   * is consulted, which silently removes every permission prompt. The HTTP layer
   * rejects them too; this is not a duplicate check to delete, it is the same
   * guard on a second entry point.
   */
  #validateAgent(input: NewAgent): void {
    if (!input?.name) throw new Error('name is required');
    if (!input?.cwd) throw new Error('cwd is required');
    if (!input?.model) throw new Error('model is required');
    if (!ALLOWED_MODES.includes(input.permissionMode)) {
      throw new Error(
        `permissionMode must be one of ${ALLOWED_MODES.join(', ')}: ` +
        'acceptEdits and bypassPermissions auto-approve tool calls and suppress permission cards',
      );
    }
    if (!Array.isArray(input.disallowedTools)) throw new Error('disallowedTools must be an array');
  }
}
