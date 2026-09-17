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
  /** Returns true if this call actually settled the park, false if it was already settled. */
  settle: (result: PermissionResult) => boolean;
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
      // Isolation mode. Omitting settingSources makes the SDK load ~/.claude/settings.json,
      // <cwd>/.claude/settings.json and .claude/settings.local.json, whose permissions.allow
      // entries feed the SAME allow-rule tier as allowedTools: a bare entry there resolves the
      // call before canUseTool is ever consulted, silently auto-approving that tool in every
      // Rowan session. That voids the product's core value (see the spec's constraint 3), so
      // filesystem settings are switched off entirely.
      // Documented tradeoff: [] also stops CLAUDE.md files from loading ("Must include
      // 'project' to load CLAUDE.md files"). Correct default here, because the spec ranks
      // approve/deny above project context. A per-agent opt-in is deliberately not offered yet.
      settingSources: [],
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
    // settle() itself clears #park (guarded by identity), so we don't null
    // it here.
    this.#park?.settle({ behavior: 'deny', message: 'Session stopped by operator' });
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
      const park: Park = {
        kind,
        toolName,
        input,
        settle: (result: PermissionResult): boolean => {
          if (settled) return false;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          // Every settle path clears #park — but only if #park still refers
          // to *this* park. That guard matters because by the time an
          // abort/finish settle runs, the operator may already have
          // resolved this same park (in which case #park is already null
          // or points at a newer one) or a new tool call may have parked
          // in the meantime.
          if (this.#park === park) this.#park = null;
          resolve(result);
          return true;
        },
      };
      // Unpark path 2 of 3: the SDK gave up waiting. This must also clear
      // #park and leave the session in a state that isn't a stale
      // "awaiting decision" badge for a request that's already been denied.
      const onAbort = () => {
        const didSettle = park.settle({
          behavior: 'deny',
          message: 'Aborted before the operator responded',
        });
        if (didSettle) this.#setState('running');
      };
      signal.addEventListener('abort', onAbort, { once: true });

      this.#park = park;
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
    // Unpark path 3 covers stop(); this covers the other way a session can
    // end while a permission/question is still outstanding (e.g. the SDK
    // stream throwing). Settle it as a deny — settle() clears #park itself
    // — rather than abandoning the promise forever.
    this.#park?.settle({
      behavior: 'deny',
      message: 'Session ended before the operator responded',
    });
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
