import type { Database } from 'better-sqlite3';
import { ulid } from 'ulid';
import type {
  Agent, PendingRequest, Question, GridAgentEvent, GridAgentEventType, SessionState, SessionSummary,
} from '@grid-agent/shared';
import { PushQueue } from './push-queue.ts';
import { normalize } from './normalize.ts';
import { appendEvent } from './db/events.ts';
import { patchSession, getSession } from './db/sessions.ts';
import type { Bus } from './bus.ts';
import type { QueryFn, QueryHandle } from './sdk.ts';
import { isChatAgent } from './chat-agent.ts';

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
  /**
   * Whether Claude Code's own workspace-trust question was accepted for this
   * folder. Only then does the chat agent load the folder's committed
   * .claude/settings.json; the terminal asks before honouring it, and an SDK
   * session shows no such question. Absent means not trusted.
   */
  projectTrusted?: (cwd: string) => boolean;
  /**
   * Called once when the session reaches a terminal state, so the Supervisor
   * can drop its reference. Injected rather than imported to keep the
   * dependency pointing one way.
   */
  onFinish?: (sessionId: string) => void;
}

function userMessage(text: string): Record<string, unknown> {
  return { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
}

type PermissionResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown>; updatedPermissions?: unknown[] }
  | { behavior: 'deny'; message: string };

interface Park {
  /** Identifies this request in events and in the operator's decision call. */
  id: string;
  kind: 'permission' | 'question';
  toolName: string;
  input: Record<string, unknown>;
  /** When this park was created, so the operator sees the oldest request first. */
  since: number;
  /** The SDK's PermissionUpdate suggestions; returned as updatedPermissions on "Allow always". */
  suggestions: unknown[];
  /** Returns true if this call actually settled the park, false if it was already settled. */
  settle: (result: PermissionResult) => boolean;
}

