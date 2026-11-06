# Grid Agent — Live Agent Session Monitor

**Date:** 2026-09-17
**Status:** Approved design, ready for implementation planning

## Purpose

Grid Agent is a local, single-user control room for Claude Agent SDK sessions. It
answers one question first — *what are my agents doing right now?* — and gives
the operator the controls needed to act on the answer: stop a session, steer it
with a follow-up message, approve or deny a tool call, and resume or fork a past
session.

It is not a log analyzer and not a cost dashboard. Retrospective analysis is out
of scope for v1.

## Scope

**In scope**

- Create agent configurations and spawn sessions from them.
- Watch many sessions at once on a dashboard that updates live.
- Stop, message, approve/deny, resume and fork sessions.
- Persist session history so a session can be reopened and replayed.

**Out of scope for v1**

- Authentication, users, multi-tenancy. The app binds to localhost and serves one
  operator.
- Cost budgeting, alerting, quality evaluation, regression datasets.
- Remote or distributed session execution. Sessions run as part of the local
  backend process.

## Constraints

The design is shaped by two facts about the Claude Agent SDK, both verified
against the official documentation rather than recalled:

1. **The V2 session API was removed in TypeScript Agent SDK 0.3.142.**
   `createSession()` with its `send`/`stream` pattern no longer exists. A
   long-lived, interruptible session must be built on `query()` in *streaming
   input mode* — that is, `prompt` is an `AsyncIterable<SDKUserMessage>` that the
   application keeps open.
2. **Sessions persist to disk as the SDK's own transcripts** under
   `~/.claude/projects/<encoded-cwd>/*.jsonl`, and are resumable by ID on the
   same machine. Grid Agent's database is therefore *derived* state, not the system of
   record for conversation content.

Every required control maps to a documented SDK mechanism:

| Requirement | SDK mechanism |
|---|---|
| Stop a session | `Query.interrupt()` |
| Send a follow-up message | push an `SDKUserMessage` into the `prompt` iterable |
| Approve / deny a tool call | the `canUseTool` callback |
| Resume a past session | `options.resume: <sessionId>` |
| Fork a past session | `options.resume` + `options.forkSession: true` |
| Live activity | the `SDKMessage` stream, with `includePartialMessages: true` |

3. **Auto-approved tool calls never reach `canUseTool`.** Listing a tool bare in
   `allowedTools` approves it at an earlier step of the permission evaluation
   flow, and the callback is skipped entirely. The SDK emits a one-time process
   warning with code `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` when it detects this.

Constraint 3 is load-bearing for Grid Agent and dictates the tool configuration below.
Approving and denying tool calls from the dashboard is the product's core value;
a configuration that silently auto-approves them produces an application that
appears to work and never shows a permission card.

### Tool configuration rules

- Sessions run with `permissionMode: "default"`. Never `bypassPermissions` or
  `acceptEdits`, both of which resolve calls before the callback.
- **`allowedTools` is left unset.** Grid Agent does not pre-approve tools; that is the
  operator's job, live.
- **`settingSources: []` is set explicitly.** This one is easy to miss and cost a
  Critical finding in review. When `settingSources` is *omitted*, the SDK loads
  every filesystem settings source — `~/.claude/settings.json`,
  `<cwd>/.claude/settings.json` and `.claude/settings.local.json`. Those files'
  `permissions.allow` entries feed the **same allow-rule tier as `allowedTools`**,
  so a bare tool name sitting in a settings file auto-approves that tool and
  `canUseTool` is never consulted. Guarding the `allowedTools` option alone leaves
  this door wide open, and the `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` warning does not
  fire for it — that warning only inspects the options Grid Agent passes.
  Tradeoff, accepted deliberately: `[]` also stops CLAUDE.md files from loading
  (loading them requires `'project'` in the list). Approve/deny is the product's
  core value, so isolation wins; a per-agent opt-in can come later if CLAUDE.md
  proves to matter.
- An agent's tool restrictions are expressed through `disallowedTools`, which
  removes a tool from Claude's reach entirely, rather than through an allow list.
- Per-agent auto-approve rules, if added later, must use *scoped* entries such as
  `Bash(npm test *)`, never bare tool names. Scoped rules let unmatched calls fall
  through to the callback; bare names do not.

The verified `canUseTool` contract:

```ts
canUseTool: async (
  toolName: string,
  input: Record<string, unknown>,
  { signal, suggestions }: { signal: AbortSignal; suggestions?: PermissionUpdate[] },
) => Promise<
  | { behavior: "allow"; updatedInput: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] }
  | { behavior: "deny"; message: string }
>
```

