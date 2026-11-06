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

/**
 * Reads whole SSE frames off /api/stream. The snapshot is enqueued one frame
 * per summary, so read until `want` frames have arrived, then cancel — the
 * stream itself stays open forever by design.
 */
async function streamSnapshot(want: number): Promise<SessionSummary[]> {
  const res = await app.request('/api/stream');
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const frames: SessionSummary[] = [];
  while (frames.length < want) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const chunk of decoder.decode(value).split('\n\n')) {
      const line = chunk.trim();
      if (line.startsWith('data: ')) frames.push(JSON.parse(line.slice(6)) as SessionSummary);
    }
  }
  await reader.cancel();
  return frames;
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

  it('carries the parked request in the very first /api/stream frame', async () => {
    // The dashboard sources everything from the stream, so a session already
    // parked when the page loads must arrive with its pendingRequest attached
    // or its card renders with no approve/deny buttons and never self-heals.
    sup.start({ agentId, prompt: 'go' });
    await tick();
    void park(0, 'Bash', { command: 'rm -rf build/' });
    await tick();

    const [first] = await streamSnapshot(1);
    expect(first.state).toBe('awaiting_permission');
    expect(first.pendingRequest).toMatchObject({
      kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf build/' },
    });
  });

  it('serves the same enriched summaries on /api/stream as on /api/sessions', async () => {
    sup.start({ agentId, prompt: 'go' });
    await tick();
    void park(0, 'Bash', { command: 'ls' });
    await tick();

    const viaList = (await (await app.request('/api/sessions')).json()) as SessionSummary[];
    const viaStream = await streamSnapshot(viaList.length);
    expect(viaStream).toEqual(viaList);
  });

  it('serves CORS headers so the Next dev server can read the API', async () => {
    const res = await app.request('/api/agents', {
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
  });
});
