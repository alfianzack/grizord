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

  it('rejects a missing model with 400 instead of a raw 500', async () => {
    const { model, ...rest } = agentInput;
    const res = await post('/api/agents', rest);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/model/i);
  });

  it('409s deleting an agent that still has sessions', async () => {
    const agentId = await createTestAgent();
    await post('/api/sessions', { agentId, prompt: 'go' });
    const res = await app.request(`/api/agents/${agentId}`, { method: 'DELETE' });
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/sessions/i);
  });

  it('deletes an agent that has no sessions', async () => {
    const agentId = await createTestAgent();
    const res = await app.request(`/api/agents/${agentId}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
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

  it('409s a follow-up to a session that has already ended', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    instances[0].end();
    await tick();
    const res = await post(`/api/sessions/${id}/say`, { text: 'too late' });
    expect(res.status).toBe(409);
  });

  it('409s a second stop rather than reporting another clean shutdown', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    expect((await post(`/api/sessions/${id}/stop`)).status).toBe(204);
    await tick();
    expect((await post(`/api/sessions/${id}/stop`)).status).toBe(409);
  });

  it('404s a follow-up to a session that never existed', async () => {
    expect((await post('/api/sessions/nope/say', { text: 'hi' })).status).toBe(404);
  });

  it('409s a permission decision whose requestId is unknown or already settled', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    const res = await post(`/api/sessions/${id}/permission`, {
      requestId: '01NOTAREALREQUESTID', decision: 'allow',
    });
    expect(res.status).toBe(409);
  });

  it('400s a permission decision that names no requestId', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    const res = await post(`/api/sessions/${id}/permission`, { decision: 'allow' });
    expect(res.status).toBe(400);
  });

  it('routes a decision to the named request when two are parked at once', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    const canUseTool = instances[0].options.canUseTool as (
      t: string, i: Record<string, unknown>, o: { signal: AbortSignal },
    ) => Promise<Record<string, unknown>>;
    const signal = new AbortController().signal;
    const a = canUseTool('Bash', { command: 'first' }, { signal });
    const b = canUseTool('Bash', { command: 'second' }, { signal });
    await tick();

    const body = (await (await app.request(`/api/sessions/${id}`)).json()) as {
      events: Array<{ type: string; payload: { requestId?: string } }>;
    };
    const ids = body.events
      .filter((e) => e.type === 'permission_request')
      .map((e) => e.payload.requestId!);
    expect(ids).toHaveLength(2);

    expect((await post(`/api/sessions/${id}/permission`, {
      requestId: ids[1], decision: 'allow',
    })).status).toBe(204);
    await expect(b).resolves.toMatchObject({
      behavior: 'allow', updatedInput: { command: 'second' },
    });

    let aSettled = false;
    void a.then(() => { aSettled = true; });
    await tick();
    expect(aSettled).toBe(false);

    expect((await post(`/api/sessions/${id}/permission`, {
      requestId: ids[0], decision: 'deny',
    })).status).toBe(204);
    await expect(a).resolves.toMatchObject({ behavior: 'deny' });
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

  it('streams a partial message live, with no id line and no stored row', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    await tick();
    const res = await app.request(`/api/sessions/${id}/stream`);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    instances[0].emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'he' } },
    });
    let chunk = '';
    for (let i = 0; i < 10 && !chunk.includes('content_block_delta'); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      chunk += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    expect(chunk).toContain('content_block_delta');
    // No id: line, so a reconnect's Last-Event-ID cursor cannot land on a delta.
    const deltaFrame = chunk.split(/\n\n/).find((f) => f.includes('content_block_delta'))!;
    expect(deltaFrame).not.toContain('id:');
    const body = (await (await app.request(`/api/sessions/${id}`)).json()) as {
      events: Array<{ type: string }>;
    };
    // Only the recorded prompt; the delta is never stored.
    expect(body.events.map((e) => e.type)).toEqual(['user_message']);
  });

  it('replays a session stream from the after cursor', async () => {
    const agentId = await createTestAgent();
    const { id } = (await (await post('/api/sessions', { agentId, prompt: 'go' })).json()) as { id: string };
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'one' }] } });
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'two' }] } });
    await tick();
    // seq 1 is the recorded prompt, seq 2 is 'one'.
    const res = await app.request(`/api/sessions/${id}/stream?after=2`);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let chunk = '';
    for (let i = 0; i < 10 && !chunk.includes('two'); i++) {
      const { value, done } = await reader.read();
      if (done) break;
      chunk += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    expect(chunk).toContain('two');
    expect(chunk).not.toContain('"one"');
  });
});