`updatedInput` is **required** on an allow result; Claude Code versions before
v2.1.207 reject an allow that omits it. Returning the unmodified `input` is the
normal case.

Remaining shapes (`SDKMessage` variants, `Options`) are still pinned against the
installed package's type definitions at implementation time rather than written
from memory.

## Architecture

A long-lived Node backend owns all session state; Next.js is a pure client of its
HTTP API.

```
web/  Next.js 15 App Router ──HTTP POST──▶ server/  Hono
                            ◀────SSE─────  ├─ SessionSupervisor  Map<id, LiveSession>
                                           ├─ EventBus           in-process
                                           └─ SQLite             grid-agent.db
                                                  │
                                           @anthropic-ai/claude-agent-sdk
```

Sessions are **not** held in Next.js route handlers. Long-lived async generators
in module scope do not survive dev-server HMR or any serverless-style deployment,
which makes that the one design that cannot work.

A child process per session was considered and deferred. It buys crash isolation
at the cost of a hand-rolled IPC protocol; for a local single-user tool the
per-session error containment described under *Failure handling* is sufficient.
Revisit if a wedged session is observed taking down the dashboard.

### Repository layout

```
server/   Hono API, SessionSupervisor, SQLite
web/      Next.js 15 App Router, Tailwind, TanStack Query, Zustand
shared/   types imported by both via tsconfig path mapping
docs/     this spec and successors
```

## Data model

SQLite (`better-sqlite3`), one file `grid-agent.db`.

### Agent

A reusable, saved configuration. Sessions are spawned from an agent, which is
what makes Grid Agent more than a launcher for one-off prompts.

```
id               TEXT PK
name             TEXT NOT NULL
description      TEXT
cwd              TEXT NOT NULL      -- working directory the agent operates in
system_prompt    TEXT               -- maps to the SDK systemPrompt option
model            TEXT NOT NULL      -- default 'claude-opus-5'
disallowed_tools TEXT NOT NULL      -- JSON array, e.g. ["WebFetch"]; removes tools
                                    --   from Claude's reach. NOT an allow list —
                                    --   see Tool configuration rules.
permission_mode  TEXT NOT NULL      -- 'default' | 'plan'. acceptEdits and
                                    --   bypassPermissions are rejected: they
                                    --   suppress the permission cards.
max_turns        INTEGER
created_at       INTEGER NOT NULL
updated_at       INTEGER NOT NULL
```

### Session

One run of an agent. The row is the dashboard's source of truth: it is updated as
events arrive so rendering the grid never requires replaying the event log.

```
id                 TEXT PK           -- ULID, assigned by Grid Agent before the SDK's id exists
sdk_session_id     TEXT              -- captured from the init SystemMessage
agent_id           TEXT NOT NULL REFERENCES agent(id)
prompt             TEXT NOT NULL
cwd                TEXT NOT NULL     -- agent default, optionally overridden at launch
state              TEXT NOT NULL     -- see state machine below
current_activity   TEXT              -- denormalized, e.g. 'Bash: npm test'
turns              INTEGER NOT NULL DEFAULT 0
input_tokens       INTEGER NOT NULL DEFAULT 0
output_tokens      INTEGER NOT NULL DEFAULT 0
cost_usd           REAL    NOT NULL DEFAULT 0
started_at         INTEGER NOT NULL
ended_at           INTEGER
error_text         TEXT
parent_session_id  TEXT REFERENCES session(id)
origin             TEXT NOT NULL     -- new | resumed | forked
```

`parent_session_id` together with `origin` keeps resume and fork legible in the
UI — a forked session displays as "forked from &lt;parent&gt;" rather than as an
orphan.

### Event

Append-only log, one row per normalized event.

```
id          INTEGER PK AUTOINCREMENT
session_id  TEXT NOT NULL REFERENCES session(id)
seq         INTEGER NOT NULL        -- per-session, monotonic from 1
ts          INTEGER NOT NULL
type        TEXT NOT NULL
payload     TEXT NOT NULL           -- JSON
UNIQUE(session_id, seq)
```

The log exists for two reasons: opening a session mid-run replays its transcript,
and `seq` is the cursor SSE clients reconnect with.

**Deliberate omissions.** No `permission_request` table — a pending approval is an
in-memory promise plus one event row, and is meaningless after a restart. No
users or auth tables — the tool is single-user by requirement.

## Session lifecycle

### State machine

```
starting ──▶ running ──▶ awaiting_input ──▶ (running on next message)
                │  ▲
                │  └── awaiting_permission ──┘
                ├──▶ stopping ──▶ done
                └──▶ error
```