export class LiveSession {
  readonly sessionId: string;
  #deps: LiveSessionDeps;
  #input = new PushQueue<unknown>();
  #handle: QueryHandle | null = null;
  #state: SessionState = 'starting';
  #finished = false;
  /**
   * Every outstanding canUseTool call, keyed by request id. Claude routinely
   * emits several tool_use blocks in one assistant message, so two or more
   * permission requests can be parked at the same time. A single field would
   * strand all but the newest (the SDK would await a promise nobody can reach)
   * and would let a decision aimed at one card settle a different call.
   */
  #parks = new Map<string, Park>();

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
      // Saved agents run in isolation mode. Omitting settingSources makes the SDK load
      // ~/.claude/settings.json, <cwd>/.claude/settings.json and .claude/settings.local.json,
      // whose permissions.allow entries feed the SAME allow-rule tier as allowedTools: a bare
      // entry there resolves the call before canUseTool is ever consulted, silently
      // auto-approving that tool. For a saved agent that voids the product's core value (see the
      // 2026-09-17 spec's constraint 3), so filesystem settings are switched off entirely, which
      // also stops CLAUDE.md from loading.
      //
      // The built-in chat agent is the one deliberate exception: chat view must behave like the
      // terminal CLI, so it loads the user's and project's settings — CLAUDE.md, and the allow
      // rules the operator already wrote (2026-12-01 spec, option c). Anything those rules do not
      // cover still reaches canUseTool. Do not widen this to saved agents.
      // A cloned repo's committed settings are only honoured once the folder has been
      // trusted in Claude Code, as the terminal would.
      settingSources: !isChatAgent(agent)
        ? []
        : this.#deps.projectTrusted?.(cwd) ? ['user', 'project', 'local'] : ['user', 'local'],
      permissionMode: agent.permissionMode,
      disallowedTools: agent.disallowedTools,
      includePartialMessages: true,
      canUseTool: (
        toolName: string,
        input: Record<string, unknown>,
        opts: { signal: AbortSignal; suggestions?: unknown[] },
      ) => this.#parkPermission(toolName, input, opts.signal, opts.suggestions ?? []),
    };
    // Empty means the SDK's default model (the built-in chat agent).
    if (agent.model) options.model = agent.model;
    if (agent.systemPrompt) options.systemPrompt = agent.systemPrompt;
    if (agent.maxTurns !== null) options.maxTurns = agent.maxTurns;
    if (resume) options.resume = resume;
    if (fork) options.forkSession = true;

    this.#input.push(userMessage(prompt));
    this.#record('user_message', { text: prompt });
    this.#handle = queryFn({ prompt: this.#input, options });
    void this.#consume();
  }

  /** True once the session has reached a terminal state. */
  get ended(): boolean {
    return this.#finished;
  }

  /**
   * The park the operator should act on next. Permission-dominant and oldest-first,
   * mirroring #syncParkState so the dashboard card always matches session state.
   */
  get pendingRequest(): PendingRequest | null {
    const parks = [...this.#parks.values()];
    const next =
      parks.find((p) => p.kind === 'permission') ?? parks[0] ?? null;
    if (!next) return null;
    return {
      requestId: next.id,
      kind: next.kind,
      toolName: next.toolName,
      input: next.input,
      questions: next.kind === 'question'
        ? ((next.input.questions as Question[] | undefined) ?? [])
        : null,
      since: next.since,
      canAlwaysAllow: this.#alwaysOf(next).updates.length > 0,
      alwaysLabel: this.#alwaysOf(next).label,
    };
  }

  /**
   * False when the session has already ended: PushQueue.push is a no-op on a
   * closed queue, so accepting the message would silently discard it.
   */
  say(text: string): boolean {
    if (this.#finished) return false;
    this.#input.push(userMessage(text));
    this.#record('user_message', { text });
    if (this.#state === 'awaiting_input') this.#setState('running');
    return true;
  }

  async stop(): Promise<void> {
    // A second stop must not re-enter: #setState('stopping') would drag a
    // finished session back to a live state and #finish would append another
    // terminal event.
    if (this.#finished) return;
    // EVERY parked permission MUST be settled before interrupting. Interrupting
    // while the SDK awaits an unsettled promise wedges the session forever, and
    // there may be several outstanding at once.
    this.#settleAll('Session stopped by operator');
    this.#setState('stopping');
    try {
      await this.#handle?.interrupt();
    } catch { /* interrupting an already-finished query is not an error */ }
    this.#input.close();
    this.#finish('done', null);
  }

  /**
   * Stops the current turn only, like Esc in the CLI: the session stays open and
   * the next say() starts a new turn. False when the session has already ended.
   */
  async interrupt(): Promise<boolean> {
    if (this.#finished) return false;
    // Same rule as stop(): every park settled before interrupting, or the SDK
    // waits forever on a promise nobody can reach.
    this.#settleAll('Interrupted by operator');
    try {
      await this.#handle?.interrupt();
    } catch { /* nothing running is not an error */ }
    if (!this.#finished) this.#setState('awaiting_input');
    return true;
  }

  /**
   * What "Allow always" would hand back to the SDK. Saved agents never get it:
   * a rule saved there would loosen a strictly gated agent and leak into the
   * project's settings. With a rule on offer, the session-wide "accept every
   * edit" mode the SDK also suggests is left out — the button saves the rule,
   * nothing more. Offered alone, that mode is what the button does, and it says so.
   */
  #alwaysOf(park: Park): { updates: unknown[]; label: PendingRequest['alwaysLabel'] } {
    if (!isChatAgent(this.#deps.agent)) return { updates: [], label: null };
    const isMode = (u: unknown) => (u as { type?: unknown })?.type === 'setMode';
    const rules = park.suggestions.filter((u) => !isMode(u));
    if (rules.length > 0) return { updates: rules, label: 'Allow always' };
    const edits = park.suggestions.filter((u) => (u as { mode?: unknown }).mode === 'acceptEdits');
    return edits.length > 0
      ? { updates: edits, label: 'Allow all edits this session' }
      : { updates: [], label: null };
  }

  /** False when no permission is parked under that id (unknown or already settled). */
  resolvePermission(
    requestId: string,
    decision: 'allow' | 'deny',
    message = 'Denied by operator',
    always = false,
  ): boolean {
    const park = this.#parks.get(requestId);
    if (!park || park.kind !== 'permission') return false;
    // Settle FIRST. #record publishes a summary, and the summary's
    // pendingRequest is read off #parks: recording while this park is still in
    // the map republishes the request the operator just decided, and the
    // sibling that is actually blocking the agent is never pushed. #setState
    // cannot rescue it either — with a second permission parked the state does
    // not change, so #syncParkState early-returns and publishes nothing.
    // settle() is synchronous and resolve() only schedules a microtask, so the
    // durable event order is unaffected.
    const offer = this.#alwaysOf(park);
    const keep = always && decision === 'allow' && offer.updates.length > 0;
    park.settle(
      decision === 'allow'
        ? {
          behavior: 'allow',
          updatedInput: park.input,
          // The SDK writes these rules where it suggested (normally the project's
          // .claude/settings.local.json), exactly as the CLI's "don't ask again" does.
          ...(keep ? { updatedPermissions: offer.updates } : {}),
        }
        : { behavior: 'deny', message },
    );
    this.#record('permission_resolved', {
      requestId, toolName: park.toolName, decision, message, always: keep,
    });
    this.#syncParkState();
    return true;
  }

  /** False when no question is parked under that id (unknown or already settled). */
  resolveQuestion(requestId: string, answers: Record<string, string>): boolean {
    const park = this.#parks.get(requestId);
    if (!park || park.kind !== 'question') return false;
    // Settle before recording, for the same reason as resolvePermission.
    park.settle({
      behavior: 'allow',
      updatedInput: { questions: park.input.questions, answers },
    });
    this.#record('question_resolved', { requestId, answers });
    this.#syncParkState();
    return true;
  }

  #parkPermission(
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    suggestions: unknown[] = [],
  ): Promise<PermissionResult> {
    const kind = toolName === 'AskUserQuestion' ? 'question' : 'permission';
    const id = ulid();
    return new Promise<PermissionResult>((resolve) => {
      let settled = false;
      const park: Park = {
        id,
        kind,
        toolName,
        input,
        since: Date.now(),
        suggestions,
        settle: (result: PermissionResult): boolean => {
          if (settled) return false;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          // Keyed by request id, so dropping this park never disturbs a sibling
          // parked by a parallel tool_use block in the same assistant message.
          this.#parks.delete(id);
          resolve(result);
          return true;
        },
      };
      // Unpark path 2 of 3: the SDK gave up waiting. This must also drop the
      // park and leave the session in a state that isn't a stale "awaiting
      // decision" badge for a request that's already been denied.
      const onAbort = () => {
        const reason = 'Aborted before the operator responded';
        if (park.settle({ behavior: 'deny', message: reason })) {
          this.#recordUnpark(park, reason);
          this.#syncParkState();
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });

      this.#parks.set(id, park);
      if (kind === 'question') {
        this.#record('question_request', { requestId: id, questions: input.questions ?? [] });
      } else {
        this.#record('permission_request', { requestId: id, toolName, input });
      }
      this.#syncParkState();
    });
  }

  /** Settles every outstanding park as a deny and records each resolution. */
  #settleAll(reason: string): void {
    const parks = [...this.#parks.values()];
    this.#parks.clear();
    for (const park of parks) {
      if (park.settle({ behavior: 'deny', message: reason })) this.#recordUnpark(park, reason);
    }
  }

  /**
   * Closes the loop a *_request event opened. Without this a replayed
   * transcript shows a permission card that can never be actioned, because
   * #setState writes no event row of its own.
   */
  #recordUnpark(park: Park, reason: string): void {
    if (park.kind === 'question') {
      this.#record('question_resolved', {
        requestId: park.id, decision: 'deny', reason, answers: null,
      });
    } else {
      this.#record('permission_resolved', {
        requestId: park.id, toolName: park.toolName, decision: 'deny', message: reason, reason,
      });
    }
  }

  /**
   * The session's visible state is a function of what is still parked. With
   * parallel tool calls one decision must not clear the badge while siblings
   * still need one: the session stays awaiting_permission until no permission
   * park remains.
   */
  #syncParkState(): void {
    if (this.#state === 'stopping' || this.#state === 'done' || this.#state === 'error') return;
    const parks = [...this.#parks.values()];
    if (parks.some((p) => p.kind === 'permission')) this.#setState('awaiting_permission');
    else if (parks.length) this.#setState('awaiting_input');
    else this.#setState('running');
  }

  async #consume(): Promise<void> {
    try {
      for await (const msg of this.#handle!) {
        for (const ev of normalize(msg)) {
          if (ev.ephemeral) {
            this.#publishEphemeral(ev.type, ev.payload);
            continue;
          }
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

  /**
   * Live-stream only: no event row, no seq, no summary churn. seq 0 marks it as
   * outside the durable sequence so the SSE layer never emits it as an id and a
   * reconnecting client's cursor stays correct.
   */
  #publishEphemeral(type: GridAgentEventType, payload: Record<string, unknown>): void {
    this.#deps.bus.publishEvent(this.sessionId, { seq: 0, ts: Date.now(), type, payload });
  }

  #record(type: GridAgentEventType, payload: Record<string, unknown>): void {
    const event: GridAgentEvent = appendEvent(this.#deps.db, this.sessionId, type, payload);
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
    // Exactly one terminal event and one ended_at per session.
    if (this.#finished) return;
    this.#finished = true;
    // Unpark path 3 covers stop(); this covers the other way a session can
    // end while permissions/questions are still outstanding (e.g. the SDK
    // stream throwing). Settle every one of them as a deny rather than
    // abandoning the promises forever.
    this.#settleAll('Session ended before the operator responded');
    this.#state = state;
    patchSession(this.#deps.db, this.sessionId, {
      state, endedAt: Date.now(), errorText, currentActivity: null,
    });
    this.#record('state', { state, errorText });
    // The Supervisor holds this object in a Map; tell it to let go.
    this.#deps.onFinish?.(this.sessionId);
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
      pendingRequest: this.pendingRequest,
    };
    this.#deps.bus.publishSummary(summary);
  }
}
