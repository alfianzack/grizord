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

type PermissionResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

interface Park {
  kind: 'permission' | 'question';
  toolName: string;
  input: Record<string, unknown>;
  settle: (result: PermissionResult) => void;
}

export class LiveSession {
  readonly sessionId: string;
  #deps: LiveSessionDeps;
  #input = new PushQueue<unknown>();
  #handle: QueryHandle | null = null;
  #state: SessionState = 'starting';
  #park: Park | null = null;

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
      canUseTool: (
        toolName: string,
        input: Record<string, unknown>,
        opts: { signal: AbortSignal },
      ) => this.#parkPermission(toolName, input, opts.signal),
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
    // A parked permission MUST be settled before interrupting. Interrupting
    // while the SDK awaits an unsettled promise wedges the session forever.
    const park = this.#park;
    if (park) {
      this.#park = null;
      park.settle({ behavior: 'deny', message: 'Session stopped by operator' });
    }
    this.#setState('stopping');
    try {
      await this.#handle?.interrupt();
    } catch { /* interrupting an already-finished query is not an error */ }
    this.#input.close();
    this.#finish('done', null);
  }

  resolvePermission(decision: 'allow' | 'deny', message = 'Denied by operator'): boolean {
    const park = this.#park;
    if (!park || park.kind !== 'permission') return false;
    this.#park = null;
    this.#record('permission_resolved', { toolName: park.toolName, decision, message });
    park.settle(
      decision === 'allow'
        ? { behavior: 'allow', updatedInput: park.input }
        : { behavior: 'deny', message },
    );
    this.#setState('running');
    return true;
  }

  resolveQuestion(answers: Record<string, string>): boolean {
    const park = this.#park;
    if (!park || park.kind !== 'question') return false;
    this.#park = null;
    this.#record('question_resolved', { answers });
    park.settle({
      behavior: 'allow',
      updatedInput: { questions: park.input.questions, answers },
    });
    this.#setState('running');
    return true;
  }

  #parkPermission(
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<PermissionResult> {
    const kind = toolName === 'AskUserQuestion' ? 'question' : 'permission';
    return new Promise<PermissionResult>((resolve) => {
      let settled = false;
      const settle = (result: PermissionResult) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      // Unpark path 2 of 3: the SDK gave up waiting.
      function onAbort() {
        settle({ behavior: 'deny', message: 'Aborted before the operator responded' });
      }
      signal.addEventListener('abort', onAbort, { once: true });

      this.#park = { kind, toolName, input, settle };
      if (kind === 'question') {
        this.#record('question_request', { questions: input.questions ?? [] });
        this.#setState('awaiting_input');
      } else {
        this.#record('permission_request', { toolName, input });
        this.#setState('awaiting_permission');
      }
    });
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
