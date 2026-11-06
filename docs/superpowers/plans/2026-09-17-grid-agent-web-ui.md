# Grid Agent Web UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Next.js 15 operator interface for Grid Agent — a live multi-session dashboard with inline approve/deny, a structured session transcript with a follow-up composer, plus new-session and agent-management screens.

**Architecture:** `web/` is a pure client of the existing `server/` HTTP + SSE API. All server state arrives over two SSE streams (dashboard summaries, per-session events) held in Zustand stores; TanStack Query covers the request/response endpoints. One backend change is required first: the dashboard cannot render an actionable permission card from `SessionSummary` alone, so Task 1 adds the pending request to it.

**Tech Stack:** Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, Zustand, TanStack Query v5, Vitest + @testing-library/react + jsdom. Backend: Hono (existing).

**Spec:** `docs/superpowers/specs/2026-09-17-grid-agent-agent-monitoring-design.md`

**Predecessor:** `docs/superpowers/plans/2026-09-17-grid-agent-backend-control-plane.md` (complete — 22 commits, 100 tests)

## Global Constraints

- Node 24.5.0, npm 11.5.1. **Do not use pnpm** — it is not installed.
- Never weaken the permission path. The UI must never auto-approve, never batch-approve without an explicit per-request click, and must always display the full tool input before the operator decides.
- **`requestId` is mandatory** on `POST /sessions/:id/permission` and `/question`. A decision must be bound to the request the operator is looking at — resolving "whatever is parked" approves the wrong tool call when several are outstanding.
- `stream_event` is **live-only**: it never appears in a replay and its `seq` is meaningless. Clients key off `type === 'stream_event'`, never `seq`.
- Backend base URL comes from `NEXT_PUBLIC_GRID_AGENT_API`, defaulting to `http://localhost:8787`. Never hardcode it in a component.
- Every task ends with a commit. `npm test --workspace web` and `npm run typecheck --workspace web` must pass first. Task 1 additionally requires `npm test --workspace server`.

---

## Backend API contract (verified against the running code)

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/agents` | — | `Agent[]` |
| POST | `/api/agents` | `NewAgent` | `Agent` (201) · 400 on invalid `permissionMode` |
| PUT | `/api/agents/:id` | `NewAgent` | `Agent` · 404 |
| DELETE | `/api/agents/:id` | — | 204 · **409 if the agent has sessions** |
| GET | `/api/sessions` | — | `SessionSummary[]` |
| POST | `/api/sessions` | `{agentId, prompt, cwd?, resumeOf?, forkOf?}` | `Session` (201) · 400 |
| GET | `/api/sessions/:id` | — | `{session: Session, events: GridAgentEvent[]}` · 404 |
| POST | `/api/sessions/:id/say` | `{text}` | 204 · 400 · **409 ended** · 404 |
| POST | `/api/sessions/:id/stop` | — | 204 · 409 · 404 |
| POST | `/api/sessions/:id/permission` | `{requestId, decision:'allow'\|'deny', message?}` | 204 · 400 · **409 unknown/stale** |
| POST | `/api/sessions/:id/question` | `{requestId, answers}` | 204 · 400 · 409 |
| GET | `/api/stream` | — | SSE of `SessionSummary`, no `id:` line |
| GET | `/api/sessions/:id/stream?after=N` | — | SSE of `GridAgentEvent`; `id:` = `seq`, **except `stream_event` which has no `id:`** |

**Event payload shapes** (`GridAgentEvent.payload`), verified in `server/src/normalize.ts` and `server/src/live-session.ts`:

| `type` | payload |
|---|---|
| `assistant_text` | `{ text: string }` |
| `tool_use` | `{ toolUseId: string, toolName: string, input: Record<string, unknown> }` |
| `tool_result` | `{ toolUseId: string, isError: boolean, content: unknown }` |
| `permission_request` | `{ requestId: string, toolName: string, input: Record<string, unknown> }` |
| `permission_resolved` | `{ requestId, toolName, decision: 'allow'\|'deny', message: string, reason?: string }` |
| `question_request` | `{ requestId: string, questions: Question[] }` |
| `question_resolved` | `{ requestId, answers: Record<string,string> \| null, decision?: 'deny', reason?: string }` |
| `turn_result` | `{ subtype: string, result: unknown }` |
| `state` | `{ state: SessionState, errorText?: string \| null }` |
| `error` | `{ reason: string }` |
| `stream_event` | `{ event: unknown, parentToolUseId: string \| null }` |

`Question` is `{ question: string; header: string; options: {label: string; description: string}[]; multiSelect: boolean }`.

---

## File Structure

```
server/src/live-session.ts     MODIFIED  (Task 1) publishes pendingRequest
server/src/supervisor.ts       MODIFIED  (Task 1) exposes pendingRequestOf()
server/src/routes/sessions.ts  MODIFIED  (Task 1) enriches GET /api/sessions
server/src/app.ts              MODIFIED  (Task 1) CORS
shared/src/types.ts            MODIFIED  (Task 1) PendingRequest, SessionSummary

web/
  package.json, next.config.ts, tsconfig.json, vitest.config.ts, vitest.setup.ts
  src/app/layout.tsx              shell + providers
  src/app/globals.css             Tailwind v4 entry + theme tokens
  src/app/page.tsx                dashboard
  src/app/sessions/new/page.tsx   launch form
  src/app/sessions/[id]/page.tsx  session detail
  src/app/agents/page.tsx         agents CRUD
  src/lib/api.ts                  typed fetch client, one place that knows the base URL
  src/lib/format.ts               elapsed / cost / activity formatting
  src/lib/useDashboardStream.ts   /api/stream -> summaries by id
  src/lib/useSessionStream.ts     /api/sessions/:id/stream -> events + live delta text
  src/components/StateDot.tsx
  src/components/SessionCard.tsx
  src/components/PermissionCard.tsx
  src/components/QuestionCard.tsx
  src/components/ToolCallCard.tsx
  src/components/Transcript.tsx
  src/components/Composer.tsx
  src/components/AgentForm.tsx
```

---

### Task 1: Backend — expose the pending request, and enable CORS

The dashboard must show approve/deny **on the card**. `SessionSummary` carries no `requestId` and no tool input, so that is impossible today. Parks live in memory on `LiveSession`, so the summary must be enriched from the `Supervisor`, not from SQLite.

**Files:**
- Modify: `shared/src/types.ts`, `server/src/live-session.ts`, `server/src/supervisor.ts`, `server/src/routes/sessions.ts`, `server/src/app.ts`, `server/package.json`
- Test: `server/test/pending-request.test.ts`

**Interfaces:**
- Produces: `PendingRequest` and `SessionSummary.pendingRequest` in `@grid-agent/shared`; `LiveSession.pendingRequest: PendingRequest | null`; `Supervisor.pendingRequestOf(id: string): PendingRequest | null`.

- [ ] **Step 1: Write the failing test**

Create `server/test/pending-request.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { Bus } from '../src/bus.ts';
import { Supervisor } from '../src/supervisor.ts';
import { createApp } from '../src/app.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { NewAgent, SessionSummary } from '@grid-agent/shared';

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj', systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};
const tick = () => new Promise((r) => setTimeout(r, 5));

let db: Database; let bus: Bus; let sup: Supervisor; let instances: FakeQuery[];
let app: ReturnType<typeof createApp>; let agentId: string;

beforeEach(() => {
  db = openDb(':memory:');
  bus = new Bus();
  const fake = makeFakeQueryFn();
  instances = fake.instances;
  sup = new Supervisor(db, bus, fake.queryFn);
  app = createApp({ db, bus, supervisor: sup });
  agentId = createAgent(db, agentInput).id;
});

function park(i: number, toolName: string, input: Record<string, unknown>) {
  const fn = instances[i].options.canUseTool as (
    t: string, inp: Record<string, unknown>, o: { signal: AbortSignal },
  ) => Promise<unknown>;
  return fn(toolName, input, { signal: new AbortController().signal });
}

