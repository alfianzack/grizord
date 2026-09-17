import type { Database } from 'better-sqlite3';
import type { Agent, RowanEvent, RowanEventType, SessionState, SessionSummary } from '@rowan/shared';
import { PushQueue } from './push-queue.ts';
import { normalize } from './normalize.ts';
import { appendEvent } from './db/events.ts';
import { patchSession, getSession } from './db/sessions.ts';
import type { Bus } from './bus.ts';
import type { QueryFn, QueryHandle } from './sdk.ts';

export interface LiveSessionDeps {
  db: Database;
  bus: Bus;
  queryFn: QueryFn;
  sessionId: string;
  agent: Agent;
  prompt: string;
  cwd: string;
  resume?: string;
  fork?: boolean;
}

function userMessage(text: string): Record<string, unknown> {
  return { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
}

export class LiveSession {
  readonly sessionId: string;
  #deps: LiveSessionDeps;
  #input = new PushQueue<unknown>();
  #handle: QueryHandle | null = null;
  #state: SessionState = 'starting';

  constructor(deps: LiveSessionDeps) {
    this.#deps = deps;
    this.sessionId = deps.sessionId;
  }

  get state(): SessionState {
    return this.#state;
  }

  start(): void {
    const { agent, cwd, prompt, resume, fork, queryFn } = this.#deps;

    // NOTE: allowedTools is deliberately absent. A bare allow entry auto-approves
    // the tool and canUseTool is never consulted, which would silently disable
    // the approve/deny feature. See the spec's Tool configuration rules.
    const options: Record<string, unknown> = {
      cwd,
      model: agent.model,
      permissionMode: agent.permissionMode,
      disallowedTools: agent.disallowedTools,
      includePartialMessages: true,
    };
    if (agent.systemPrompt) options.systemPrompt = agent.systemPrompt;
    if (agent.maxTurns !== null) options.maxTurns = agent.maxTurns;
    if (resume) options.resume = resume;
    if (fork) options.forkSession = true;

    this.#input.push(userMessage(prompt));
    this.#handle = queryFn({ prompt: this.#input, options });
    void this.#consume();
  }

  say(text: string): void {
    this.#input.push(userMessage(text));
    if (this.#state === 'awaiting_input') this.#setState('running');
  }

  async stop(): Promise<void> {
    this.#setState('stopping');
    try {
      await this.#handle?.interrupt();
    } catch { /* interrupting an already-finished query is not an error */ }
    this.#input.close();
    this.#finish('done', null);
  }

  /** Placeholder until Task 9 wires the permission park. */
  resolvePermission(_decision: 'allow' | 'deny', _message?: string): boolean {
    return false;
  }

  async #consume(): Promise<void> {
    try {
      for await (const msg of this.#handle!) {
        for (const ev of normalize(msg)) {
          if (ev.patch) patchSession(this.#deps.db, this.sessionId, ev.patch);
          if (ev.activity !== undefined) {
            patchSession(this.#deps.db, this.sessionId, { currentActivity: ev.activity });
          }
          this.#record(ev.type, ev.payload);
          if (ev.type === 'turn_result') this.#setState('awaiting_input');
          else if (this.#state === 'starting') this.#setState('running');
        }
      }
      if (this.#state !== 'done') this.#finish('done', null);
    } catch (err) {
      this.#finish('error', err instanceof Error ? err.message : String(err));
    }
  }

  #record(type: RowanEventType, payload: Record<string, unknown>): void {
    const event: RowanEvent = appendEvent(this.#deps.db, this.sessionId, type, payload);
    this.#deps.bus.publishEvent(this.sessionId, event);
    this.#publishSummary();
  }

  #setState(state: SessionState): void {
    if (this.#state === state) return;
    this.#state = state;
    patchSession(this.#deps.db, this.sessionId, { state });
    this.#publishSummary();
  }

  #finish(state: 'done' | 'error', errorText: string | null): void {
    this.#state = state;
    patchSession(this.#deps.db, this.sessionId, {
      state, endedAt: Date.now(), errorText, currentActivity: null,
    });
    this.#record('state', { state, errorText });
  }

  #publishSummary(): void {
    const row = getSession(this.#deps.db, this.sessionId);
    if (!row) return;
    const summary: SessionSummary = {
      id: row.id,
      agentId: row.agentId,
      agentName: this.#deps.agent.name,
      state: row.state,
      currentActivity: row.currentActivity,
      turns: row.turns,
      costUsd: row.costUsd,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      origin: row.origin,
      parentSessionId: row.parentSessionId,
    };
    this.#deps.bus.publishSummary(summary);
  }
}
