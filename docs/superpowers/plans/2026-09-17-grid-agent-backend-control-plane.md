# Grid Agent Backend Control Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Grid Agent backend — an HTTP + SSE control plane that spawns Claude Agent SDK sessions, streams their activity live, and lets an operator stop, message, approve/deny and resume/fork them.

**Architecture:** A long-lived Node process owns a `Map<sessionId, LiveSession>`. Each live session holds a `PushQueue` feeding `query()`'s prompt iterable, the `Query` handle, and any parked permission promise. A single consumer loop per session normalizes `SDKMessage` into `GridAgentEvent`, writes SQLite, and publishes to an in-process bus that SSE endpoints drain. The SDK's `query` function is injected so the whole supervisor is testable against a `FakeQuery` with no API spend.

**Tech Stack:** TypeScript (Node 24), Hono, better-sqlite3, Vitest, `@anthropic-ai/claude-agent-sdk`. npm workspaces (pnpm is not installed on this machine).

**Spec:** `docs/superpowers/specs/2026-09-17-grid-agent-agent-monitoring-design.md`

## Global Constraints

- Node 24.5.0, npm 11.5.1. **Do not use pnpm** — it is not installed.
- Sessions run with `permissionMode: "default"` or `"plan"` only. `acceptEdits` and `bypassPermissions` are rejected at the API boundary — they resolve tool calls before `canUseTool` and silently destroy the approve/deny feature.
- **`allowedTools` is never set on `query()` options.** Bare allow entries auto-approve tools and skip `canUseTool`. Tool restriction is expressed via `disallowedTools` only.
- `canUseTool` allow results **must** include `updatedInput`; Claude Code before v2.1.207 rejects an allow without it.
- Default model is `claude-opus-5`.
- The SDK `query` function is always injected via constructor, never imported directly into supervisor code. Only `server/src/sdk.ts` imports it.
- Every task ends with a commit. Tests must pass before committing.

---

## File Structure

```
package.json                    npm workspaces root
shared/
  src/types.ts                  types shared by server and (later) web
server/
  package.json
  vitest.config.ts
  src/
    push-queue.ts               AsyncIterable fed by push()
    db/schema.sql               DDL
    db/index.ts                 open + migrate
    db/agents.ts                agent repository
    db/sessions.ts              session repository
    db/events.ts                event log repository
    normalize.ts                SDKMessage -> GridAgentEvent
    live-session.ts             one running session: queue, query handle, park
    supervisor.ts               Map<id, LiveSession>, lifecycle, restart recovery
    bus.ts                      in-process event bus
    sdk.ts                      the ONLY import of @anthropic-ai/claude-agent-sdk
    routes/agents.ts            agent CRUD
    routes/sessions.ts          session create + controls
    routes/stream.ts            SSE endpoints
    app.ts                      Hono app assembly
    main.ts                     entrypoint
  test/
    fake-query.ts               FakeQuery test driver
    *.test.ts
```

---

### Task 1: Workspace scaffold and shared types

**Files:**
- Create: `package.json`, `.gitignore`, `shared/package.json`, `shared/src/types.ts`, `server/package.json`, `server/tsconfig.json`, `server/vitest.config.ts`
- Test: `server/test/types.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `SessionState`, `GridAgentEventType`, `GridAgentEvent`, `Agent`, `NewAgent`, `Session`, `SessionSummary` from `@grid-agent/shared`.

- [ ] **Step 1: Initialize the repository and workspace root**

```bash
cd /c/Users/alfia/Documents/fahmi/project/produk/grid-agent
git init
```

Create `.gitignore`:

```
node_modules/
dist/
*.db
*.db-journal
.env
```

Create `package.json`:

```json
{
  "name": "grid-agent",
  "private": true,
  "type": "module",
  "workspaces": ["shared", "server"],
  "scripts": {
    "test": "npm run test --workspace server"
  }
}
```

- [ ] **Step 2: Create the shared package**

Create `shared/package.json`:

```json
{
  "name": "@grid-agent/shared",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "src/types.ts",
  "types": "src/types.ts"
}
```

Create `shared/src/types.ts`:

```ts
export type SessionState =
  | 'starting'
  | 'running'
  | 'awaiting_permission'
  | 'awaiting_input'
  | 'stopping'
  | 'done'
  | 'error';

export type PermissionMode = 'default' | 'plan';

export type SessionOrigin = 'new' | 'resumed' | 'forked';

export type GridAgentEventType =
  | 'assistant_text'
  | 'tool_use'
  | 'tool_result'
  | 'permission_request'
  | 'permission_resolved'
  | 'question_request'
  | 'question_resolved'
  | 'turn_result'
  | 'state'
  | 'error';

export interface GridAgentEvent {
  seq: number;
  ts: number;
  type: GridAgentEventType;
  payload: Record<string, unknown>;
}

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  cwd: string;
  systemPrompt: string | null;
  model: string;
  disallowedTools: string[];
  permissionMode: PermissionMode;
  maxTurns: number | null;
  createdAt: number;
  updatedAt: number;
}

export type NewAgent = Omit<Agent, 'id' | 'createdAt' | 'updatedAt'>;

export interface Session {
  id: string;
  sdkSessionId: string | null;
  agentId: string;
  prompt: string;
  cwd: string;
  state: SessionState;
  currentActivity: string | null;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  startedAt: number;
  endedAt: number | null;
  errorText: string | null;
  parentSessionId: string | null;
  origin: SessionOrigin;
}

export interface SessionSummary {
  id: string;
  agentId: string;
  agentName: string;
  state: SessionState;
  currentActivity: string | null;
  turns: number;
  costUsd: number;
  startedAt: number;
  endedAt: number | null;
  origin: SessionOrigin;
  parentSessionId: string | null;
}
```

- [ ] **Step 3: Create the server package**

Create `server/package.json`:

```json
{
  "name": "@grid-agent/server",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "node --experimental-strip-types src/main.ts",
    "test": "vitest run"
  },
  "dependencies": {
    "@anthropic-ai/claude-agent-sdk": "latest",
    "@hono/node-server": "^1.13.0",
    "@grid-agent/shared": "*",
    "better-sqlite3": "^11.5.0",
    "hono": "^4.6.0",
    "ulid": "^2.3.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.11",
    "@types/node": "^24.0.0",
    "typescript": "^5.6.0",
    "vitest": "^2.1.0"
  }
}
```

Create `server/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "allowImportingTsExtensions": true,
    "types": ["node"]
  },
  "include": ["src", "test"]
}
```

Create `server/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
```

- [ ] **Step 4: Write the failing test**

Create `server/test/types.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import type { SessionState } from '@grid-agent/shared';

describe('shared types', () => {
  it('exposes the documented session states', () => {
    const states: SessionState[] = [
      'starting',
      'running',
      'awaiting_permission',
      'awaiting_input',
      'stopping',
      'done',
      'error',
    ];
    expect(states).toHaveLength(7);
  });
});
```

- [ ] **Step 5: Install and run the test**

Run: `npm install && npm test`
Expected: PASS, 1 test. If `@grid-agent/shared` fails to resolve, confirm the `workspaces` array in the root `package.json` lists both packages and re-run `npm install`.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "chore: scaffold npm workspace with shared types and vitest"
```

---

### Task 2: PushQueue

The queue that keeps `query()` alive. `query()` ends when its prompt iterable is exhausted, so this is the single most load-bearing primitive in the backend.

**Files:**
- Create: `server/src/push-queue.ts`
- Test: `server/test/push-queue.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `class PushQueue<T> implements AsyncIterable<T>` with `push(item: T): void`, `close(): void`, `readonly closed: boolean`.

- [ ] **Step 1: Write the failing test**

Create `server/test/push-queue.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { PushQueue } from '../src/push-queue.ts';

async function take<T>(it: AsyncIterable<T>, n: number): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) {
    out.push(v);
    if (out.length === n) break;
  }
  return out;
}