describe('pendingRequest on session summaries', () => {
  it('is null for a session with nothing parked', async () => {
    sup.start({ agentId, prompt: 'go' });
    await tick();
    const [s] = (await (await app.request('/api/sessions')).json()) as SessionSummary[];
    expect(s.pendingRequest).toBeNull();
  });

  it('carries the requestId, tool name and full input while parked', async () => {
    sup.start({ agentId, prompt: 'go' });
    await tick();
    void park(0, 'Bash', { command: 'rm -rf build/' });
    await tick();
    const [s] = (await (await app.request('/api/sessions')).json()) as SessionSummary[];
    expect(s.state).toBe('awaiting_permission');
    expect(s.pendingRequest).toMatchObject({
      kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf build/' },
    });
    expect(typeof s.pendingRequest!.requestId).toBe('string');
  });

  it('marks an AskUserQuestion park as kind question and carries the questions', async () => {
    sup.start({ agentId, prompt: 'go' });
    await tick();
    const questions = [{
      question: 'Which runner?', header: 'Runner',
      options: [{ label: 'vitest', description: 'fast' }], multiSelect: false,
    }];
    void park(0, 'AskUserQuestion', { questions });
    await tick();
    const [s] = (await (await app.request('/api/sessions')).json()) as SessionSummary[];
    expect(s.pendingRequest).toMatchObject({ kind: 'question', questions });
  });

  it('publishes the pending request on the summary bus as soon as it parks', async () => {
    const seen: (SessionSummary['pendingRequest'])[] = [];
    bus.onSummary((s) => seen.push(s.pendingRequest));
    sup.start({ agentId, prompt: 'go' });
    await tick();
    void park(0, 'Bash', { command: 'ls' });
    await tick();
    expect(seen.some((p) => p?.kind === 'permission')).toBe(true);
  });

  it('clears once the operator decides', async () => {
    const s0 = sup.start({ agentId, prompt: 'go' });
    await tick();
    void park(0, 'Bash', { command: 'ls' });
    await tick();
    const before = (await (await app.request('/api/sessions')).json()) as SessionSummary[];
    const requestId = before[0].pendingRequest!.requestId;
    await app.request(`/api/sessions/${s0.id}/permission`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId, decision: 'allow' }),
    });
    await tick();
    const after = (await (await app.request('/api/sessions')).json()) as SessionSummary[];
    expect(after[0].pendingRequest).toBeNull();
  });

  it('serves CORS headers so the Next dev server can read the API', async () => {
    const res = await app.request('/api/agents', {
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace server -- pending-request`
Expected: FAIL — `pendingRequest` is undefined, and no CORS header.

- [ ] **Step 3: Add the shared types**

In `shared/src/types.ts`, add above `SessionSummary`:

```ts
export interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

/**
 * A tool call or clarifying question currently parked awaiting the operator.
 * Lives in memory on the LiveSession, so it is attached to summaries by the
 * Supervisor rather than read from SQLite.
 */
export interface PendingRequest {
  requestId: string;
  kind: 'permission' | 'question';
  toolName: string;
  input: Record<string, unknown>;
  questions: Question[] | null;
  since: number;
}
```

Then add to the `SessionSummary` interface:

```ts
  pendingRequest: PendingRequest | null;
```

- [ ] **Step 4: Expose the park from LiveSession**

In `server/src/live-session.ts`, add a public getter (place it next to the existing `ended` getter). It reports the oldest outstanding park, permission-first, matching `#syncParkState`'s precedence so the card and the state agree:

```ts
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
    };
  }
```

Add `since: number` to the `Park` interface and set it to `Date.now()` where the park is constructed. Import `PendingRequest` and `Question` as types from `@grid-agent/shared`.

In `#publishSummary`, add `pendingRequest: this.pendingRequest,` to the object it builds.

- [ ] **Step 5: Expose it from the Supervisor and enrich the list route**

In `server/src/supervisor.ts`:

```ts
  /** Null when the session is not live or has nothing parked. */
  pendingRequestOf(id: string): PendingRequest | null {
    return this.#live.get(id)?.pendingRequest ?? null;
  }
```

In `server/src/routes/sessions.ts`, replace the list handler so DB summaries are enriched from memory:

```ts
  app.get('/', (c) =>
    c.json(
      listSessionSummaries(db).map((s) => ({
        ...s,
        pendingRequest: supervisor.pendingRequestOf(s.id),
      })),
    ),
  );
```

In `server/src/db/sessions.ts`, have `listSessionSummaries` set `pendingRequest: null` on each row it builds, so the DB layer returns a complete `SessionSummary` and the route only overrides it.

- [ ] **Step 6: Enable CORS**

In `server/src/app.ts`:

```ts
import { cors } from 'hono/cors';
```

and as the first thing in `createApp`, before the routes are mounted:

```ts
  // The Next dev server runs on :3000 and the API on :8787. Local single-user
  // tool: allow the loopback dev origins, nothing else.
  app.use('/api/*', cors({
    origin: ['http://localhost:3000', 'http://127.0.0.1:3000'],
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['content-type', 'last-event-id'],
  }));
```

`hono/cors` ships with Hono; no new dependency.

- [ ] **Step 7: Run the tests**

Run: `npm test --workspace server`
Expected: PASS — 100 existing tests plus 6 new ones (106).

- [ ] **Step 8: Commit**

```bash
git add shared/src/types.ts server/src/ server/test/pending-request.test.ts
git commit -m "feat: expose the parked request on session summaries and enable CORS"
```

---

### Task 2: Web scaffold and the typed API client

**Files:**
- Create: `web/package.json`, `web/next.config.ts`, `web/tsconfig.json`, `web/vitest.config.ts`, `web/vitest.setup.ts`, `web/src/app/globals.css`, `web/src/app/layout.tsx`, `web/src/lib/api.ts`
- Modify: root `package.json` (workspaces + scripts)
- Test: `web/test/api.test.ts`

**Interfaces:**
- Consumes: all `@grid-agent/shared` types.
- Produces: from `api.ts` — `API_BASE: string`, `ApiError` (with `.status`), and `api` with methods `listAgents()`, `createAgent(input)`, `updateAgent(id, input)`, `deleteAgent(id)`, `listSessions()`, `getSession(id)`, `startSession(input)`, `say(id, text)`, `stop(id)`, `decidePermission(id, requestId, decision, message?)`, `answerQuestion(id, requestId, answers)`.

- [ ] **Step 1: Add the workspace**

Root `package.json` — set `"workspaces": ["shared", "server", "web"]` and replace `scripts` with:

```json
  "scripts": {
    "dev": "npm run dev --workspace server & npm run dev --workspace web",
    "dev:server": "npm run dev --workspace server",
    "dev:web": "npm run dev --workspace web",
    "test": "npm test --workspace server && npm test --workspace web"
  }
```

Create `web/package.json`:

```json
{
  "name": "@grid-agent/web",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "next dev -p 3000",
    "build": "next build",
    "start": "next start -p 3000",
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@grid-agent/shared": "*",
    "@tanstack/react-query": "^5.59.0",
    "next": "^15.1.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "zustand": "^5.0.0"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "^4.0.0",
    "@testing-library/jest-dom": "^6.6.0",
    "@testing-library/react": "^16.1.0",
    "@testing-library/user-event": "^14.5.0",
    "@types/node": "^24.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "jsdom": "^25.0.0",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.6.0",
    "vitest": "^3.0.0"
  }
}
```

Create `web/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["dom", "dom.iterable", "ES2023"],
    "jsx": "preserve",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "allowJs": true,
    "incremental": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./src/*"] }
  },
  "include": ["next-env.d.ts", "src", "test", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

Create `web/next.config.ts`:

```ts
import type { NextConfig } from 'next';

const config: NextConfig = { reactStrictMode: true };

export default config;
```

Create `web/postcss.config.mjs`:

```js
export default { plugins: { '@tailwindcss/postcss': {} } };
```

Create `web/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['test/**/*.test.{ts,tsx}'],
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
});
```

Create `web/vitest.setup.ts`:

```ts
import '@testing-library/jest-dom/vitest';
```

- [ ] **Step 2: Write the failing test**

Create `web/test/api.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, ApiError, API_BASE } from '@/lib/api';

const fetchMock = vi.fn();
beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset(); });
afterEach(() => { vi.unstubAllGlobals(); });

function ok(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  }));
}