A finished turn leaves the session **open and idle** (`awaiting_input`) rather
than closing it. A session is a conversation the operator returns to, not a
one-shot run; `done` is reached only by an explicit stop.

### Starting a session

```ts
const input = new PushQueue<SDKUserMessage>();   // buffer + waiting resolvers
input.push(userMessage(prompt));

const q = query({
  prompt: input,                                 // held open for the session's life
  options: {
    cwd, model, systemPrompt, allowedTools, permissionMode, maxTurns,
    includePartialMessages: true,
    resume: parentSdkSessionId,                  // set only when resuming or forking
    forkSession: true,                           // set only when forking
    canUseTool: (toolName, toolInput, { signal }) => park(sessionId, toolName, toolInput, signal),
  },
});
```

`query()` terminates when its prompt iterable is exhausted, so the queue is never
closed until the session is stopped.

A single consumer loop per session — `for await (const msg of q)` — performs all
bookkeeping: append the event row, update the denormalized `Session` columns,
publish to the event bus. It is the only writer of session state, so there is
exactly one place where "what is this agent doing right now" is decided.

### Controls

| Endpoint | Behavior |
|---|---|
| `POST /sessions/:id/stop` | resolve any parked permission as deny, then `q.interrupt()`, then close the queue. `stopping` → `done`. |
| `POST /sessions/:id/say` | `input.push(...)`. Queues if the agent is mid-turn; wakes it if idle. |
| `POST /sessions/:id/permission` | resolves the parked promise with the SDK's allow or deny result shape. |
| `POST /sessions` (`resumeOf` / `forkOf`) | new Session row with `parent_session_id` set, then a fresh `query()` with `resume` / `forkSession`. |

### The permission park

`canUseTool` returns a promise that Grid Agent holds. The session moves to
`awaiting_permission` and a `permission_request` event is emitted.

**Parks are held in a `Map<requestId, Park>`, never a single field.** Claude
routinely emits several `tool_use` blocks in one assistant message, so two
`canUseTool` calls can be outstanding at once. A single field means the second
overwrites the first, which produces two failures: the first promise becomes
unreachable and can never be settled — the exact permanent wedge this section
exists to prevent — and, worse, a decision endpoint that resolves "whatever is
parked" makes the operator's click on the visible card authorize a *different*
tool call. For a mechanism whose purpose is a human gating destructive commands,
that is a safety defect.

Consequently every `permission_request` and `question_request` event carries a
`requestId`, and the decision endpoints require it: `400` when it is missing,
`409` when it is unknown or already settled. The session stays
`awaiting_permission` while any permission park remains outstanding, and returns
to `running` only when none are.

Each park's promise must be settled on **all three** paths, and every path that
settles a park must also remove it from the map, or the session wedges
permanently:

1. The operator clicks approve or deny.
2. The SDK's `AbortSignal` fires — settle as deny.
3. The session is stopped while parked — settle as deny *before* calling
   `interrupt()`. Interrupting without settling leaves the SDK awaiting a promise
   that nobody will resolve.

The callback may stay pending indefinitely, which is exactly the behavior Grid Agent
wants: a session waits until the operator gets to it.

### Clarifying questions

`canUseTool` also fires with `toolName === "AskUserQuestion"` when Claude wants to
ask the operator something. This is not a permission request and must not render
as approve/deny. The input carries a `questions` array (each with `question`,
`header`, `options[{label, description}]`, `multiSelect`), and the reply is an
allow result whose `updatedInput` echoes the original `questions` alongside an
`answers` object keyed by question text:

```ts
return {
  behavior: "allow",
  updatedInput: { questions: input.questions, answers: { "<question text>": "<label>" } },
};
```

Grid Agent renders this as a question card with selectable options, putting the session
in `awaiting_input` rather than `awaiting_permission`. The same three unpark rules
apply.

### Restart recovery

On boot, every session row still marked `running`, `awaiting_input` or
`awaiting_permission` is stale by definition — the process that owned it is gone.
Boot marks each `error` with `error_text = 'interrupted by backend restart'`
rather than leaving zombies in the grid. The UI offers Resume on each, which is
precisely what `options.resume` exists for.

## Event model and transport

The consumer loop normalizes the wide, version-churning `SDKMessage` union once
into a small `GridAgentEvent` type:

```
assistant_text | tool_use | tool_result | permission_request
| permission_resolved | question_request | question_resolved
| turn_result | state | error | stream_event
```