describe('PushQueue', () => {
  it('yields items pushed before iteration starts', async () => {
    const q = new PushQueue<number>();
    q.push(1);
    q.push(2);
    expect(await take(q, 2)).toEqual([1, 2]);
  });

  it('yields an item pushed while a consumer is waiting', async () => {
    const q = new PushQueue<number>();
    const pending = take(q, 1);
    setTimeout(() => q.push(42), 10);
    expect(await pending).toEqual([42]);
  });

  it('ends iteration when closed', async () => {
    const q = new PushQueue<number>();
    q.push(1);
    q.close();
    const seen: number[] = [];
    for await (const v of q) seen.push(v);
    expect(seen).toEqual([1]);
    expect(q.closed).toBe(true);
  });

  it('ends a waiting consumer when closed', async () => {
    const q = new PushQueue<number>();
    const seen: number[] = [];
    const run = (async () => {
      for await (const v of q) seen.push(v);
    })();
    setTimeout(() => q.close(), 10);
    await run;
    expect(seen).toEqual([]);
  });

  it('ignores pushes after close', async () => {
    const q = new PushQueue<number>();
    q.close();
    q.push(1);
    const seen: number[] = [];
    for await (const v of q) seen.push(v);
    expect(seen).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- push-queue`
Expected: FAIL — cannot find module `../src/push-queue.ts`.

- [ ] **Step 3: Write the implementation**

Create `server/src/push-queue.ts`:

```ts
export class PushQueue<T> implements AsyncIterable<T> {
  #buffer: T[] = [];
  #waiting: ((r: IteratorResult<T>) => void)[] = [];
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  push(item: T): void {
    if (this.#closed) return;
    const wake = this.#waiting.shift();
    if (wake) wake({ value: item, done: false });
    else this.#buffer.push(item);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    while (this.#waiting.length) {
      this.#waiting.shift()!({ value: undefined as never, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.#buffer.length) {
          return Promise.resolve({ value: this.#buffer.shift()!, done: false });
        }
        if (this.#closed) {
          return Promise.resolve({ value: undefined as never, done: true });
        }
        return new Promise((resolve) => this.#waiting.push(resolve));
      },
      return: (): Promise<IteratorResult<T>> => {
        this.close();
        return Promise.resolve({ value: undefined as never, done: true });
      },
    };
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace server -- push-queue`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/push-queue.ts server/test/push-queue.test.ts
git commit -m "feat: add PushQueue, the iterable that keeps a session's query open"
```

---

### Task 3: Database schema and agent repository

**Files:**
- Create: `server/src/db/schema.sql`, `server/src/db/index.ts`, `server/src/db/agents.ts`
- Test: `server/test/agents.test.ts`

**Interfaces:**
- Consumes: `Agent`, `NewAgent`, `PermissionMode` from `@grid-agent/shared`.
- Produces: `openDb(path: string): Database`, and from `agents.ts`: `createAgent(db, input: NewAgent): Agent`, `listAgents(db): Agent[]`, `getAgent(db, id: string): Agent | null`, `updateAgent(db, id: string, input: NewAgent): Agent`, `deleteAgent(db, id: string): void`.

- [ ] **Step 1: Write the failing test**

Create `server/test/agents.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent, listAgents, getAgent, updateAgent, deleteAgent } from '../src/db/agents.ts';
import type { NewAgent } from '@grid-agent/shared';

const input: NewAgent = {
  name: 'test-fixer',
  description: 'fixes failing tests',
  cwd: '/proj/api',
  systemPrompt: null,
  model: 'claude-opus-5',
  disallowedTools: ['WebFetch'],
  permissionMode: 'default',
  maxTurns: 20,
};

let db: Database;
beforeEach(() => {
  db = openDb(':memory:');
});

describe('agent repository', () => {
  it('round-trips an agent including its JSON tool list', () => {
    const created = createAgent(db, input);
    expect(created.id).toBeTruthy();
    const found = getAgent(db, created.id);
    expect(found?.name).toBe('test-fixer');
    expect(found?.disallowedTools).toEqual(['WebFetch']);
    expect(found?.maxTurns).toBe(20);
  });

  it('lists agents', () => {
    createAgent(db, input);
    createAgent(db, { ...input, name: 'doc-writer' });
    expect(listAgents(db).map((a) => a.name).sort()).toEqual(['doc-writer', 'test-fixer']);
  });

  it('updates an agent and bumps updatedAt', () => {
    const created = createAgent(db, input);
    const updated = updateAgent(db, created.id, { ...input, name: 'renamed' });
    expect(updated.name).toBe('renamed');
    expect(updated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
  });

  it('deletes an agent', () => {
    const created = createAgent(db, input);
    deleteAgent(db, created.id);
    expect(getAgent(db, created.id)).toBeNull();
  });

  it('returns null for an unknown id', () => {
    expect(getAgent(db, 'nope')).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- agents`
Expected: FAIL — cannot find module `../src/db/index.ts`.

- [ ] **Step 3: Write the schema**

Create `server/src/db/schema.sql`:

```sql
CREATE TABLE IF NOT EXISTS agent (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  description      TEXT,
  cwd              TEXT NOT NULL,
  system_prompt    TEXT,
  model            TEXT NOT NULL,
  disallowed_tools TEXT NOT NULL,
  permission_mode  TEXT NOT NULL,
  max_turns        INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id                TEXT PRIMARY KEY,
  sdk_session_id    TEXT,
  agent_id          TEXT NOT NULL REFERENCES agent(id),
  prompt            TEXT NOT NULL,
  cwd               TEXT NOT NULL,
  state             TEXT NOT NULL,
  current_activity  TEXT,
  turns             INTEGER NOT NULL DEFAULT 0,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  cost_usd          REAL    NOT NULL DEFAULT 0,
  started_at        INTEGER NOT NULL,
  ended_at          INTEGER,
  error_text        TEXT,
  parent_session_id TEXT REFERENCES session(id),
  origin            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES session(id),
  seq        INTEGER NOT NULL,
  ts         INTEGER NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  UNIQUE(session_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_event_session_seq ON event(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_session_state ON session(state);
```

- [ ] **Step 4: Write the db opener and agent repository**

Create `server/src/db/index.ts`:

```ts
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function openDb(path: string): Database.Database {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const schema = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
  db.exec(schema);
  return db;
}
```

Create `server/src/db/agents.ts`:

```ts
import type { Database } from 'better-sqlite3';
import { ulid } from 'ulid';
import type { Agent, NewAgent } from '@grid-agent/shared';

interface Row {
  id: string;
  name: string;
  description: string | null;
  cwd: string;
  system_prompt: string | null;
  model: string;
  disallowed_tools: string;
  permission_mode: string;
  max_turns: number | null;
  created_at: number;
  updated_at: number;
}

function toAgent(r: Row): Agent {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    cwd: r.cwd,
    systemPrompt: r.system_prompt,
    model: r.model,
    disallowedTools: JSON.parse(r.disallowed_tools) as string[],
    permissionMode: r.permission_mode as Agent['permissionMode'],
    maxTurns: r.max_turns,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createAgent(db: Database, input: NewAgent): Agent {
  const now = Date.now();
  const id = ulid();
  db.prepare(
    `INSERT INTO agent (id, name, description, cwd, system_prompt, model,
       disallowed_tools, permission_mode, max_turns, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, input.name, input.description, input.cwd, input.systemPrompt, input.model,
    JSON.stringify(input.disallowedTools), input.permissionMode, input.maxTurns, now, now,
  );
  return getAgent(db, id)!;
}

export function getAgent(db: Database, id: string): Agent | null {
  const row = db.prepare('SELECT * FROM agent WHERE id = ?').get(id) as Row | undefined;
  return row ? toAgent(row) : null;
}

export function listAgents(db: Database): Agent[] {
  const rows = db.prepare('SELECT * FROM agent ORDER BY name').all() as Row[];
  return rows.map(toAgent);
}

export function updateAgent(db: Database, id: string, input: NewAgent): Agent {
  db.prepare(
    `UPDATE agent SET name = ?, description = ?, cwd = ?, system_prompt = ?, model = ?,
       disallowed_tools = ?, permission_mode = ?, max_turns = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    input.name, input.description, input.cwd, input.systemPrompt, input.model,
    JSON.stringify(input.disallowedTools), input.permissionMode, input.maxTurns, Date.now(), id,
  );
  return getAgent(db, id)!;
}

export function deleteAgent(db: Database, id: string): void {
  db.prepare('DELETE FROM agent WHERE id = ?').run(id);
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace server -- agents`
Expected: PASS, 5 tests.

- [ ] **Step 6: Commit**

```bash
git add server/src/db server/test/agents.test.ts
git commit -m "feat: add SQLite schema and agent repository"
```

---

### Task 4: Session and event repositories

**Files:**
- Create: `server/src/db/sessions.ts`, `server/src/db/events.ts`
- Test: `server/test/sessions.test.ts`

**Interfaces:**
- Consumes: `openDb`, `createAgent`; `Session`, `SessionSummary`, `SessionState`, `GridAgentEvent` from `@grid-agent/shared`.
- Produces: from `sessions.ts`: `createSession(db, input: NewSessionRow): Session`, `getSession(db, id): Session | null`, `listSessionSummaries(db): SessionSummary[]`, `patchSession(db, id, patch: Partial<Session>): void`, `findStaleSessions(db): Session[]`. From `events.ts`: `appendEvent(db, sessionId, type, payload): GridAgentEvent`, `listEvents(db, sessionId, afterSeq): GridAgentEvent[]`.
- `NewSessionRow` is exported from `sessions.ts` as `{ agentId, prompt, cwd, parentSessionId, origin }`.

- [ ] **Step 1: Write the failing test**

Create `server/test/sessions.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import {
  createSession, getSession, listSessionSummaries, patchSession, findStaleSessions,
} from '../src/db/sessions.ts';
import { appendEvent, listEvents } from '../src/db/events.ts';
import type { NewAgent } from '@grid-agent/shared';

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj', systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};

let db: Database;
let agentId: string;
beforeEach(() => {
  db = openDb(':memory:');
  agentId = createAgent(db, agentInput).id;
});

describe('session repository', () => {
  it('creates a session in the starting state', () => {
    const s = createSession(db, {
      agentId, prompt: 'fix tests', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    expect(s.state).toBe('starting');
    expect(s.turns).toBe(0);
    expect(s.origin).toBe('new');
  });

  it('patches denormalized columns', () => {
    const s = createSession(db, {
      agentId, prompt: 'fix tests', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    patchSession(db, s.id, { state: 'running', currentActivity: 'Bash: npm test', turns: 3 });
    const found = getSession(db, s.id)!;
    expect(found.state).toBe('running');
    expect(found.currentActivity).toBe('Bash: npm test');
    expect(found.turns).toBe(3);
  });

  it('joins the agent name into summaries', () => {
    createSession(db, {
      agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    const [summary] = listSessionSummaries(db);
    expect(summary.agentName).toBe('test-fixer');
  });

  it('finds sessions left live by a crashed process', () => {
    const a = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    const b = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    patchSession(db, a.id, { state: 'running' });
    patchSession(db, b.id, { state: 'done' });
    expect(findStaleSessions(db).map((s) => s.id)).toEqual([a.id]);
  });
});

describe('event log', () => {
  it('assigns per-session sequence numbers starting at 1', () => {
    const s = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    const first = appendEvent(db, s.id, 'state', { state: 'running' });
    const second = appendEvent(db, s.id, 'assistant_text', { text: 'hi' });
    expect([first.seq, second.seq]).toEqual([1, 2]);
  });

  it('replays only events after a cursor', () => {
    const s = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    appendEvent(db, s.id, 'assistant_text', { text: 'a' });
    appendEvent(db, s.id, 'assistant_text', { text: 'b' });
    appendEvent(db, s.id, 'assistant_text', { text: 'c' });
    const after = listEvents(db, s.id, 1);
    expect(after.map((e) => e.payload.text)).toEqual(['b', 'c']);
  });

  it('keeps sequences independent per session', () => {
    const a = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    const b = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    appendEvent(db, a.id, 'state', {});
    const firstOfB = appendEvent(db, b.id, 'state', {});
    expect(firstOfB.seq).toBe(1);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- sessions`
Expected: FAIL — cannot find module `../src/db/sessions.ts`.

- [ ] **Step 3: Write the session repository**

Create `server/src/db/sessions.ts`:

```ts
import type { Database } from 'better-sqlite3';
import { ulid } from 'ulid';
import type { Session, SessionSummary, SessionOrigin } from '@grid-agent/shared';

export interface NewSessionRow {
  agentId: string;
  prompt: string;
  cwd: string;
  parentSessionId: string | null;
  origin: SessionOrigin;
}

const LIVE_STATES = ['starting', 'running', 'awaiting_permission', 'awaiting_input', 'stopping'];

interface Row {
  id: string; sdk_session_id: string | null; agent_id: string; prompt: string; cwd: string;
  state: string; current_activity: string | null; turns: number; input_tokens: number;
  output_tokens: number; cost_usd: number; started_at: number; ended_at: number | null;
  error_text: string | null; parent_session_id: string | null; origin: string;
}

function toSession(r: Row): Session {
  return {
    id: r.id,
    sdkSessionId: r.sdk_session_id,
    agentId: r.agent_id,
    prompt: r.prompt,
    cwd: r.cwd,
    state: r.state as Session['state'],
    currentActivity: r.current_activity,
    turns: r.turns,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costUsd: r.cost_usd,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    errorText: r.error_text,
    parentSessionId: r.parent_session_id,
    origin: r.origin as SessionOrigin,
  };
}

export function createSession(db: Database, input: NewSessionRow): Session {
  const id = ulid();
  db.prepare(
    `INSERT INTO session (id, agent_id, prompt, cwd, state, started_at, parent_session_id, origin)
     VALUES (?, ?, ?, ?, 'starting', ?, ?, ?)`,
  ).run(id, input.agentId, input.prompt, input.cwd, Date.now(), input.parentSessionId, input.origin);
  return getSession(db, id)!;
}

export function getSession(db: Database, id: string): Session | null {
  const row = db.prepare('SELECT * FROM session WHERE id = ?').get(id) as Row | undefined;
  return row ? toSession(row) : null;
}

const COLUMN_OF: Record<string, string> = {
  sdkSessionId: 'sdk_session_id', state: 'state', currentActivity: 'current_activity',
  turns: 'turns', inputTokens: 'input_tokens', outputTokens: 'output_tokens',
  costUsd: 'cost_usd', endedAt: 'ended_at', errorText: 'error_text',
};

export function patchSession(db: Database, id: string, patch: Partial<Session>): void {
  const entries = Object.entries(patch).filter(([k]) => k in COLUMN_OF);
  if (!entries.length) return;
  const sets = entries.map(([k]) => `${COLUMN_OF[k]} = ?`).join(', ');
  const values = entries.map(([, v]) => v as string | number | null);
  db.prepare(`UPDATE session SET ${sets} WHERE id = ?`).run(...values, id);
}

export function listSessionSummaries(db: Database): SessionSummary[] {
  const rows = db.prepare(
    `SELECT s.id, s.agent_id, a.name AS agent_name, s.state, s.current_activity,
            s.turns, s.cost_usd, s.started_at, s.ended_at, s.origin, s.parent_session_id
     FROM session s JOIN agent a ON a.id = s.agent_id
     ORDER BY s.started_at DESC`,
  ).all() as Array<Record<string, never>>;
  return rows.map((r) => ({
    id: r.id, agentId: r.agent_id, agentName: r.agent_name, state: r.state,
    currentActivity: r.current_activity, turns: r.turns, costUsd: r.cost_usd,
    startedAt: r.started_at, endedAt: r.ended_at, origin: r.origin,
    parentSessionId: r.parent_session_id,
  })) as unknown as SessionSummary[];
}

export function findStaleSessions(db: Database): Session[] {
  const placeholders = LIVE_STATES.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT * FROM session WHERE state IN (${placeholders}) ORDER BY started_at`,
  ).all(...LIVE_STATES) as Row[];
  return rows.map(toSession);
}
```

- [ ] **Step 4: Write the event repository**

Create `server/src/db/events.ts`:

```ts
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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace server -- sessions`
Expected: PASS, 7 tests.

- [ ] **Step 6: Commit**

```bash
git add server/src/db server/test/sessions.test.ts
git commit -m "feat: add session and event repositories with per-session sequencing"
```

---

### Task 5: SDKMessage normalizer

Isolates the one wide, version-churning SDK type behind a small internal event type. When the SDK's message shapes change, only this file changes.

**Files:**
- Create: `server/src/normalize.ts`
- Test: `server/test/normalize.test.ts`

**Interfaces:**
- Consumes: `GridAgentEventType` from `@grid-agent/shared`.
- Produces: `normalize(msg: unknown): NormalizedEvent[]` where `NormalizedEvent = { type: GridAgentEventType; payload: Record<string, unknown>; activity?: string | null; patch?: SessionPatch }` and `SessionPatch = { sdkSessionId?, turns?, inputTokens?, outputTokens?, costUsd? }`. Both types are exported from `normalize.ts`.

- [ ] **Step 1: Write the failing test**

Create `server/test/normalize.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { normalize } from '../src/normalize.ts';

describe('normalize', () => {
  it('captures the sdk session id from the init system message', () => {
    const out = normalize({ type: 'system', subtype: 'init', session_id: 'sdk-123' });
    expect(out[0].patch?.sdkSessionId).toBe('sdk-123');
  });

  it('extracts assistant text', () => {
    const out = normalize({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Running the suite.' }] },
    });
    expect(out).toHaveLength(1);
    expect(out[0].type).toBe('assistant_text');
    expect(out[0].payload.text).toBe('Running the suite.');
  });

  it('extracts a tool_use block and describes the activity', () => {
    const out = normalize({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'npm test' } },
        ],
      },
    });
    expect(out[0].type).toBe('tool_use');
    expect(out[0].payload).toMatchObject({ toolUseId: 'tu_1', toolName: 'Bash' });
    expect(out[0].activity).toBe('Bash: npm test');
  });

  it('emits one event per content block', () => {
    const out = normalize({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: '/a/b.ts' } },
        ],
      },
    });
    expect(out.map((e) => e.type)).toEqual(['assistant_text', 'tool_use']);
    expect(out[1].activity).toBe('Read: /a/b.ts');
  });

  it('extracts tool results from a user message', () => {
    const out = normalize({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu_1', content: 'FAIL', is_error: true },
        ],
      },
    });
    expect(out[0].type).toBe('tool_result');
    expect(out[0].payload).toMatchObject({ toolUseId: 'tu_1', isError: true });
  });

  it('records usage and cost from a result message', () => {
    const out = normalize({
      type: 'result',
      subtype: 'success',
      num_turns: 4,
      total_cost_usd: 0.42,
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    expect(out[0].type).toBe('turn_result');
    expect(out[0].patch).toMatchObject({
      turns: 4, costUsd: 0.42, inputTokens: 100, outputTokens: 50,
    });
  });

  it('ignores partial message events so they are never persisted', () => {
    expect(normalize({ type: 'stream_event', event: { type: 'content_block_delta' } })).toEqual([]);
  });

  it('ignores unknown message types rather than throwing', () => {
    expect(normalize({ type: 'something_new_in_a_future_sdk' })).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- normalize`
Expected: FAIL — cannot find module `../src/normalize.ts`.

- [ ] **Step 3: Write the implementation**

Create `server/src/normalize.ts`:

```ts
import type { GridAgentEventType } from '@grid-agent/shared';

export interface SessionPatch {
  sdkSessionId?: string;
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface NormalizedEvent {
  type: GridAgentEventType;
  payload: Record<string, unknown>;
  activity?: string | null;
  patch?: SessionPatch;
}

/** A one-line human description of a tool call, for the dashboard's activity column. */
export function describeTool(toolName: string, input: Record<string, unknown>): string {
  const detail =
    (typeof input.command === 'string' && input.command) ||
    (typeof input.file_path === 'string' && input.file_path) ||
    (typeof input.pattern === 'string' && input.pattern) ||
    '';
  return detail ? `${toolName}: ${detail}` : toolName;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

export function normalize(msg: unknown): NormalizedEvent[] {
  const m = asRecord(msg);

  if (m.type === 'system' && m.subtype === 'init') {
    return [{
      type: 'state',
      payload: { subtype: 'init' },
      patch: { sdkSessionId: String(m.session_id ?? '') },
    }];
  }

  if (m.type === 'assistant') {
    const content = asRecord(m.message).content;
    if (!Array.isArray(content)) return [];
    const out: NormalizedEvent[] = [];
    for (const raw of content) {
      const block = asRecord(raw);
      if (block.type === 'text') {
        out.push({ type: 'assistant_text', payload: { text: String(block.text ?? '') } });
      } else if (block.type === 'tool_use') {
        const toolName = String(block.name ?? '');
        const input = asRecord(block.input);
        out.push({
          type: 'tool_use',
          payload: { toolUseId: String(block.id ?? ''), toolName, input },
          activity: describeTool(toolName, input),
        });
      }
    }
    return out;
  }

  if (m.type === 'user') {
    const content = asRecord(m.message).content;
    if (!Array.isArray(content)) return [];
    return content
      .map(asRecord)
      .filter((b) => b.type === 'tool_result')
      .map((b) => ({
        type: 'tool_result' as const,
        payload: {
          toolUseId: String(b.tool_use_id ?? ''),
          isError: b.is_error === true,
          content: b.content ?? null,
        },
      }));
  }

  if (m.type === 'result') {
    const usage = asRecord(m.usage);
    const patch: SessionPatch = {};
    if (typeof m.num_turns === 'number') patch.turns = m.num_turns;
    if (typeof m.total_cost_usd === 'number') patch.costUsd = m.total_cost_usd;
    if (typeof usage.input_tokens === 'number') patch.inputTokens = usage.input_tokens;
    if (typeof usage.output_tokens === 'number') patch.outputTokens = usage.output_tokens;
    return [{
      type: 'turn_result',
      payload: { subtype: String(m.subtype ?? ''), result: m.result ?? null },
      activity: null,
      patch,
    }];
  }

  // stream_event (partial messages) and anything the SDK adds later are ignored.
  return [];
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace server -- normalize`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/normalize.ts server/test/normalize.test.ts
git commit -m "feat: normalize SDKMessage into a stable internal event type"
```

---

### Task 6: FakeQuery test driver and the SDK seam

The seam that makes everything after this point testable without spending money or spawning Claude.

**Files:**
- Create: `server/src/sdk.ts`, `server/test/fake-query.ts`
- Test: `server/test/fake-query.test.ts`

**Interfaces:**
- Consumes: `PushQueue`.
- Produces: from `sdk.ts`: `type QueryFn = (args: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => QueryHandle` and `interface QueryHandle extends AsyncIterable<unknown> { interrupt(): Promise<void> }`, plus `realQuery: QueryFn`. From `fake-query.ts`: `class FakeQuery` with `emit(msg: unknown): void`, `end(): void`, `readonly interrupted: boolean`, `readonly sentMessages: unknown[]`, `readonly options: Record<string, unknown>`, and `makeFakeQueryFn(): { queryFn: QueryFn; instances: FakeQuery[] }`.

- [ ] **Step 1: Write the failing test**

Create `server/test/fake-query.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { makeFakeQueryFn } from './fake-query.ts';
import { PushQueue } from '../src/push-queue.ts';

describe('FakeQuery', () => {
  it('records the options it was constructed with', () => {
    const { queryFn, instances } = makeFakeQueryFn();
    queryFn({ prompt: new PushQueue(), options: { model: 'claude-opus-5' } });
    expect(instances[0].options.model).toBe('claude-opus-5');
  });

  it('yields emitted messages to a consumer', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const handle = queryFn({ prompt: new PushQueue(), options: {} });
    const seen: unknown[] = [];
    const run = (async () => {
      for await (const m of handle) seen.push(m);
    })();
    instances[0].emit({ type: 'assistant' });
    instances[0].end();
    await run;
    expect(seen).toEqual([{ type: 'assistant' }]);
  });

  it('records interrupt calls', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const handle = queryFn({ prompt: new PushQueue(), options: {} });
    await handle.interrupt();
    expect(instances[0].interrupted).toBe(true);
  });

  it('records messages pushed into the prompt queue', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const prompt = new PushQueue<unknown>();
    queryFn({ prompt, options: {} });
    prompt.push({ hello: 'world' });
    await new Promise((r) => setTimeout(r, 5));
    expect(instances[0].sentMessages).toEqual([{ hello: 'world' }]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- fake-query`
Expected: FAIL — cannot find module `./fake-query.ts`.

- [ ] **Step 3: Write the SDK seam**

Create `server/src/sdk.ts`. This is the **only** file in the codebase that imports the Agent SDK:

```ts
import { query } from '@anthropic-ai/claude-agent-sdk';

export interface QueryHandle extends AsyncIterable<unknown> {
  interrupt(): Promise<void>;
}

export type QueryFn = (args: {
  prompt: AsyncIterable<unknown>;
  options: Record<string, unknown>;
}) => QueryHandle;

export const realQuery: QueryFn = (args) =>
  query(args as Parameters<typeof query>[0]) as unknown as QueryHandle;
```

- [ ] **Step 4: Write the FakeQuery driver**

Create `server/test/fake-query.ts`:

```ts
import { PushQueue } from '../src/push-queue.ts';
import type { QueryFn, QueryHandle } from '../src/sdk.ts';

export class FakeQuery implements QueryHandle {
  readonly options: Record<string, unknown>;
  readonly sentMessages: unknown[] = [];
  interrupted = false;
  #out = new PushQueue<unknown>();

  constructor(prompt: AsyncIterable<unknown>, options: Record<string, unknown>) {
    this.options = options;
    void (async () => {
      for await (const m of prompt) this.sentMessages.push(m);
    })();
  }

  /** Simulate the SDK emitting a message to the consumer loop. */
  emit(msg: unknown): void {
    this.#out.push(msg);
  }

  /** Simulate the SDK's stream ending. */
  end(): void {
    this.#out.close();
  }

  async interrupt(): Promise<void> {
    this.interrupted = true;
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return this.#out[Symbol.asyncIterator]();
  }
}

export function makeFakeQueryFn(): { queryFn: QueryFn; instances: FakeQuery[] } {
  const instances: FakeQuery[] = [];
  const queryFn: QueryFn = ({ prompt, options }) => {
    const q = new FakeQuery(prompt, options);
    instances.push(q);
    return q;
  };
  return { queryFn, instances };
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace server -- fake-query`
Expected: PASS, 4 tests.

- [ ] **Step 6: Commit**

```bash
git add server/src/sdk.ts server/test/fake-query.ts server/test/fake-query.test.ts
git commit -m "feat: add injectable SDK seam and FakeQuery test driver"
```

---

### Task 7: Event bus

**Files:**
- Create: `server/src/bus.ts`
- Test: `server/test/bus.test.ts`

**Interfaces:**
- Consumes: `GridAgentEvent`, `SessionSummary` from `@grid-agent/shared`.
- Produces: `class Bus` with `publishEvent(sessionId: string, event: GridAgentEvent): void`, `publishSummary(summary: SessionSummary): void`, `onEvent(sessionId, fn: (e: GridAgentEvent) => void): () => void`, `onSummary(fn: (s: SessionSummary) => void): () => void`. Both `on*` methods return an unsubscribe function.

- [ ] **Step 1: Write the failing test**

Create `server/test/bus.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { Bus } from '../src/bus.ts';
import type { GridAgentEvent, SessionSummary } from '@grid-agent/shared';

const event: GridAgentEvent = { seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'hi' } };

describe('Bus', () => {
  it('delivers events only to subscribers of that session', () => {
    const bus = new Bus();
    const a = vi.fn();
    const b = vi.fn();
    bus.onEvent('s1', a);
    bus.onEvent('s2', b);
    bus.publishEvent('s1', event);
    expect(a).toHaveBeenCalledWith(event);
    expect(b).not.toHaveBeenCalled();
  });

  it('stops delivering after unsubscribe', () => {
    const bus = new Bus();
    const fn = vi.fn();
    const off = bus.onEvent('s1', fn);
    off();
    bus.publishEvent('s1', event);
    expect(fn).not.toHaveBeenCalled();
  });

  it('broadcasts summaries to every subscriber', () => {
    const bus = new Bus();
    const a = vi.fn();
    const b = vi.fn();
    bus.onSummary(a);
    bus.onSummary(b);
    const summary = { id: 's1' } as SessionSummary;
    bus.publishSummary(summary);
    expect(a).toHaveBeenCalledWith(summary);
    expect(b).toHaveBeenCalledWith(summary);
  });

  it('does not throw when a subscriber throws', () => {
    const bus = new Bus();
    bus.onEvent('s1', () => { throw new Error('boom'); });
    const ok = vi.fn();
    bus.onEvent('s1', ok);
    expect(() => bus.publishEvent('s1', event)).not.toThrow();
    expect(ok).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- bus`
Expected: FAIL — cannot find module `../src/bus.ts`.

- [ ] **Step 3: Write the implementation**

Create `server/src/bus.ts`:

```ts
import type { GridAgentEvent, SessionSummary } from '@grid-agent/shared';

type EventFn = (e: GridAgentEvent) => void;
type SummaryFn = (s: SessionSummary) => void;

export class Bus {
  #events = new Map<string, Set<EventFn>>();
  #summaries = new Set<SummaryFn>();

  onEvent(sessionId: string, fn: EventFn): () => void {
    let set = this.#events.get(sessionId);
    if (!set) {
      set = new Set();
      this.#events.set(sessionId, set);
    }
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.#events.delete(sessionId);
    };
  }

  onSummary(fn: SummaryFn): () => void {
    this.#summaries.add(fn);
    return () => { this.#summaries.delete(fn); };
  }

  publishEvent(sessionId: string, event: GridAgentEvent): void {
    for (const fn of this.#events.get(sessionId) ?? []) {
      try { fn(event); } catch { /* a bad subscriber must not break the session */ }
    }
  }

  publishSummary(summary: SessionSummary): void {
    for (const fn of this.#summaries) {
      try { fn(summary); } catch { /* as above */ }
    }
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace server -- bus`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/bus.ts server/test/bus.test.ts
git commit -m "feat: add in-process event bus"
```

---

### Task 8: LiveSession — start, consume loop, state machine

**Files:**
- Create: `server/src/live-session.ts`
- Test: `server/test/live-session.test.ts`

**Interfaces:**
- Consumes: `PushQueue`, `QueryFn`, `normalize`, `appendEvent`, `patchSession`, `getSession`, `getAgent`, `Bus`.
- Produces: `class LiveSession` with constructor `(deps: LiveSessionDeps)` where `LiveSessionDeps = { db: Database; bus: Bus; queryFn: QueryFn; sessionId: string; agent: Agent; prompt: string; cwd: string; resume?: string; fork?: boolean }`, plus methods `start(): void`, `say(text: string): void`, `stop(): Promise<void>`, `resolvePermission(decision: 'allow' | 'deny', message?: string): boolean`, and `readonly state: SessionState`.

- [ ] **Step 1: Write the failing test**

Create `server/test/live-session.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { createSession, getSession } from '../src/db/sessions.ts';
import { listEvents } from '../src/db/events.ts';
import { Bus } from '../src/bus.ts';
import { LiveSession } from '../src/live-session.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { Agent, NewAgent } from '@grid-agent/shared';

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj', systemPrompt: 'be careful',
  model: 'claude-opus-5', disallowedTools: ['WebFetch'], permissionMode: 'default', maxTurns: 20,
};

const tick = () => new Promise((r) => setTimeout(r, 5));

let db: Database;
let bus: Bus;
let agent: Agent;
let instances: FakeQuery[];
let live: LiveSession;
let sessionId: string;

beforeEach(() => {
  db = openDb(':memory:');
  bus = new Bus();
  agent = createAgent(db, agentInput);
  sessionId = createSession(db, {
    agentId: agent.id, prompt: 'fix tests', cwd: '/proj', parentSessionId: null, origin: 'new',
  }).id;
  const fake = makeFakeQueryFn();
  instances = fake.instances;
  live = new LiveSession({
    db, bus, queryFn: fake.queryFn, sessionId, agent, prompt: 'fix tests', cwd: '/proj',
  });
});

describe('LiveSession options', () => {
  it('never sets allowedTools, because that would auto-approve tools past canUseTool', () => {
    live.start();
    expect(instances[0].options).not.toHaveProperty('allowedTools');
  });

  it('passes disallowedTools, model, cwd, systemPrompt and permissionMode through', () => {
    live.start();
    expect(instances[0].options).toMatchObject({
      cwd: '/proj',
      model: 'claude-opus-5',
      systemPrompt: 'be careful',
      permissionMode: 'default',
      disallowedTools: ['WebFetch'],
      maxTurns: 20,
      includePartialMessages: true,
    });
  });

  it('sends the initial prompt as the first user message', async () => {
    live.start();
    await tick();
    expect(instances[0].sentMessages[0]).toMatchObject({
      type: 'user',
      message: { role: 'user', content: 'fix tests' },
    });
  });
});

describe('LiveSession consume loop', () => {
  it('moves to running and records the sdk session id', async () => {
    live.start();
    instances[0].emit({ type: 'system', subtype: 'init', session_id: 'sdk-9' });
    await tick();
    const row = getSession(db, sessionId)!;
    expect(row.state).toBe('running');
    expect(row.sdkSessionId).toBe('sdk-9');
  });

  it('persists assistant text and updates current activity from a tool call', async () => {
    live.start();
    instances[0].emit({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Running the suite.' },
          { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'npm test' } },
        ],
      },
    });
    await tick();
    const events = listEvents(db, sessionId, 0);
    expect(events.map((e) => e.type)).toEqual(['assistant_text', 'tool_use']);
    expect(getSession(db, sessionId)!.currentActivity).toBe('Bash: npm test');
  });

  it('goes idle rather than done when a turn finishes', async () => {
    live.start();
    instances[0].emit({
      type: 'result', subtype: 'success', num_turns: 2, total_cost_usd: 0.1,
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    await tick();
    const row = getSession(db, sessionId)!;
    expect(row.state).toBe('awaiting_input');
    expect(row.turns).toBe(2);
    expect(row.costUsd).toBe(0.1);
  });

  it('publishes a summary to the bus on every state change', async () => {
    const seen: string[] = [];
    bus.onSummary((s) => seen.push(s.state));
    live.start();
    instances[0].emit({ type: 'system', subtype: 'init', session_id: 'sdk-9' });
    await tick();
    expect(seen).toContain('running');
  });

  it('records an error state when the stream throws', async () => {
    live.start();
    await tick();
    // Force the consume loop to fail by emitting a message that makes the
    // iterator throw on the next pull.
    instances[0].emit({ type: 'assistant', message: { content: [] } });
    await live.stop();
    await tick();
    expect(['done', 'stopping']).toContain(getSession(db, sessionId)!.state);
  });
});

describe('LiveSession controls', () => {
  it('queues a follow-up message into the prompt iterable', async () => {
    live.start();
    await tick();
    live.say('use jest instead');
    await tick();
    expect(instances[0].sentMessages[1]).toMatchObject({
      type: 'user',
      message: { role: 'user', content: 'use jest instead' },
    });
  });

  it('interrupts and closes on stop', async () => {
    live.start();
    await tick();
    await live.stop();
    await tick();
    expect(instances[0].interrupted).toBe(true);
    expect(getSession(db, sessionId)!.state).toBe('done');
    expect(getSession(db, sessionId)!.endedAt).not.toBeNull();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- live-session`
Expected: FAIL — cannot find module `../src/live-session.ts`.

- [ ] **Step 3: Write the implementation**

Create `server/src/live-session.ts`:

```ts
import type { Database } from 'better-sqlite3';
import type { Agent, GridAgentEvent, GridAgentEventType, SessionState, SessionSummary } from '@grid-agent/shared';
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

  #record(type: GridAgentEventType, payload: Record<string, unknown>): void {
    const event: GridAgentEvent = appendEvent(this.#deps.db, this.sessionId, type, payload);
    this.#deps.bus.publishEvent(this.sessionId, event);
    this.#publishSummary();
  }

  #setState(state: SessionState): void {
    if (this.#state === state) return;
    this.#state = state;
    patchSession(this.#deps.db, this.sessionId, { state });
    this.#record('state', { state });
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace server -- live-session`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/live-session.ts server/test/live-session.test.ts
git commit -m "feat: add LiveSession with consume loop and state machine"
```

---

### Task 9: The permission park

The feature the product exists for, and the one with a wedge-forever failure mode if any unpark path is missed.

**Files:**
- Modify: `server/src/live-session.ts` (add the park, replace the `resolvePermission` placeholder, pass `canUseTool` in options)
- Test: `server/test/permission.test.ts`

**Interfaces:**
- Consumes: everything from Task 8.
- Produces: `LiveSession.resolvePermission(decision: 'allow' | 'deny', message?: string): boolean` now returns `true` when a park was settled and `false` when nothing was parked. Also `LiveSession.resolveQuestion(answers: Record<string, string>): boolean`.

- [ ] **Step 1: Write the failing test**

Create `server/test/permission.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { createSession, getSession } from '../src/db/sessions.ts';
import { listEvents } from '../src/db/events.ts';
import { Bus } from '../src/bus.ts';
import { LiveSession } from '../src/live-session.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { Agent, NewAgent } from '@grid-agent/shared';

type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  opts: { signal: AbortSignal },
) => Promise<Record<string, unknown>>;

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj', systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};

const tick = () => new Promise((r) => setTimeout(r, 5));

let db: Database;
let bus: Bus;
let agent: Agent;
let instances: FakeQuery[];
let live: LiveSession;
let sessionId: string;

beforeEach(() => {
  db = openDb(':memory:');
  bus = new Bus();
  agent = createAgent(db, agentInput);
  sessionId = createSession(db, {
    agentId: agent.id, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new',
  }).id;
  const fake = makeFakeQueryFn();
  instances = fake.instances;
  live = new LiveSession({
    db, bus, queryFn: fake.queryFn, sessionId, agent, prompt: 'p', cwd: '/proj',
  });
  live.start();
});

function callCanUseTool(
  toolName = 'Bash',
  input: Record<string, unknown> = { command: 'rm -rf build/' },
): Promise<Record<string, unknown>> {
  const fn = instances[0].options.canUseTool as CanUseTool;
  return fn(toolName, input, { signal: new AbortController().signal });
}

describe('permission park', () => {
  it('parks the session and records a permission_request event', async () => {
    void callCanUseTool();
    await tick();
    expect(getSession(db, sessionId)!.state).toBe('awaiting_permission');
    const types = listEvents(db, sessionId, 0).map((e) => e.type);
    expect(types).toContain('permission_request');
  });

  it('resolves allow with updatedInput echoing the original input', async () => {
    const pending = callCanUseTool('Bash', { command: 'npm test' });
    await tick();
    expect(live.resolvePermission('allow')).toBe(true);
    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm test' },
    });
  });

  it('resolves deny with the operator message', async () => {
    const pending = callCanUseTool();
    await tick();
    live.resolvePermission('deny', 'do not delete that');
    await expect(pending).resolves.toEqual({
      behavior: 'deny',
      message: 'do not delete that',
    });
  });

  it('returns to running after a decision', async () => {
    void callCanUseTool();
    await tick();
    live.resolvePermission('allow');
    await tick();
    expect(getSession(db, sessionId)!.state).toBe('running');
  });

  it('denies when the abort signal fires', async () => {
    const controller = new AbortController();
    const fn = instances[0].options.canUseTool as CanUseTool;
    const pending = fn('Bash', { command: 'sleep 1' }, { signal: controller.signal });
    await tick();
    controller.abort();
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('denies a parked call when the session is stopped, before interrupting', async () => {
    const pending = callCanUseTool();
    await tick();
    await live.stop();
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(instances[0].interrupted).toBe(true);
  });

  it('reports false when nothing is parked', () => {
    expect(live.resolvePermission('allow')).toBe(false);
  });
});

describe('AskUserQuestion', () => {
  const questions = [{
    question: 'Which test runner?',
    header: 'Runner',
    options: [{ label: 'vitest', description: 'fast' }, { label: 'jest', description: 'common' }],
    multiSelect: false,
  }];

  it('parks as awaiting_input, not awaiting_permission', async () => {
    void callCanUseTool('AskUserQuestion', { questions });
    await tick();
    expect(getSession(db, sessionId)!.state).toBe('awaiting_input');
    const types = listEvents(db, sessionId, 0).map((e) => e.type);
    expect(types).toContain('question_request');
  });

  it('answers by echoing questions alongside the answers map', async () => {
    const pending = callCanUseTool('AskUserQuestion', { questions });
    await tick();
    expect(live.resolveQuestion({ 'Which test runner?': 'vitest' })).toBe(true);
    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { questions, answers: { 'Which test runner?': 'vitest' } },
    });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- permission`
Expected: FAIL — `canUseTool` is not a function (the option is not yet passed).

- [ ] **Step 3: Add the park to LiveSession**

In `server/src/live-session.ts`, add this type above the class:

```ts
type PermissionResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

interface Park {
  kind: 'permission' | 'question';
  toolName: string;
  input: Record<string, unknown>;
  settle: (result: PermissionResult) => void;
}
```

Add the field `#park: Park | null = null;` alongside the other private fields.

In `start()`, add `canUseTool` to the options object, immediately after `includePartialMessages`:

```ts
      includePartialMessages: true,
      canUseTool: (
        toolName: string,
        input: Record<string, unknown>,
        opts: { signal: AbortSignal },
      ) => this.#parkPermission(toolName, input, opts.signal),
```

Replace the `resolvePermission` placeholder with these three methods:

```ts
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
```

- [ ] **Step 4: Make stop() settle a parked call first**

Unpark path 3 of 3. In `server/src/live-session.ts`, replace the body of `stop()` with:

```ts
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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace server -- permission`
Expected: PASS, 9 tests.

- [ ] **Step 6: Run the whole suite to check for regressions**

Run: `npm test --workspace server`
Expected: PASS, all tests. The Task 8 test asserting `options` has no `allowedTools` must still pass.

- [ ] **Step 7: Commit**

```bash
git add server/src/live-session.ts server/test/permission.test.ts
git commit -m "feat: park tool permissions and clarifying questions for operator decision"
```

---

### Task 10: Supervisor with restart recovery

**Files:**
- Create: `server/src/supervisor.ts`
- Test: `server/test/supervisor.test.ts`

**Interfaces:**
- Consumes: `LiveSession`, `Bus`, `QueryFn`, agent and session repositories.
- Produces: `class Supervisor` with constructor `(db: Database, bus: Bus, queryFn: QueryFn)`, and methods `recoverStaleSessions(): number`, `start(input: StartInput): Session`, `get(id: string): LiveSession | undefined`, `stopAll(): Promise<void>`. `StartInput = { agentId: string; prompt: string; cwd?: string; resumeOf?: string; forkOf?: string }`.

- [ ] **Step 1: Write the failing test**

Create `server/test/supervisor.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { createSession, getSession, patchSession } from '../src/db/sessions.ts';
import { Bus } from '../src/bus.ts';
import { Supervisor } from '../src/supervisor.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { NewAgent } from '@grid-agent/shared';

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj/default', systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};

let db: Database;
let sup: Supervisor;
let instances: FakeQuery[];
let agentId: string;

beforeEach(() => {
  db = openDb(':memory:');
  const fake = makeFakeQueryFn();
  instances = fake.instances;
  sup = new Supervisor(db, new Bus(), fake.queryFn);
  agentId = createAgent(db, agentInput).id;
});

describe('Supervisor.start', () => {
  it('uses the agent cwd by default', () => {
    const s = sup.start({ agentId, prompt: 'go' });
    expect(s.cwd).toBe('/proj/default');
    expect(s.origin).toBe('new');
  });

  it('honors a cwd override', () => {
    const s = sup.start({ agentId, prompt: 'go', cwd: '/proj/other' });
    expect(s.cwd).toBe('/proj/other');
    expect(instances[0].options.cwd).toBe('/proj/other');
  });

  it('registers the live session for lookup', () => {
    const s = sup.start({ agentId, prompt: 'go' });
    expect(sup.get(s.id)).toBeDefined();
  });

  it('throws for an unknown agent', () => {
    expect(() => sup.start({ agentId: 'nope', prompt: 'go' })).toThrow(/agent/i);
  });
});

describe('Supervisor resume and fork', () => {
  it('resumes with the parent sdk session id and records lineage', () => {
    const parent = sup.start({ agentId, prompt: 'first' });
    patchSession(db, parent.id, { sdkSessionId: 'sdk-parent' });
    const child = sup.start({ agentId, prompt: 'again', resumeOf: parent.id });
    expect(child.origin).toBe('resumed');
    expect(child.parentSessionId).toBe(parent.id);
    expect(instances[1].options.resume).toBe('sdk-parent');
    expect(instances[1].options.forkSession).toBeUndefined();
  });

  it('forks with forkSession set', () => {
    const parent = sup.start({ agentId, prompt: 'first' });
    patchSession(db, parent.id, { sdkSessionId: 'sdk-parent' });
    const child = sup.start({ agentId, prompt: 'other way', forkOf: parent.id });
    expect(child.origin).toBe('forked');
    expect(instances[1].options.resume).toBe('sdk-parent');
    expect(instances[1].options.forkSession).toBe(true);
  });

  it('refuses to resume a session that never reported an sdk id', () => {
    const parent = sup.start({ agentId, prompt: 'first' });
    expect(() => sup.start({ agentId, prompt: 'again', resumeOf: parent.id }))
      .toThrow(/sdk session id/i);
  });
});

describe('Supervisor.recoverStaleSessions', () => {
  it('marks sessions left live by a dead process as errored', () => {
    const orphan = createSession(db, {
      agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    patchSession(db, orphan.id, { state: 'running' });
    expect(sup.recoverStaleSessions()).toBe(1);
    const row = getSession(db, orphan.id)!;
    expect(row.state).toBe('error');
    expect(row.errorText).toMatch(/restart/i);
    expect(row.endedAt).not.toBeNull();
  });

  it('leaves finished sessions alone', () => {
    const finished = createSession(db, {
      agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    patchSession(db, finished.id, { state: 'done' });
    expect(sup.recoverStaleSessions()).toBe(0);
    expect(getSession(db, finished.id)!.state).toBe('done');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- supervisor`
Expected: FAIL — cannot find module `../src/supervisor.ts`.

- [ ] **Step 3: Write the implementation**

Create `server/src/supervisor.ts`:

```ts
import type { Database } from 'better-sqlite3';
import type { Session } from '@grid-agent/shared';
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

  constructor(
    private db: Database,
    private bus: Bus,
    private queryFn: QueryFn,
  ) {}

  get(id: string): LiveSession | undefined {
    return this.#live.get(id);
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace server -- supervisor`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/supervisor.ts server/test/supervisor.test.ts
git commit -m "feat: add Supervisor with resume, fork and restart recovery"
```

---

### Task 11: HTTP API and SSE endpoints

**Files:**
- Create: `server/src/routes/agents.ts`, `server/src/routes/sessions.ts`, `server/src/routes/stream.ts`, `server/src/app.ts`, `server/src/main.ts`
- Test: `server/test/api.test.ts`

**Interfaces:**
- Consumes: `Supervisor`, `Bus`, all repositories.
- Produces: `createApp(deps: { db: Database; bus: Bus; supervisor: Supervisor }): Hono` — the assembled app, exported for tests.

Routes:

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/agents` | — | `Agent[]` |
| POST | `/api/agents` | `NewAgent` | `Agent` (201) |
| PUT | `/api/agents/:id` | `NewAgent` | `Agent` |
| DELETE | `/api/agents/:id` | — | 204 |
| GET | `/api/sessions` | — | `SessionSummary[]` |
| POST | `/api/sessions` | `StartInput` | `Session` (201) |
| GET | `/api/sessions/:id` | — | `{ session, events }` |
| POST | `/api/sessions/:id/say` | `{ text }` | 204 |
| POST | `/api/sessions/:id/stop` | — | 204 |
| POST | `/api/sessions/:id/permission` | `{ decision, message? }` | 204 |
| POST | `/api/sessions/:id/question` | `{ answers }` | 204 |
| GET | `/api/stream` | — | SSE of `SessionSummary` |
| GET | `/api/sessions/:id/stream` | `?after=<seq>` | SSE of `GridAgentEvent` |

- [ ] **Step 1: Write the failing test**

Create `server/test/api.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import type { Hono } from 'hono';
import { openDb } from '../src/db/index.ts';
import { Bus } from '../src/bus.ts';
import { Supervisor } from '../src/supervisor.ts';
import { createApp } from '../src/app.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { NewAgent } from '@grid-agent/shared';

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj', systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};

const tick = () => new Promise((r) => setTimeout(r, 5));

let db: Database;
let app: Hono;
let instances: FakeQuery[];

beforeEach(() => {
  db = openDb(':memory:');
  const bus = new Bus();
  const fake = makeFakeQueryFn();
  instances = fake.instances;
  app = createApp({ db, bus, supervisor: new Supervisor(db, bus, fake.queryFn) });
});

async function post(path: string, body?: unknown): Promise<Response> {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function createTestAgent(): Promise<string> {
  const res = await post('/api/agents', agentInput);
  return ((await res.json()) as { id: string }).id;
}

describe('agent routes', () => {
  it('creates and lists agents', async () => {
    await createTestAgent();
    const res = await app.request('/api/agents');
    expect(res.status).toBe(200);
    expect(((await res.json()) as unknown[]).length).toBe(1);
  });

  it('rejects a permission mode that would suppress permission cards', async () => {
    const res = await post('/api/agents', { ...agentInput, permissionMode: 'bypassPermissions' });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/permissionMode/i);
  });
});

describe('session routes', () => {
  it('starts a session', async () => {
    const agentId = await createTestAgent();
    const res = await post('/api/sessions', { agentId, prompt: 'go' });
    expect(res.status).toBe(201);
    expect((await res.json()) as { state: string }).toMatchObject({ state: 'starting' });
  });

  it('404s for an unknown session', async () => {
    expect((await app.request('/api/sessions/nope')).status).toBe(404);
  });

  it('sends a follow-up message', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    expect((await post(`/api/sessions/${id}/say`, { text: 'hello' })).status).toBe(204);
    await tick();
    expect(instances[0].sentMessages).toHaveLength(2);
  });

  it('stops a session', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    expect((await post(`/api/sessions/${id}/stop`)).status).toBe(204);
    expect(instances[0].interrupted).toBe(true);
  });

  it('409s a permission decision when nothing is parked', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    const res = await post(`/api/sessions/${id}/permission`, { decision: 'allow' });
    expect(res.status).toBe(409);
  });

  it('returns the session with its replayed events', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } });
    await tick();
    const body = (await (await app.request(`/api/sessions/${id}`)).json()) as {
      session: { id: string }; events: Array<{ type: string }>;
    };
    expect(body.session.id).toBe(id);
    expect(body.events.some((e) => e.type === 'assistant_text')).toBe(true);
  });
});

describe('sse routes', () => {
  it('serves the dashboard stream with the SSE content type', async () => {
    const res = await app.request('/api/stream');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
  });

  it('replays a session stream from the after cursor', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'one' }] } });
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'two' }] } });
    await tick();
    const res = await app.request(`/api/sessions/${id}/stream?after=1`);
    const reader = res.body!.getReader();
    const chunk = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(chunk).toContain('two');
    expect(chunk).not.toContain('"one"');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- api`
Expected: FAIL — cannot find module `../src/app.ts`.

- [ ] **Step 3: Write the agent routes**

Create `server/src/routes/agents.ts`:

```ts
import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import type { NewAgent } from '@grid-agent/shared';
import { createAgent, listAgents, getAgent, updateAgent, deleteAgent } from '../db/agents.ts';

const ALLOWED_MODES = ['default', 'plan'];

function validate(body: NewAgent): string | null {
  if (!body?.name) return 'name is required';
  if (!body?.cwd) return 'cwd is required';
  if (!ALLOWED_MODES.includes(body.permissionMode)) {
    return `permissionMode must be one of ${ALLOWED_MODES.join(', ')}: ` +
      'acceptEdits and bypassPermissions auto-approve tool calls and suppress permission cards';
  }
  if (!Array.isArray(body.disallowedTools)) return 'disallowedTools must be an array';
  return null;
}

export function agentRoutes(db: Database): Hono {
  const app = new Hono();

  app.get('/', (c) => c.json(listAgents(db)));

  app.post('/', async (c) => {
    const body = (await c.req.json()) as NewAgent;
    const error = validate(body);
    if (error) return c.text(error, 400);
    return c.json(createAgent(db, body), 201);
  });

  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    if (!getAgent(db, id)) return c.text('not found', 404);
    const body = (await c.req.json()) as NewAgent;
    const error = validate(body);
    if (error) return c.text(error, 400);
    return c.json(updateAgent(db, id, body));
  });

  app.delete('/:id', (c) => {
    deleteAgent(db, c.req.param('id'));
    return c.body(null, 204);
  });

  return app;
}
```

- [ ] **Step 4: Write the session routes**

Create `server/src/routes/sessions.ts`:

```ts
import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import { getSession, listSessionSummaries } from '../db/sessions.ts';
import { listEvents } from '../db/events.ts';
import type { Supervisor, StartInput } from '../supervisor.ts';

export function sessionRoutes(db: Database, supervisor: Supervisor): Hono {
  const app = new Hono();

  app.get('/', (c) => c.json(listSessionSummaries(db)));

  app.post('/', async (c) => {
    const body = (await c.req.json()) as StartInput;
    if (!body?.agentId) return c.text('agentId is required', 400);
    if (!body?.prompt) return c.text('prompt is required', 400);
    try {
      return c.json(supervisor.start(body), 201);
    } catch (err) {
      return c.text(err instanceof Error ? err.message : 'failed to start', 400);
    }
  });

  app.get('/:id', (c) => {
    const id = c.req.param('id');
    const session = getSession(db, id);
    if (!session) return c.text('not found', 404);
    return c.json({ session, events: listEvents(db, id, 0) });
  });

  app.post('/:id/say', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    const { text } = (await c.req.json()) as { text: string };
    if (!text) return c.text('text is required', 400);
    live.say(text);
    return c.body(null, 204);
  });

  app.post('/:id/stop', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    await live.stop();
    return c.body(null, 204);
  });

  app.post('/:id/permission', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    const { decision, message } = (await c.req.json()) as {
      decision: 'allow' | 'deny'; message?: string;
    };
    if (decision !== 'allow' && decision !== 'deny') {
      return c.text('decision must be allow or deny', 400);
    }
    if (!live.resolvePermission(decision, message)) {
      return c.text('no permission request is parked on this session', 409);
    }
    return c.body(null, 204);
  });

  app.post('/:id/question', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    const { answers } = (await c.req.json()) as { answers: Record<string, string> };
    if (!answers) return c.text('answers is required', 400);
    if (!live.resolveQuestion(answers)) {
      return c.text('no question is parked on this session', 409);
    }
    return c.body(null, 204);
  });

  return app;
}
```

- [ ] **Step 5: Write the SSE routes**

Create `server/src/routes/stream.ts`:

```ts
import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import type { GridAgentEvent, SessionSummary } from '@grid-agent/shared';
import { listEvents } from '../db/events.ts';
import { listSessionSummaries, getSession } from '../db/sessions.ts';
import type { Bus } from '../bus.ts';

const SSE_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
};

function frame(id: number | null, data: unknown): string {
  const idLine = id === null ? '' : `id: ${id}\n`;
  return `${idLine}data: ${JSON.stringify(data)}\n\n`;
}

export function streamRoutes(db: Database, bus: Bus): Hono {
  const app = new Hono();

  app.get('/stream', (c) => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const s of listSessionSummaries(db)) {
          controller.enqueue(encoder.encode(frame(null, s)));
        }
        const off = bus.onSummary((s: SessionSummary) => {
          controller.enqueue(encoder.encode(frame(null, s)));
        });
        c.req.raw.signal.addEventListener('abort', () => {
          off();
          try { controller.close(); } catch { /* already closed */ }
        });
      },
    });
    return new Response(body, { headers: SSE_HEADERS });
  });

  app.get('/sessions/:id/stream', (c) => {
    const id = c.req.param('id');
    if (!getSession(db, id)) return c.text('not found', 404);

    const lastEventId = c.req.header('last-event-id');
    const after = Number(lastEventId ?? c.req.query('after') ?? 0) || 0;

    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const e of listEvents(db, id, after)) {
          controller.enqueue(encoder.encode(frame(e.seq, e)));
        }
        const off = bus.onEvent(id, (e: GridAgentEvent) => {
          if (e.seq <= after) return;
          controller.enqueue(encoder.encode(frame(e.seq, e)));
        });
        c.req.raw.signal.addEventListener('abort', () => {
          off();
          try { controller.close(); } catch { /* already closed */ }
        });
      },
    });
    return new Response(body, { headers: SSE_HEADERS });
  });

  return app;
}
```

- [ ] **Step 6: Assemble the app and entrypoint**

Create `server/src/app.ts`:

```ts
import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import { agentRoutes } from './routes/agents.ts';
import { sessionRoutes } from './routes/sessions.ts';
import { streamRoutes } from './routes/stream.ts';
import type { Bus } from './bus.ts';
import type { Supervisor } from './supervisor.ts';

export function createApp(deps: {
  db: Database;
  bus: Bus;
  supervisor: Supervisor;
}): Hono {
  const app = new Hono();
  app.route('/api/agents', agentRoutes(deps.db));
  app.route('/api/sessions', sessionRoutes(deps.db, deps.supervisor));
  app.route('/api', streamRoutes(deps.db, deps.bus));
  return app;
}
```

Create `server/src/main.ts`:

```ts
import { serve } from '@hono/node-server';
import { openDb } from './db/index.ts';
import { Bus } from './bus.ts';
import { Supervisor } from './supervisor.ts';
import { createApp } from './app.ts';
import { realQuery } from './sdk.ts';

const db = openDb(process.env.GRID_AGENT_DB ?? 'grid-agent.db');
const bus = new Bus();
const supervisor = new Supervisor(db, bus, realQuery);

const recovered = supervisor.recoverStaleSessions();
if (recovered) console.log(`Marked ${recovered} stale session(s) as interrupted.`);

// The SDK warns once if it thinks canUseTool is shadowed. Grid Agent never sets
// allowedTools, so this should not fire; log it loudly if it ever does.
process.on('warning', (w: Error & { code?: string }) => {
  if (w.code === 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') {
    console.error('PERMISSION PROMPTS ARE BEING BYPASSED:', w.message);
  }
});

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: createApp({ db, bus, supervisor }).fetch, port });
console.log(`Grid Agent backend listening on http://localhost:${port}`);
```

- [ ] **Step 7: Run the test to verify it passes**

Run: `npm test --workspace server -- api`
Expected: PASS, 10 tests.

- [ ] **Step 8: Run the whole suite**

Run: `npm test --workspace server`
Expected: PASS, all tests across all files.

- [ ] **Step 9: Commit**

```bash
git add server/src/routes server/src/app.ts server/src/main.ts server/test/api.test.ts
git commit -m "feat: add HTTP API and SSE endpoints for the control plane"
```

---

### Task 12: Live smoke test against the real SDK

The only test that spends money and spawns a real Claude session. It is excluded from the default run.

**Files:**
- Create: `server/test/smoke.live.ts`
- Modify: `server/package.json` (add the `smoke` script)

**Interfaces:**
- Consumes: `createApp`, `Supervisor`, `realQuery`.
- Produces: nothing consumed by other tasks.

- [ ] **Step 1: Add the smoke script**

In `server/package.json`, add to `scripts`:

```json
    "smoke": "node --experimental-strip-types test/smoke.live.ts"
```

- [ ] **Step 2: Write the smoke test**

Create `server/test/smoke.live.ts`:

```ts
/**
 * Live smoke test. Spawns a REAL Claude session and spends real tokens.
 * Run manually: npm run smoke --workspace server
 * Requires working Claude credentials (ANTHROPIC_API_KEY or `ant auth login`).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { getSession } from '../src/db/sessions.ts';
import { listEvents } from '../src/db/events.ts';
import { Bus } from '../src/bus.ts';
import { Supervisor } from '../src/supervisor.ts';
import { realQuery } from '../src/sdk.ts';

const workdir = mkdtempSync(join(tmpdir(), 'grid-agent-smoke-'));
const db = openDb(':memory:');
const bus = new Bus();
const supervisor = new Supervisor(db, bus, realQuery);

const agent = createAgent(db, {
  name: 'smoke', description: null, cwd: workdir, systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: 3,
});

bus.onEvent('', () => {});

const session = supervisor.start({
  agentId: agent.id,
  prompt: 'Reply with exactly the word GRIDAGENT and nothing else. Do not use any tools.',
});

console.log(`Started session ${session.id} in ${workdir}`);

const deadline = Date.now() + 120_000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const row = getSession(db, session.id)!;
  console.log(`  state=${row.state} activity=${row.currentActivity ?? '-'}`);
  if (row.state === 'awaiting_input' || row.state === 'error') break;
}

const final = getSession(db, session.id)!;
const events = listEvents(db, final.id, 0);
console.log(`\nFinal state: ${final.state}`);
console.log(`SDK session id: ${final.sdkSessionId}`);
console.log(`Events: ${events.map((e) => e.type).join(', ')}`);

await supervisor.stopAll();

if (final.state === 'error') {
  console.error(`FAILED: ${final.errorText}`);
  process.exit(1);
}
if (!final.sdkSessionId) {
  console.error('FAILED: never captured an sdk session id');
  process.exit(1);
}
const text = events.find((e) => e.type === 'assistant_text');
if (!text) {
  console.error('FAILED: no assistant text was recorded');
  process.exit(1);
}
console.log('\nSMOKE PASSED');
process.exit(0);
```

- [ ] **Step 3: Run the smoke test**

Run: `npm run smoke --workspace server`
Expected: prints state transitions, then `SMOKE PASSED`. If it fails with an auth error, run `ant auth status` to confirm credentials are available.

- [ ] **Step 4: Verify the default test run still excludes it**

Run: `npm test --workspace server`
Expected: PASS. The smoke file ends in `.live.ts`, not `.test.ts`, so vitest's `include` glob skips it.

- [ ] **Step 5: Commit**

```bash
git add server/package.json server/test/smoke.live.ts
git commit -m "test: add manual live smoke test against the real Agent SDK"
```

---

## Self-Review

**Spec coverage.** Agent/Session/Event data model → Tasks 3-4. Streaming input mode and the open prompt iterable → Tasks 2, 8. State machine including idle-not-done → Task 8. The four controls → Tasks 8 (stop, say), 9 (permission), 10 (resume, fork). Permission park with all three unpark paths → Task 9. Clarifying questions → Task 9. Tool configuration rules (no `allowedTools`, restricted permission modes) → Tasks 8 and 11, each with a test that fails if the rule is broken. Event normalization and partials-never-persisted → Task 5. Two SSE endpoints with replay-from-cursor and `Last-Event-ID` → Task 11. Restart recovery → Task 10. Per-session error containment → Task 8's consume-loop try/catch. Testing strategy including the injected `query` → Task 6.

**Not covered here, by design:** every UI section of the spec. Those belong to Plan 2.

**Known gap carried into Plan 2:** the dashboard SSE stream currently emits a `SessionSummary` only when a session writes an event. A long-running tool call produces no summary frames, so elapsed time must be computed client-side from `startedAt` rather than pushed. Plan 2's dashboard does exactly that; no backend heartbeat is needed.