describe('api client', () => {
  it('defaults the base url to the local backend', () => {
    expect(API_BASE).toBe('http://localhost:8787');
  });

  it('lists sessions from the right url', async () => {
    fetchMock.mockReturnValue(ok([]));
    await api.listSessions();
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8787/api/sessions');
  });

  it('sends a permission decision with its requestId', async () => {
    fetchMock.mockReturnValue(Promise.resolve(new Response(null, { status: 204 })));
    await api.decidePermission('s1', 'req-9', 'allow');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:8787/api/sessions/s1/permission');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      requestId: 'req-9', decision: 'allow', message: undefined,
    });
  });

  it('throws ApiError carrying the status and the server text', async () => {
    fetchMock.mockReturnValue(Promise.resolve(
      new Response('session has already ended', { status: 409 }),
    ));
    await expect(api.say('s1', 'hi')).rejects.toMatchObject({
      status: 409, message: 'session has already ended',
    });
    await expect(api.say('s1', 'hi')).rejects.toBeInstanceOf(ApiError);
  });

  it('returns undefined for a 204 rather than trying to parse json', async () => {
    fetchMock.mockReturnValue(Promise.resolve(new Response(null, { status: 204 })));
    await expect(api.stop('s1')).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm install && npm test --workspace web -- api`
Expected: FAIL — cannot resolve `@/lib/api`.

- [ ] **Step 4: Write the API client**

Create `web/src/lib/api.ts`:

```ts
import type {
  Agent, NewAgent, GridAgentEvent, Session, SessionSummary,
} from '@grid-agent/shared';

export const API_BASE =
  process.env.NEXT_PUBLIC_GRID_AGENT_API ?? 'http://localhost:8787';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) throw new ApiError(res.status, (await res.text()) || res.statusText);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const post = (path: string, body: unknown) =>
  request<void>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  listAgents: () => request<Agent[]>('/api/agents'),
  createAgent: (input: NewAgent) =>
    request<Agent>('/api/agents', { method: 'POST', body: JSON.stringify(input) }),
  updateAgent: (id: string, input: NewAgent) =>
    request<Agent>(`/api/agents/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  deleteAgent: (id: string) =>
    request<void>(`/api/agents/${id}`, { method: 'DELETE' }),

  listSessions: () => request<SessionSummary[]>('/api/sessions'),
  getSession: (id: string) =>
    request<{ session: Session; events: GridAgentEvent[] }>(`/api/sessions/${id}`),
  startSession: (input: {
    agentId: string; prompt: string; cwd?: string; resumeOf?: string; forkOf?: string;
  }) => request<Session>('/api/sessions', { method: 'POST', body: JSON.stringify(input) }),

  say: (id: string, text: string) => post(`/api/sessions/${id}/say`, { text }),
  stop: (id: string) => request<void>(`/api/sessions/${id}/stop`, { method: 'POST' }),
  decidePermission: (
    id: string, requestId: string, decision: 'allow' | 'deny', message?: string,
  ) => post(`/api/sessions/${id}/permission`, { requestId, decision, message }),
  answerQuestion: (id: string, requestId: string, answers: Record<string, string>) =>
    post(`/api/sessions/${id}/question`, { requestId, answers }),
};
```

- [ ] **Step 5: Write the app shell**

Create `web/src/app/globals.css`:

```css
@import "tailwindcss";

@theme {
  --color-bg: #0b0d10;
  --color-panel: #14171c;
  --color-border: #232830;
  --color-text: #e6e9ee;
  --color-muted: #8b94a3;
  --color-accent: #6ea8fe;
  --color-run: #4ade80;
  --color-wait: #fbbf24;
  --color-err: #f87171;
}

body {
  background: var(--color-bg);
  color: var(--color-text);
  font-family: ui-sans-serif, system-ui, sans-serif;
}
```

Create `web/src/app/layout.tsx`:

```tsx
import type { ReactNode } from 'react';
import Link from 'next/link';
import './globals.css';
import { Providers } from './providers';

export const metadata = { title: 'Grid Agent', description: 'Agent session control room' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <header className="flex items-center gap-4 border-b border-[var(--color-border)] px-6 py-3">
            <Link href="/" className="font-semibold tracking-tight">grid-agent</Link>
            <nav className="flex gap-4 text-sm text-[var(--color-muted)]">
              <Link href="/">Dashboard</Link>
              <Link href="/agents">Agents</Link>
            </nav>
            <Link
              href="/sessions/new"
              className="ml-auto rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-black"
            >
              + New session
            </Link>
          </header>
          <main className="px-6 py-5">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
```

Create `web/src/app/providers.tsx`:

```tsx
'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
  }));
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
```

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test --workspace web -- api` then `npm run typecheck --workspace web`
Expected: PASS, 5 tests; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add package.json web/
git commit -m "feat: scaffold the Next.js web workspace and typed API client"
```

---

### Task 3: Formatting helpers and StateDot

**Files:**
- Create: `web/src/lib/format.ts`, `web/src/components/StateDot.tsx`
- Test: `web/test/format.test.ts`

**Interfaces:**
- Produces: `formatElapsed(fromMs: number, nowMs?: number): string`, `formatCost(usd: number): string`, `stateLabel(s: SessionState): string`, `stateGroup(s: SessionState): 'attention' | 'running' | 'idle' | 'done'`, `<StateDot state={...} />`.

- [ ] **Step 1: Write the failing test**

Create `web/test/format.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { formatElapsed, formatCost, stateLabel, stateGroup } from '@/lib/format';

describe('formatElapsed', () => {
  it('renders mm:ss under an hour', () => {
    expect(formatElapsed(0, 158_000)).toBe('02:38');
  });
  it('renders h:mm:ss at or past an hour', () => {
    expect(formatElapsed(0, 3_723_000)).toBe('1:02:03');
  });
  it('clamps a future start to zero rather than showing negatives', () => {
    expect(formatElapsed(5_000, 0)).toBe('00:00');
  });
});

describe('formatCost', () => {
  it('shows cents to four places for small amounts', () => {
    expect(formatCost(0.0423)).toBe('$0.0423');
  });
  it('shows two places past a dollar', () => {
    expect(formatCost(1.8712)).toBe('$1.87');
  });
  it('renders zero as a dash so idle cards stay quiet', () => {
    expect(formatCost(0)).toBe('—');
  });
});

describe('state grouping', () => {
  it('puts the states needing a human first', () => {
    expect(stateGroup('awaiting_permission')).toBe('attention');
    expect(stateGroup('running')).toBe('running');
    expect(stateGroup('awaiting_input')).toBe('idle');
    expect(stateGroup('done')).toBe('done');
    expect(stateGroup('error')).toBe('done');
  });
  it('labels states for humans', () => {
    expect(stateLabel('awaiting_permission')).toBe('needs you');
    expect(stateLabel('awaiting_input')).toBe('waiting for your message');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- format`
Expected: FAIL — cannot resolve `@/lib/format`.

- [ ] **Step 3: Write the implementation**

Create `web/src/lib/format.ts`:

```ts
import type { SessionState } from '@grid-agent/shared';

export function formatElapsed(fromMs: number, nowMs: number = Date.now()): string {
  const total = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatCost(usd: number): string {
  if (!usd) return '—';
  return usd < 1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

const LABELS: Record<SessionState, string> = {
  starting: 'starting',
  running: 'running',
  awaiting_permission: 'needs you',
  awaiting_input: 'waiting for your message',
  stopping: 'stopping',
  done: 'done',
  error: 'error',
};

export function stateLabel(s: SessionState): string {
  return LABELS[s];
}

export type StateGroup = 'attention' | 'running' | 'idle' | 'done';

export function stateGroup(s: SessionState): StateGroup {
  if (s === 'awaiting_permission') return 'attention';
  if (s === 'running' || s === 'starting' || s === 'stopping') return 'running';
  if (s === 'awaiting_input') return 'idle';
  return 'done';
}

export const GROUP_ORDER: StateGroup[] = ['attention', 'running', 'idle', 'done'];

export const GROUP_TITLE: Record<StateGroup, string> = {
  attention: 'Needs you',
  running: 'Running',
  idle: 'Idle',
  done: 'Finished',
};
```

Create `web/src/components/StateDot.tsx`:

```tsx
import type { SessionState } from '@grid-agent/shared';
import { stateGroup } from '@/lib/format';

const COLOR = {
  attention: 'var(--color-wait)',
  running: 'var(--color-run)',
  idle: 'var(--color-muted)',
  done: 'var(--color-border)',
} as const;

export function StateDot({ state }: { state: SessionState }) {
  const group = stateGroup(state);
  return (
    <span
      aria-label={state}
      className="inline-block h-2 w-2 shrink-0 rounded-full"
      style={{ background: state === 'error' ? 'var(--color-err)' : COLOR[group] }}
    />
  );
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace web -- format`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/format.ts web/src/components/StateDot.tsx web/test/format.test.ts
git commit -m "feat: add formatting helpers and the session state indicator"
```

---

### Task 4: The dashboard SSE hook

**Files:**
- Create: `web/src/lib/useDashboardStream.ts`
- Test: `web/test/useDashboardStream.test.tsx`

**Interfaces:**
- Consumes: `API_BASE`, `SessionSummary`.
- Produces: `useDashboardStream(): { summaries: SessionSummary[]; connected: boolean }`, and `applySummary(map, s)` exported for testing.

- [ ] **Step 1: Write the failing test**

Create `web/test/useDashboardStream.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useDashboardStream } from '@/lib/useDashboardStream';
import type { SessionSummary } from '@grid-agent/shared';

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
  emit(data: unknown) { this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) })); }
}

function summary(over: Partial<SessionSummary>): SessionSummary {
  return {
    id: 's1', agentId: 'a1', agentName: 'test-fixer', state: 'running',
    currentActivity: null, turns: 0, costUsd: 0, startedAt: 0, endedAt: null,
    origin: 'new', parentSessionId: null, pendingRequest: null, ...over,
  };
}

beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); });
afterEach(() => { vi.unstubAllGlobals(); FakeEventSource.last = null; });