`stream_event` is the ephemeral one: it is published to the bus and the live SSE
stream but never written to the event log (see below). Every other member is
durable.

The UI never parses raw SDK shapes. When the SDK's message types change, one file
changes.

Two SSE endpoints, fed by an in-process event bus:

- `GET /stream` — the dashboard. Carries **only** session-summary deltas: state,
  `current_activity`, counters. A grid of twenty sessions must not pay for twenty
  transcripts.
- `GET /sessions/:id/stream?after=<seq>` — one session's full event stream.
  Replays from `after`, then goes live. Honors `Last-Event-ID` so a dropped
  connection resumes at the correct cursor without losing or duplicating events.

**Partial messages are streamed but never persisted.** `includePartialMessages`
emits token-level deltas, which are valuable for watching output appear and
ruinous for a SQLite table. They are published to the live per-session stream
only; the durable record is the completed assistant message.

"Streamed but never persisted" means exactly that, and the distinction is easy to
get half-right: an implementation that simply *drops* deltas pays the full
token-delta cost across the SDK boundary and delivers none of the value. Deltas
are normalized as an ephemeral `stream_event`, published to the bus, and emitted
on the per-session SSE stream **without an event row and without an SSE `id:`
line** — so they never enter `listEvents` replay and never perturb a `seq` or a
`Last-Event-ID` cursor.

**Every park resolution is recorded.** When a park is settled by anything other
than an operator decision — an abort, a stop, or a failing stream — Grid Agent still
appends a `permission_resolved` / `question_resolved` event with
`decision: "deny"` and a reason. Without it, a replayed transcript ends on an
unresolved `permission_request` and renders a permission card that can never be
actioned, since the decision endpoint would answer `409`.

## User interface

Next.js 15 App Router with Tailwind. TanStack Query for fetches and mutations,
Zustand for live stream state.

**Dashboard (home).** A grid of session cards, each showing agent name, state
indicator, current activity, elapsed time, turn count and cost. When a session is
`awaiting_permission`, its **approve and deny buttons appear on the card itself**
— unblocking three parked sessions must not require three round trips into detail
views. Sort order: needs-attention, then running, then idle, then done.

**New session.** Pick an agent, write the prompt, optionally override `cwd`,
launch.

**Session detail.** A **structured transcript**, chosen 2026-09-17 over a raw
terminal-style log: tool calls render as collapsible cards with a one-line
summary (tool, target, exit code or diff stat, duration), and assistant output
renders as prose. Collapsing is the point — long `Bash` output must not push the
rest of the conversation off screen while the operator is supervising several
agents at once.

This is not an embedded shell. There is no PTY and the operator cannot type
commands into it; what is rendered is the agent's normalized event stream. The
one terminal-like element is the body of an expanded `Bash` card, which shows the
command with its stdout and stderr in monospace.

Below the transcript sits the follow-up composer, which is the visible form of
`POST /sessions/:id/say` — typed text is pushed into the open prompt iterable and
the agent picks it up on its next turn, allowing mid-run steering. Stop, Resume
and Fork sit in the header. Parked permission requests render inline with the
full tool input visible.

**Agents.** List and form for creating and editing agent configurations.

## Failure handling

- Each session's consumer loop is individually wrapped. A thrown SDK error sets
  `state = error` and emits an error event on that session alone; the supervisor
  and every other session are unaffected.
- SSE clients reconnect automatically and resume from their last `seq`.
- A session whose backing process is gone is recoverable through Resume, never
  silently dropped.

## Testing strategy

Development is test-driven.

**The `query` function is injected, not imported directly.** A `FakeQuery`
implementing `AsyncGenerator<SDKMessage> & { interrupt(): Promise<void> }` makes
the entire supervisor testable deterministically, with no API spend and no
spawned Claude process.

Coverage:

- `PushQueue` — push before and after a waiting consumer, close semantics,
  ordering.
- State machine — every documented transition, driven by scripted `FakeQuery`
  output.
- Permission park — all three unpark paths, including stop-while-parked.
- Event log and SSE — replay from `seq`, no gaps or duplicates across a simulated
  reconnect.
- HTTP layer — each control endpoint against a faked supervisor.

One live smoke test exercises the real SDK end to end (spawn, message, stop) and
is run manually rather than in the default test run.

## Open items for the implementation plan

- Pin the installed `@anthropic-ai/claude-agent-sdk` version and read the actual
  `PermissionResult`, `SDKMessage` and `Options` type definitions before writing
  the permission and normalization code.
- Confirm whether `interrupt()` while a turn is idle (`awaiting_input`) resolves
  cleanly or requires closing the queue first.