describe('useDashboardStream', () => {
  it('connects to the dashboard stream', () => {
    renderHook(() => useDashboardStream());
    expect(FakeEventSource.last!.url).toContain('/api/stream');
  });

  it('collects summaries', async () => {
    const { result } = renderHook(() => useDashboardStream());
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1' })); });
    await waitFor(() => expect(result.current.summaries).toHaveLength(1));
  });

  it('replaces a summary by id rather than appending a duplicate', async () => {
    const { result } = renderHook(() => useDashboardStream());
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1', turns: 1 })); });
    act(() => { FakeEventSource.last!.emit(summary({ id: 's1', turns: 5 })); });
    await waitFor(() => {
      expect(result.current.summaries).toHaveLength(1);
      expect(result.current.summaries[0].turns).toBe(5);
    });
  });

  it('closes the stream on unmount so reconnects do not pile up', () => {
    const { unmount } = renderHook(() => useDashboardStream());
    const es = FakeEventSource.last!;
    unmount();
    expect(es.closed).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- useDashboardStream`
Expected: FAIL — cannot resolve `@/lib/useDashboardStream`.

- [ ] **Step 3: Write the implementation**

Create `web/src/lib/useDashboardStream.ts`:

```ts
'use client';

import { useEffect, useState } from 'react';
import type { SessionSummary } from '@grid-agent/shared';
import { API_BASE } from './api';

export function applySummary(
  prev: Map<string, SessionSummary>, s: SessionSummary,
): Map<string, SessionSummary> {
  const next = new Map(prev);
  next.set(s.id, s);
  return next;
}

/**
 * The backend pushes a SessionSummary whenever a session changes. It never
 * pushes on a timer, so elapsed time is computed client-side from startedAt.
 */
export function useDashboardStream(): {
  summaries: SessionSummary[];
  connected: boolean;
} {
  const [byId, setById] = useState<Map<string, SessionSummary>>(new Map());
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const es = new EventSource(`${API_BASE}/api/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const s = JSON.parse(e.data) as SessionSummary;
      setById((prev) => applySummary(prev, s));
    };
    return () => es.close();
  }, []);

  return { summaries: [...byId.values()], connected };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace web -- useDashboardStream`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/useDashboardStream.ts web/test/useDashboardStream.test.tsx
git commit -m "feat: add the dashboard SSE hook"
```

---

### Task 5: Permission and question cards

The single most safety-relevant components in the product. They render the full tool input and bind every decision to a `requestId`.

**Files:**
- Create: `web/src/components/PermissionCard.tsx`, `web/src/components/QuestionCard.tsx`
- Test: `web/test/PermissionCard.test.tsx`

**Interfaces:**
- Consumes: `PendingRequest`, `Question` from `@grid-agent/shared`.
- Produces: `<PermissionCard request={PendingRequest} onDecide={(requestId, decision, message?) => void} busy?={boolean} />` and `<QuestionCard request={PendingRequest} onAnswer={(requestId, answers) => void} busy?={boolean} />`.

- [ ] **Step 1: Write the failing test**

Create `web/test/PermissionCard.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PermissionCard } from '@/components/PermissionCard';
import type { PendingRequest } from '@grid-agent/shared';

const req: PendingRequest = {
  requestId: 'req-7', kind: 'permission', toolName: 'Bash',
  input: { command: 'rm -rf build/', description: 'Remove stale artifacts' },
  questions: null, since: 0,
};

describe('PermissionCard', () => {
  it('shows the tool name and the full command, never a summary', () => {
    render(<PermissionCard request={req} onDecide={vi.fn()} />);
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText(/rm -rf build\//)).toBeInTheDocument();
  });

  it('renders every input field so nothing is hidden before a decision', () => {
    render(<PermissionCard request={req} onDecide={vi.fn()} />);
    expect(screen.getByText(/Remove stale artifacts/)).toBeInTheDocument();
  });

  it('passes the requestId when approving', async () => {
    const onDecide = vi.fn();
    render(<PermissionCard request={req} onDecide={onDecide} />);
    await userEvent.click(screen.getByRole('button', { name: /approve/i }));
    expect(onDecide).toHaveBeenCalledWith('req-7', 'allow', undefined);
  });

  it('passes the requestId and the typed reason when denying', async () => {
    const onDecide = vi.fn();
    render(<PermissionCard request={req} onDecide={onDecide} />);
    await userEvent.type(screen.getByPlaceholderText(/reason/i), 'use the clean script');
    await userEvent.click(screen.getByRole('button', { name: /deny/i }));
    expect(onDecide).toHaveBeenCalledWith('req-7', 'deny', 'use the clean script');
  });

  it('disables both buttons while a decision is in flight', () => {
    render(<PermissionCard request={req} onDecide={vi.fn()} busy />);
    expect(screen.getByRole('button', { name: /approve/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /deny/i })).toBeDisabled();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- PermissionCard`
Expected: FAIL — cannot resolve `@/components/PermissionCard`.

- [ ] **Step 3: Write PermissionCard**

Create `web/src/components/PermissionCard.tsx`:

```tsx
'use client';

import { useState } from 'react';
import type { PendingRequest } from '@grid-agent/shared';

/** Bash reads better as a command line; everything else as labelled fields. */
function InputView({ input }: { input: Record<string, unknown> }) {
  const command = typeof input.command === 'string' ? input.command : null;
  const rest = Object.entries(input).filter(([k]) => k !== 'command');
  return (
    <div className="space-y-2">
      {command !== null && (
        <pre className="overflow-x-auto rounded bg-black/40 p-3 font-mono text-sm">
          <code>$ {command}</code>
        </pre>
      )}
      {rest.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono text-xs text-[var(--color-muted)]">
          {rest.map(([k, v]) => (
            <div key={k} className="contents">
              <dt>{k}:</dt>
              <dd className="break-all text-[var(--color-text)]">
                {typeof v === 'string' ? v : JSON.stringify(v)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function PermissionCard({
  request, onDecide, busy = false,
}: {
  request: PendingRequest;
  onDecide: (requestId: string, decision: 'allow' | 'deny', message?: string) => void;
  busy?: boolean;
}) {
  const [reason, setReason] = useState('');
  return (
    <section className="rounded-lg border border-[var(--color-wait)] bg-[var(--color-panel)] p-4">
      <header className="mb-3 flex items-center gap-2 text-sm">
        <span className="font-semibold text-[var(--color-wait)]">Permission requested</span>
        <span className="ml-auto font-mono text-xs text-[var(--color-muted)]">
          {request.toolName}
        </span>
      </header>

      <InputView input={request.input} />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request.requestId, 'allow', undefined)}
          className="rounded bg-[var(--color-run)] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
        >
          ✓ Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onDecide(request.requestId, 'deny', reason || undefined)}
          className="rounded bg-[var(--color-err)] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
        >
          ✕ Deny
        </button>
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="reason sent back to the agent (optional)"
          className="min-w-48 flex-1 rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm"
        />
      </div>
    </section>
  );
}
```

- [ ] **Step 4: Write QuestionCard**

Create `web/src/components/QuestionCard.tsx`:

```tsx
'use client';

import { useState } from 'react';
import type { PendingRequest } from '@grid-agent/shared';

export function QuestionCard({
  request, onAnswer, busy = false,
}: {
  request: PendingRequest;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
  busy?: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = request.questions ?? [];
  const complete = questions.every((q) => answers[q.question]);

  return (
    <section className="rounded-lg border border-[var(--color-accent)] bg-[var(--color-panel)] p-4">
      <header className="mb-3 text-sm font-semibold text-[var(--color-accent)]">
        Claude has a question
      </header>

      <div className="space-y-4">
        {questions.map((q) => (
          <fieldset key={q.question}>
            <legend className="mb-2 text-sm">{q.question}</legend>
            <div className="flex flex-wrap gap-2">
              {q.options.map((o) => {
                const selected = answers[q.question] === o.label;
                return (
                  <button
                    key={o.label}
                    type="button"
                    onClick={() => setAnswers((a) => ({ ...a, [q.question]: o.label }))}
                    title={o.description}
                    className={`rounded border px-3 py-1.5 text-sm ${
                      selected
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-black'
                        : 'border-[var(--color-border)]'
                    }`}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>

      <button
        type="button"
        disabled={busy || !complete}
        onClick={() => onAnswer(request.requestId, answers)}
        className="mt-4 rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
      >
        Send answer
      </button>
    </section>
  );
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace web -- PermissionCard`
Expected: PASS, 5 tests.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/PermissionCard.tsx web/src/components/QuestionCard.tsx web/test/PermissionCard.test.tsx
git commit -m "feat: add permission and question cards bound to requestId"
```

---

### Task 6: The dashboard

**Files:**
- Create: `web/src/components/SessionCard.tsx`, `web/src/app/page.tsx`
- Test: `web/test/SessionCard.test.tsx`

**Interfaces:**
- Consumes: `useDashboardStream`, `StateDot`, `PermissionCard`, `QuestionCard`, `format` helpers, `api`.
- Produces: `<SessionCard summary={SessionSummary} onDecide={...} onAnswer={...} busy?={boolean} />`.

- [ ] **Step 1: Write the failing test**

Create `web/test/SessionCard.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SessionCard } from '@/components/SessionCard';
import type { SessionSummary } from '@grid-agent/shared';

function summary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1', agentId: 'a1', agentName: 'test-fixer', state: 'running',
    currentActivity: 'Bash: npm test', turns: 14, costUsd: 0.42,
    startedAt: Date.now() - 158_000, endedAt: null, origin: 'new',
    parentSessionId: null, pendingRequest: null, ...over,
  };
}

describe('SessionCard', () => {
  it('shows agent, activity, turns and cost', () => {
    render(<SessionCard summary={summary()} onDecide={vi.fn()} onAnswer={vi.fn()} />);
    expect(screen.getByText('test-fixer')).toBeInTheDocument();
    expect(screen.getByText('Bash: npm test')).toBeInTheDocument();
    expect(screen.getByText(/14 turns/)).toBeInTheDocument();
    expect(screen.getByText('$0.4200')).toBeInTheDocument();
  });

  it('renders approve/deny inline when a permission is parked', () => {
    render(
      <SessionCard
        summary={summary({
          state: 'awaiting_permission',
          pendingRequest: {
            requestId: 'r1', kind: 'permission', toolName: 'Bash',
            input: { command: 'rm -rf build/' }, questions: null, since: 0,
          },
        })}
        onDecide={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
    expect(screen.getByText(/rm -rf build\//)).toBeInTheDocument();
  });

  it('renders a question card instead when the park is a question', () => {
    render(
      <SessionCard
        summary={summary({
          state: 'awaiting_input',
          pendingRequest: {
            requestId: 'r2', kind: 'question', toolName: 'AskUserQuestion', input: {},
            questions: [{
              question: 'Which runner?', header: 'Runner',
              options: [{ label: 'vitest', description: 'fast' }], multiSelect: false,
            }],
            since: 0,
          },
        })}
        onDecide={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByText('Which runner?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve/i })).not.toBeInTheDocument();
  });

  it('marks a forked session with its parent', () => {
    render(
      <SessionCard
        summary={summary({ origin: 'forked', parentSessionId: 'sPARENT' })}
        onDecide={vi.fn()}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByText(/forked/i)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- SessionCard`
Expected: FAIL — cannot resolve `@/components/SessionCard`.

- [ ] **Step 3: Write SessionCard**

Create `web/src/components/SessionCard.tsx`:

```tsx
'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { SessionSummary } from '@grid-agent/shared';
import { StateDot } from './StateDot';
import { PermissionCard } from './PermissionCard';
import { QuestionCard } from './QuestionCard';
import { formatCost, formatElapsed, stateLabel } from '@/lib/format';

export function SessionCard({
  summary, onDecide, onAnswer, busy = false,
}: {
  summary: SessionSummary;
  onDecide: (requestId: string, decision: 'allow' | 'deny', message?: string) => void;
  onAnswer: (requestId: string, answers: Record<string, string>) => void;
  busy?: boolean;
}) {
  // The backend only pushes on change, so the clock ticks client-side.
  const [, tick] = useState(0);
  const live = summary.endedAt === null;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live]);

  const pending = summary.pendingRequest;

  return (
    <article className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-4">
      <header className="flex items-center gap-2">
        <StateDot state={summary.state} />
        <Link href={`/sessions/${summary.id}`} className="font-medium hover:underline">
          {summary.agentName}
        </Link>
        {summary.origin !== 'new' && (
          <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--color-muted)]">
            {summary.origin}
          </span>
        )}
        <span className="ml-auto font-mono text-xs text-[var(--color-muted)]">
          {summary.id.slice(-4)}
        </span>
      </header>

      <p className="mt-2 truncate text-sm text-[var(--color-muted)]">
        {summary.currentActivity ?? stateLabel(summary.state)}
      </p>

      <p className="mt-1 font-mono text-xs text-[var(--color-muted)]">
        {formatElapsed(summary.startedAt, summary.endedAt ?? undefined)}
        {' · '}{summary.turns} turns{' · '}{formatCost(summary.costUsd)}
      </p>

      {pending?.kind === 'permission' && (
        <div className="mt-3">
          <PermissionCard request={pending} onDecide={onDecide} busy={busy} />
        </div>
      )}
      {pending?.kind === 'question' && (
        <div className="mt-3">
          <QuestionCard request={pending} onAnswer={onAnswer} busy={busy} />
        </div>
      )}
    </article>
  );
}
```

- [ ] **Step 4: Write the dashboard page**

Create `web/src/app/page.tsx`:

```tsx
'use client';

import { useMemo, useState } from 'react';
import { useDashboardStream } from '@/lib/useDashboardStream';
import { SessionCard } from '@/components/SessionCard';
import { GROUP_ORDER, GROUP_TITLE, stateGroup, type StateGroup } from '@/lib/format';
import { api, ApiError } from '@/lib/api';

export default function DashboardPage() {
  const { summaries, connected } = useDashboardStream();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const m = new Map<StateGroup, typeof summaries>();
    for (const g of GROUP_ORDER) m.set(g, []);
    for (const s of summaries) m.get(stateGroup(s.state))!.push(s);
    for (const list of m.values()) list.sort((a, b) => b.startedAt - a.startedAt);
    return m;
  }, [summaries]);

  async function run(sessionId: string, fn: () => Promise<void>) {
    setBusy(sessionId);
    setError(null);
    try {
      await fn();
    } catch (e) {
      // 409 means the park was already settled — an abort, a stop, or a second click.
      setError(e instanceof ApiError && e.status === 409
        ? 'That request was already resolved.'
        : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-8">
      {!connected && (
        <p className="rounded border border-[var(--color-err)] px-3 py-2 text-sm">
          Not connected to the backend. Is <code>npm run dev:server</code> running?
        </p>
      )}
      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      {GROUP_ORDER.map((group) => {
        const list = grouped.get(group)!;
        if (!list.length) return null;
        return (
          <section key={group}>
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
              {GROUP_TITLE[group]} ({list.length})
            </h2>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {list.map((s) => (
                <SessionCard
                  key={s.id}
                  summary={s}
                  busy={busy === s.id}
                  onDecide={(requestId, decision, message) =>
                    run(s.id, () => api.decidePermission(s.id, requestId, decision, message))}
                  onAnswer={(requestId, answers) =>
                    run(s.id, () => api.answerQuestion(s.id, requestId, answers))}
                />
              ))}
            </div>
          </section>
        );
      })}

      {summaries.length === 0 && connected && (
        <p className="text-sm text-[var(--color-muted)]">
          No sessions yet. Start one with <strong>+ New session</strong>.
        </p>
      )}
    </div>
  );
}
```

- [ ] **Step 5: Run tests and typecheck**

Run: `npm test --workspace web` then `npm run typecheck --workspace web`
Expected: PASS, 21 tests; typecheck clean.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/SessionCard.tsx web/src/app/page.tsx web/test/SessionCard.test.tsx
git commit -m "feat: add the multi-session dashboard with inline approve/deny"
```

---

### Task 7: The session SSE hook

**Files:**
- Create: `web/src/lib/useSessionStream.ts`
- Test: `web/test/useSessionStream.test.tsx`

**Interfaces:**
- Produces: `useSessionStream(sessionId: string): { events: GridAgentEvent[]; liveText: string; connected: boolean }`. `events` holds durable events only, in `seq` order; `liveText` accumulates `stream_event` text deltas since the last durable event.

- [ ] **Step 1: Write the failing test**

Create `web/test/useSessionStream.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useSessionStream } from '@/lib/useSessionStream';

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
  emit(data: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
  }
}

beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); });
afterEach(() => { vi.unstubAllGlobals(); FakeEventSource.last = null; });

describe('useSessionStream', () => {
  it('subscribes to the per-session stream', () => {
    renderHook(() => useSessionStream('s1'));
    expect(FakeEventSource.last!.url).toContain('/api/sessions/s1/stream');
  });

  it('keeps durable events in seq order', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({ seq: 2, ts: 0, type: 'assistant_text', payload: { text: 'b' } });
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'a' } });
    });
    await waitFor(() => {
      expect(result.current.events.map((e) => e.seq)).toEqual([1, 2]);
    });
  });

  it('ignores a duplicate seq so a reconnect cannot double-render', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'a' } });
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'a' } });
    });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
  });

  it('accumulates stream_event deltas into liveText without adding an event', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({
        seq: 0, ts: 0, type: 'stream_event',
        payload: { event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } },
      });
      FakeEventSource.last!.emit({
        seq: 0, ts: 0, type: 'stream_event',
        payload: { event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } },
      });
    });
    await waitFor(() => {
      expect(result.current.liveText).toBe('Hello');
      expect(result.current.events).toHaveLength(0);
    });
  });

  it('clears liveText when the durable assistant message lands', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({
        seq: 0, ts: 0, type: 'stream_event',
        payload: { event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } },
      });
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'Hi' } });
    });
    await waitFor(() => expect(result.current.liveText).toBe(''));
  });

  it('closes the stream on unmount', () => {
    const { unmount } = renderHook(() => useSessionStream('s1'));
    const es = FakeEventSource.last!;
    unmount();
    expect(es.closed).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- useSessionStream`
Expected: FAIL — cannot resolve `@/lib/useSessionStream`.

- [ ] **Step 3: Write the implementation**

Create `web/src/lib/useSessionStream.ts`:

```ts
'use client';

import { useEffect, useRef, useState } from 'react';
import type { GridAgentEvent } from '@grid-agent/shared';
import { API_BASE } from './api';

/** Pull the text out of an Anthropic content_block_delta, if that is what this is. */
function deltaText(payload: Record<string, unknown>): string {
  const event = payload.event as Record<string, unknown> | null | undefined;
  if (!event || event.type !== 'content_block_delta') return '';
  const delta = event.delta as Record<string, unknown> | undefined;
  if (!delta || delta.type !== 'text_delta') return '';
  return typeof delta.text === 'string' ? delta.text : '';
}

/**
 * Durable events arrive with a monotonic seq and are replayed on reconnect.
 * stream_event carries token deltas, is live-only, and its seq is meaningless —
 * so it is accumulated into liveText and never pushed into events.
 */
export function useSessionStream(sessionId: string): {
  events: GridAgentEvent[];
  liveText: string;
  connected: boolean;
} {
  const [events, setEvents] = useState<GridAgentEvent[]>([]);
  const [liveText, setLiveText] = useState('');
  const [connected, setConnected] = useState(false);
  const seen = useRef<Set<number>>(new Set());

  useEffect(() => {
    seen.current = new Set();
    setEvents([]);
    setLiveText('');

    const es = new EventSource(`${API_BASE}/api/sessions/${sessionId}/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data) as GridAgentEvent;

      if (ev.type === 'stream_event') {
        const text = deltaText(ev.payload);
        if (text) setLiveText((prev) => prev + text);
        return;
      }

      if (seen.current.has(ev.seq)) return;
      seen.current.add(ev.seq);
      // The durable message supersedes whatever was being typed.
      setLiveText('');
      setEvents((prev) => [...prev, ev].sort((a, b) => a.seq - b.seq));
    };
    return () => es.close();
  }, [sessionId]);

  return { events, liveText, connected };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace web -- useSessionStream`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/useSessionStream.ts web/test/useSessionStream.test.tsx
git commit -m "feat: add the per-session SSE hook with live token deltas"
```

---

### Task 8: Transcript rendering

**Files:**
- Create: `web/src/components/ToolCallCard.tsx`, `web/src/components/Transcript.tsx`
- Test: `web/test/Transcript.test.tsx`

**Interfaces:**
- Consumes: `GridAgentEvent`.
- Produces: `<Transcript events={GridAgentEvent[]} liveText={string} />` and `<ToolCallCard use={GridAgentEvent} result={GridAgentEvent | undefined} />`.

- [ ] **Step 1: Write the failing test**

Create `web/test/Transcript.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Transcript } from '@/components/Transcript';
import type { GridAgentEvent } from '@grid-agent/shared';

const ev = (seq: number, type: GridAgentEvent['type'], payload: Record<string, unknown>): GridAgentEvent =>
  ({ seq, ts: 0, type, payload });

describe('Transcript', () => {
  it('renders assistant prose', () => {
    render(<Transcript events={[ev(1, 'assistant_text', { text: 'Running the suite.' })]} liveText="" />);
    expect(screen.getByText('Running the suite.')).toBeInTheDocument();
  });

  it('renders a tool call collapsed, showing a one-line summary', () => {
    render(
      <Transcript
        events={[ev(1, 'tool_use', { toolUseId: 't1', toolName: 'Bash', input: { command: 'npm test' } })]}
        liveText=""
      />,
    );
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText(/npm test/)).toBeInTheDocument();
  });

  it('pairs a tool result with its call and reveals output on expand', async () => {
    render(
      <Transcript
        events={[
          ev(1, 'tool_use', { toolUseId: 't1', toolName: 'Bash', input: { command: 'npm test' } }),
          ev(2, 'tool_result', { toolUseId: 't1', isError: true, content: 'FAIL src/auth.test.ts' }),
        ]}
        liveText=""
      />,
    );
    expect(screen.queryByText(/FAIL src\/auth.test.ts/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Bash/ }));
    expect(screen.getByText(/FAIL src\/auth.test.ts/)).toBeInTheDocument();
  });

  it('does not render a tool_result as its own entry', () => {
    render(
      <Transcript
        events={[
          ev(1, 'tool_use', { toolUseId: 't1', toolName: 'Bash', input: { command: 'x' } }),
          ev(2, 'tool_result', { toolUseId: 't1', isError: false, content: 'ok' }),
        ]}
        liveText=""
      />,
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows a resolved permission inline so the transcript records the decision', () => {
    render(
      <Transcript
        events={[ev(1, 'permission_resolved', {
          requestId: 'r1', toolName: 'Bash', decision: 'deny', message: 'too risky',
        })]}
        liveText=""
      />,
    );
    expect(screen.getByText(/denied/i)).toBeInTheDocument();
    expect(screen.getByText(/too risky/)).toBeInTheDocument();
  });

  it('appends live text as it streams', () => {
    render(<Transcript events={[]} liveText="thinking out lou" />);
    expect(screen.getByText('thinking out lou')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- Transcript`
Expected: FAIL — cannot resolve `@/components/Transcript`.

- [ ] **Step 3: Write ToolCallCard**

Create `web/src/components/ToolCallCard.tsx`:

```tsx
'use client';

import { useState } from 'react';
import type { GridAgentEvent } from '@grid-agent/shared';

function summarize(input: Record<string, unknown>): string {
  for (const key of ['command', 'file_path', 'pattern', 'url']) {
    const v = input[key];
    if (typeof v === 'string') return v;
  }
  return '';
}

function asText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content == null) return '';
  return JSON.stringify(content, null, 2);
}

export function ToolCallCard({ use, result }: { use: GridAgentEvent; result?: GridAgentEvent }) {
  const [open, setOpen] = useState(false);
  const toolName = String(use.payload.toolName ?? '');
  const input = (use.payload.input ?? {}) as Record<string, unknown>;
  const isError = result?.payload.isError === true;

  return (
    <div className="rounded border border-[var(--color-border)] bg-black/20">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
      >
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <span className="font-medium">{toolName}</span>
        <span className="truncate font-mono text-xs text-[var(--color-muted)]">
          {summarize(input)}
        </span>
        {result && (
          <span
            className="ml-auto shrink-0 font-mono text-xs"
            style={{ color: isError ? 'var(--color-err)' : 'var(--color-muted)' }}
          >
            {isError ? 'error' : 'ok'}
          </span>
        )}
        {!result && (
          <span className="ml-auto shrink-0 font-mono text-xs text-[var(--color-wait)]">
            running…
          </span>
        )}
      </button>

      {open && (
        <div className="space-y-2 border-t border-[var(--color-border)] px-3 py-2">
          <pre className="overflow-x-auto font-mono text-xs text-[var(--color-muted)]">
            <code>{JSON.stringify(input, null, 2)}</code>
          </pre>
          {result && (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs">
              <code>{asText(result.payload.content)}</code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Write Transcript**

Create `web/src/components/Transcript.tsx`:

```tsx
'use client';

import type { GridAgentEvent } from '@grid-agent/shared';
import { ToolCallCard } from './ToolCallCard';

export function Transcript({ events, liveText }: { events: GridAgentEvent[]; liveText: string }) {
  const resultFor = new Map<string, GridAgentEvent>();
  for (const e of events) {
    if (e.type === 'tool_result') resultFor.set(String(e.payload.toolUseId), e);
  }

  return (
    <div className="space-y-3">
      {events.map((e) => {
        switch (e.type) {
          case 'assistant_text':
            return (
              <p key={e.seq} className="whitespace-pre-wrap text-sm leading-relaxed">
                {String(e.payload.text)}
              </p>
            );

          case 'tool_use':
            return (
              <ToolCallCard
                key={e.seq}
                use={e}
                result={resultFor.get(String(e.payload.toolUseId))}
              />
            );

          case 'permission_request':
          case 'question_request':
            // The live card is rendered by the page from pendingRequest; once
            // resolved the *_resolved entry below is the durable record.
            return null;

          case 'permission_resolved': {
            const denied = e.payload.decision === 'deny';
            return (
              <p key={e.seq} className="text-xs text-[var(--color-muted)]">
                {String(e.payload.toolName)}{' '}
                <span style={{ color: denied ? 'var(--color-err)' : 'var(--color-run)' }}>
                  {denied ? 'denied' : 'approved'}
                </span>
                {denied && e.payload.message ? ` — ${String(e.payload.message)}` : ''}
              </p>
            );
          }

          case 'question_resolved':
            return (
              <p key={e.seq} className="text-xs text-[var(--color-muted)]">
                answered: {JSON.stringify(e.payload.answers)}
              </p>
            );

          case 'error':
            return (
              <p key={e.seq} className="text-sm text-[var(--color-err)]">
                {String(e.payload.reason ?? 'error')}
              </p>
            );

          case 'state':
            return e.payload.state === 'error' ? (
              <p key={e.seq} className="text-sm text-[var(--color-err)]">
                {String(e.payload.errorText ?? 'session failed')}
              </p>
            ) : null;

          default:
            return null;
        }
      })}

      {liveText && (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--color-muted)]">
          {liveText}
        </p>
      )}
    </div>
  );
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace web -- Transcript`
Expected: PASS, 6 tests.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/ToolCallCard.tsx web/src/components/Transcript.tsx web/test/Transcript.test.tsx
git commit -m "feat: render the structured session transcript"
```

---

### Task 9: Session detail page

**Files:**
- Create: `web/src/components/Composer.tsx`, `web/src/app/sessions/[id]/page.tsx`
- Test: `web/test/Composer.test.tsx`

**Interfaces:**
- Consumes: `useSessionStream`, `Transcript`, `PermissionCard`, `QuestionCard`, `api`.
- Produces: `<Composer onSend={(text: string) => void} disabled?={boolean} />`.

- [ ] **Step 1: Write the failing test**

Create `web/test/Composer.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Composer } from '@/components/Composer';

describe('Composer', () => {
  it('sends the typed text and clears the box', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByPlaceholderText(/say something/i);
    await userEvent.type(box, 'use jest instead');
    await userEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(onSend).toHaveBeenCalledWith('use jest instead');
    expect(box).toHaveValue('');
  });

  it('refuses to send whitespace', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    await userEvent.type(screen.getByPlaceholderText(/say something/i), '   ');
    await userEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('is disabled for an ended session', () => {
    render(<Composer onSend={vi.fn()} disabled />);
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled();
    expect(screen.getByPlaceholderText(/ended/i)).toBeDisabled();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- Composer`
Expected: FAIL — cannot resolve `@/components/Composer`.

- [ ] **Step 3: Write Composer**

Create `web/src/components/Composer.tsx`:

```tsx
'use client';

import { useState } from 'react';

export function Composer({
  onSend, disabled = false,
}: { onSend: (text: string) => void; disabled?: boolean }) {
  const [text, setText] = useState('');

  function send() {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSend(trimmed);
    setText('');
  }

  return (
    <div className="flex gap-2 border-t border-[var(--color-border)] pt-3">
      <input
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
        placeholder={disabled ? 'session has ended' : 'say something to this agent…'}
        className="flex-1 rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm disabled:opacity-50"
      />
      <button
        type="button"
        onClick={send}
        disabled={disabled}
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
      >
        Send
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Write the session detail page**

Create `web/src/app/sessions/[id]/page.tsx`:

```tsx
'use client';

import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { useSessionStream } from '@/lib/useSessionStream';
import { Transcript } from '@/components/Transcript';
import { Composer } from '@/components/Composer';
import { PermissionCard } from '@/components/PermissionCard';
import { QuestionCard } from '@/components/QuestionCard';
import { StateDot } from '@/components/StateDot';
import { stateLabel } from '@/lib/format';

export default function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const { events, liveText, connected } = useSessionStream(id);

  // The summary carries the live pendingRequest and the authoritative state;
  // the stream carries the transcript. Poll the list rather than the detail
  // endpoint, because pendingRequest is only attached to summaries.
  const { data: summary } = useQuery({
    queryKey: ['session-summary', id],
    queryFn: async () => (await api.listSessions()).find((s) => s.id === id) ?? null,
    refetchInterval: 1000,
  });

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409
        ? 'The session has already ended, or that request was already resolved.'
        : String(e));
    }
  }

  const ended = summary ? summary.endedAt !== null : false;
  const pending = summary?.pendingRequest ?? null;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header className="flex items-center gap-2 border-b border-[var(--color-border)] pb-3">
        {summary && <StateDot state={summary.state} />}
        <h1 className="font-medium">{summary?.agentName ?? 'session'}</h1>
        <span className="font-mono text-xs text-[var(--color-muted)]">
          {summary ? stateLabel(summary.state) : ''}
        </span>
        <div className="ml-auto flex gap-2 text-sm">
          <button
            type="button"
            disabled={ended}
            onClick={() => run(() => api.stop(id))}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 disabled:opacity-40"
          >
            Stop
          </button>
          <button
            type="button"
            onClick={() => run(async () => {
              if (!summary) return;
              const s = await api.startSession({
                agentId: summary.agentId, prompt: 'Continue.', forkOf: id,
              });
              router.push(`/sessions/${s.id}`);
            })}
            className="rounded border border-[var(--color-border)] px-3 py-1.5"
          >
            Fork
          </button>
          <button
            type="button"
            onClick={() => run(async () => {
              if (!summary) return;
              const s = await api.startSession({
                agentId: summary.agentId, prompt: 'Continue.', resumeOf: id,
              });
              router.push(`/sessions/${s.id}`);
            })}
            className="rounded border border-[var(--color-border)] px-3 py-1.5"
          >
            Resume
          </button>
        </div>
      </header>

      {!connected && (
        <p className="text-sm text-[var(--color-err)]">Stream disconnected.</p>
      )}
      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      <Transcript events={events} liveText={liveText} />

      {pending?.kind === 'permission' && (
        <PermissionCard
          request={pending}
          onDecide={(requestId, decision, message) =>
            run(() => api.decidePermission(id, requestId, decision, message))}
        />
      )}
      {pending?.kind === 'question' && (
        <QuestionCard
          request={pending}
          onAnswer={(requestId, answers) => run(() => api.answerQuestion(id, requestId, answers))}
        />
      )}

      <Composer disabled={ended} onSend={(text) => run(() => api.say(id, text))} />
    </div>
  );
}
```

- [ ] **Step 5: Run tests and typecheck**

Run: `npm test --workspace web` then `npm run typecheck --workspace web`
Expected: PASS, 36 tests; typecheck clean.

- [ ] **Step 6: Commit**

```bash
git add web/src/components/Composer.tsx web/src/app/sessions web/test/Composer.test.tsx
git commit -m "feat: add the session detail page with composer and controls"
```

---

### Task 10: New session and agents management

**Files:**
- Create: `web/src/components/AgentForm.tsx`, `web/src/app/sessions/new/page.tsx`, `web/src/app/agents/page.tsx`
- Test: `web/test/AgentForm.test.tsx`

**Interfaces:**
- Consumes: `api`, `Agent`, `NewAgent`.
- Produces: `<AgentForm initial?={Agent} onSubmit={(input: NewAgent) => void} submitLabel={string} />`.

- [ ] **Step 1: Write the failing test**

Create `web/test/AgentForm.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentForm } from '@/components/AgentForm';

describe('AgentForm', () => {
  it('submits a complete NewAgent', async () => {
    const onSubmit = vi.fn();
    render(<AgentForm onSubmit={onSubmit} submitLabel="Create" />);
    await userEvent.type(screen.getByLabelText(/name/i), 'test-fixer');
    await userEvent.type(screen.getByLabelText(/directory/i), 'C:/proj');
    await userEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      name: 'test-fixer', cwd: 'C:/proj', model: 'claude-opus-5',
      permissionMode: 'default', disallowedTools: [],
    }));
  });

  it('offers only the permission modes that keep approval prompts alive', () => {
    render(<AgentForm onSubmit={vi.fn()} submitLabel="Create" />);
    const select = screen.getByLabelText(/permission mode/i) as HTMLSelectElement;
    const values = [...select.options].map((o) => o.value);
    expect(values).toEqual(['default', 'plan']);
  });

  it('splits the disallowed tools field into an array', async () => {
    const onSubmit = vi.fn();
    render(<AgentForm onSubmit={onSubmit} submitLabel="Create" />);
    await userEvent.type(screen.getByLabelText(/name/i), 'a');
    await userEvent.type(screen.getByLabelText(/directory/i), 'c');
    await userEvent.type(screen.getByLabelText(/disallowed/i), 'WebFetch, WebSearch');
    await userEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      disallowedTools: ['WebFetch', 'WebSearch'],
    }));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- AgentForm`
Expected: FAIL — cannot resolve `@/components/AgentForm`.

- [ ] **Step 3: Write AgentForm**

Create `web/src/components/AgentForm.tsx`:

```tsx
'use client';

import { useState, type FormEvent } from 'react';
import type { Agent, NewAgent, PermissionMode } from '@grid-agent/shared';

const FIELD =
  'w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm';

export function AgentForm({
  initial, onSubmit, submitLabel,
}: { initial?: Agent; onSubmit: (input: NewAgent) => void; submitLabel: string }) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [cwd, setCwd] = useState(initial?.cwd ?? '');
  const [systemPrompt, setSystemPrompt] = useState(initial?.systemPrompt ?? '');
  const [model, setModel] = useState(initial?.model ?? 'claude-opus-5');
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>(initial?.permissionMode ?? 'default');
  const [disallowed, setDisallowed] = useState((initial?.disallowedTools ?? []).join(', '));
  const [maxTurns, setMaxTurns] = useState(initial?.maxTurns?.toString() ?? '');

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      name,
      description: description || null,
      cwd,
      systemPrompt: systemPrompt || null,
      model,
      permissionMode,
      disallowedTools: disallowed.split(',').map((s) => s.trim()).filter(Boolean),
      maxTurns: maxTurns ? Number(maxTurns) : null,
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm">
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} required className={FIELD} />
      </label>
      <label className="block text-sm">
        Description
        <input value={description} onChange={(e) => setDescription(e.target.value)} className={FIELD} />
      </label>
      <label className="block text-sm">
        Working directory
        <input value={cwd} onChange={(e) => setCwd(e.target.value)} required className={FIELD} />
      </label>
      <label className="block text-sm">
        System prompt
        <textarea
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          rows={3}
          className={FIELD}
        />
      </label>
      <label className="block text-sm">
        Model
        <input value={model} onChange={(e) => setModel(e.target.value)} className={FIELD} />
      </label>
      <label className="block text-sm">
        Permission mode
        <select
          value={permissionMode}
          onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
          className={FIELD}
        >
          <option value="default">default</option>
          <option value="plan">plan</option>
        </select>
        <span className="mt-1 block text-xs text-[var(--color-muted)]">
          acceptEdits and bypassPermissions are deliberately unavailable: they
          auto-approve tool calls, which suppresses every permission card.
        </span>
      </label>
      <label className="block text-sm">
        Disallowed tools (comma separated)
        <input
          value={disallowed}
          onChange={(e) => setDisallowed(e.target.value)}
          placeholder="WebFetch, WebSearch"
          className={FIELD}
        />
      </label>
      <label className="block text-sm">
        Max turns
        <input
          value={maxTurns}
          onChange={(e) => setMaxTurns(e.target.value)}
          inputMode="numeric"
          className={FIELD}
        />
      </label>
      <button
        type="submit"
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black"
      >
        {submitLabel}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Write the new-session page**

Create `web/src/app/sessions/new/page.tsx`:

```tsx
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export default function NewSessionPage() {
  const router = useRouter();
  const { data: agents = [] } = useQuery({ queryKey: ['agents'], queryFn: api.listAgents });
  const [agentId, setAgentId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState('');
  const [error, setError] = useState<string | null>(null);

  const agent = agents.find((a) => a.id === agentId);

  async function launch() {
    setError(null);
    try {
      const s = await api.startSession({
        agentId, prompt, cwd: cwd.trim() || undefined,
      });
      router.push(`/sessions/${s.id}`);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <h1 className="text-lg font-medium">New session</h1>

      <label className="block text-sm">
        Agent
        <select
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
          className="w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
        >
          <option value="">select an agent…</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </label>

      {agent && (
        <p className="text-xs text-[var(--color-muted)]">
          {agent.model} · {agent.permissionMode} ·{' '}
          {agent.disallowedTools.length
            ? `blocked: ${agent.disallowedTools.join(', ')}`
            : 'no blocked tools'}
          <br />
          {agent.cwd}
        </p>
      )}

      <label className="block text-sm">
        Directory override (optional)
        <input
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          placeholder={agent?.cwd ?? ''}
          className="w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
        />
      </label>

      <label className="block text-sm">
        Prompt
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={5}
          className="w-full rounded border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
        />
      </label>

      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      <button
        type="button"
        disabled={!agentId || !prompt.trim()}
        onClick={launch}
        className="rounded bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
      >
        Launch →
      </button>
    </div>
  );
}
```

- [ ] **Step 5: Write the agents page**

Create `web/src/app/agents/page.tsx`:

```tsx
'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Agent, NewAgent } from '@grid-agent/shared';
import { api, ApiError } from '@/lib/api';
import { AgentForm } from '@/components/AgentForm';

export default function AgentsPage() {
  const qc = useQueryClient();
  const { data: agents = [] } = useQuery({ queryKey: ['agents'], queryFn: api.listAgents });
  const [editing, setEditing] = useState<Agent | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['agents'] });

  const create = useMutation({
    mutationFn: (input: NewAgent) => api.createAgent(input),
    onSuccess: () => { setCreating(false); invalidate(); },
    onError: (e) => setError(String(e)),
  });

  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: NewAgent }) => api.updateAgent(id, input),
    onSuccess: () => { setEditing(null); invalidate(); },
    onError: (e) => setError(String(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteAgent(id),
    onSuccess: invalidate,
    onError: (e) => setError(
      e instanceof ApiError && e.status === 409
        ? 'That agent has sessions, so it cannot be deleted.'
        : String(e),
    ),
  });

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex items-center">
        <h1 className="text-lg font-medium">Agents</h1>
        <button
          type="button"
          onClick={() => { setCreating(true); setEditing(null); setError(null); }}
          className="ml-auto rounded border border-[var(--color-border)] px-3 py-1.5 text-sm"
        >
          + New agent
        </button>
      </div>

      {error && <p className="text-sm text-[var(--color-err)]">{error}</p>}

      {creating && (
        <div className="rounded border border-[var(--color-border)] p-4">
          <AgentForm onSubmit={(input) => create.mutate(input)} submitLabel="Create" />
        </div>
      )}

      <ul className="space-y-2">
        {agents.map((a) => (
          <li key={a.id} className="rounded border border-[var(--color-border)] p-3">
            {editing?.id === a.id ? (
              <AgentForm
                initial={a}
                submitLabel="Save"
                onSubmit={(input) => update.mutate({ id: a.id, input })}
              />
            ) : (
              <div className="flex items-center gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{a.name}</p>
                  <p className="truncate text-xs text-[var(--color-muted)]">
                    {a.model} · {a.permissionMode} · {a.cwd}
                  </p>
                </div>
                <div className="ml-auto flex gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => { setEditing(a); setCreating(false); setError(null); }}
                    className="rounded border border-[var(--color-border)] px-2 py-1"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => remove.mutate(a.id)}
                    className="rounded border border-[var(--color-err)] px-2 py-1 text-[var(--color-err)]"
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 6: Run tests and typecheck**

Run: `npm test --workspace web` then `npm run typecheck --workspace web`
Expected: PASS, 39 tests; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add web/src/components/AgentForm.tsx web/src/app/sessions/new web/src/app/agents web/test/AgentForm.test.tsx
git commit -m "feat: add new-session and agent management screens"
```

---

### Task 11: Run it for real, and write the README

The whole plan is worthless if the two servers do not actually talk. This task is the one that proves it.

**Files:**
- Create: `README.md`
- Modify: `web/package.json` (if the build reveals a problem)

**Interfaces:**
- Consumes: everything.
- Produces: nothing other tasks depend on.

- [ ] **Step 1: Build the web app**

Run: `npm run build --workspace web`
Expected: a successful production build. Next's build type-checks every page; fix anything it reports. Common causes: a client component missing `'use client'`, or `params` not awaited in the App Router.

- [ ] **Step 2: Start both servers and exercise the real flow**

In one terminal: `npm run dev:server`
In another: `npm run dev:web`

Then, in a browser at `http://localhost:3000`, verify each of these and record the result:
1. The dashboard loads and shows "No sessions yet" without a connection error.
2. Create an agent on `/agents` with `permissionMode: default` and a real working directory.
3. Launch a session from `/sessions/new` with a prompt that will make Claude want to run a command, e.g. `List the files in this directory using ls, then stop.`
4. **A permission card appears on the dashboard card itself** with the full command visible. This is the product's core value — if it does not appear, stop and report it as BLOCKED rather than working around it.
5. Approve it. The card clears, and the tool result appears in the session detail transcript.
6. Send a follow-up message from the composer and confirm the agent receives it.
7. Press Stop. The session moves to Finished and the composer disables.

Record the actual observed result of every step in your report, not the expected one.

- [ ] **Step 3: Write the README**

Create `README.md`:

```markdown
# Grid Agent

A local control room for Claude Agent SDK sessions. Start agent sessions, watch
what they are doing right now across a dashboard, and approve or deny each tool
call before it runs.

## Requirements

- Node 24+ and npm 11+
- Claude credentials on this machine (`ANTHROPIC_API_KEY`, or `ant auth login`)

## Install

```bash
npm install
```

## Run

```bash
npm run dev:server   # API + session supervisor on http://localhost:8787
npm run dev:web      # UI on http://localhost:3000
```

Open http://localhost:3000, create an agent, and launch a session.

## Test

```bash
npm test                              # both workspaces
npm run smoke --workspace server      # drives a REAL Claude session; spends credit
```

## How it works

`server/` owns every session. Each one holds an open `query()` from the Claude
Agent SDK, fed by a push queue that stays open for the session's life, and a map
of parked tool-permission requests keyed by request id. Events are normalized
into a small internal type, written to SQLite, and pushed to the browser over
SSE. `web/` is a pure client of that API.

## The one rule

Sessions run with `settingSources: []`, no `allowedTools`, and only the
`default` or `plan` permission modes. Every one of those exists to guarantee
that tool calls reach **you** instead of being auto-approved. Changing any of
them silently disables the approval prompts — the feature this tool exists for.
CLAUDE.md files are not loaded, which is the accepted cost of that isolation.

## Docs

- Design: `docs/superpowers/specs/2026-09-17-grid-agent-agent-monitoring-design.md`
- Backend plan: `docs/superpowers/plans/2026-09-17-grid-agent-backend-control-plane.md`
- UI plan: `docs/superpowers/plans/2026-09-17-grid-agent-web-ui.md`
```

- [ ] **Step 4: Run the full suite one last time**

Run: `npm test`
Expected: PASS in both workspaces — 106 server tests, 39 web tests.

- [ ] **Step 5: Commit**

```bash
git add README.md web/
git commit -m "docs: add README and verify the UI against the running backend"
```

---

## Self-Review

**Spec coverage.** Dashboard as home with grouped, needs-attention-first cards and inline approve/deny → Tasks 5, 6. Structured transcript with collapsible tool calls → Task 8. Follow-up composer (`POST /say`) → Task 9. Stop / Resume / Fork → Task 9. New session with agent picker and cwd override → Task 10. Agents CRUD → Task 10. Live activity from partial messages → Tasks 7, 8. SSE replay-from-cursor and duplicate suppression → Task 7. Clarifying questions rendered as a question card, not approve/deny → Tasks 5, 6, 9. `settingSources`/`allowedTools`/permission-mode constraints surfaced to the operator → Task 10's form copy and Task 11's README.

**Gap closed during review.** The spec's dashboard is only actionable if the card knows the `requestId` and the tool input, which `SessionSummary` did not carry — hence Task 1, a backend change, before any UI work.

**Type consistency.** `PendingRequest` fields (`requestId`, `kind`, `toolName`, `input`, `questions`, `since`) are used identically in Tasks 1, 5, 6 and 9. `api.decidePermission(id, requestId, decision, message?)` and `api.answerQuestion(id, requestId, answers)` keep the same argument order everywhere. `formatElapsed(fromMs, nowMs?)` is called with the same shape in Tasks 3 and 6.

**Known limitations carried forward.**
- The session detail page polls `GET /api/sessions` once a second for `pendingRequest` rather than receiving it on the per-session stream. Acceptable for a local single-user tool; if it proves annoying, the fix is to publish the pending request on the session stream too.
- `Fork` and `Resume` send a fixed `"Continue."` prompt. A prompt dialog is a reasonable follow-up.
- `GET /api/sessions` is unpaginated (a known backend limitation), so the dashboard loads every session ever run.
