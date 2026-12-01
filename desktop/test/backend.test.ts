import { describe, it, expect, beforeEach } from 'vitest';
import { Backend } from '../src/backend.ts';
import { statusFor } from '../src/status.ts';
import { makeFakeQueryFn, type FakeQuery } from '../../server/test/fake-query.ts';
import type { NewAgent } from '@grid-agent/shared';

/**
 * Backend is what the desktop app uses instead of the HTTP routes, so these
 * tests cover the same guarantees the route tests cover — especially the ones
 * that keep permission prompts alive.
 */

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: process.cwd(), systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};

const tick = () => new Promise((r) => setTimeout(r, 5));

let backend: Backend;
let instances: FakeQuery[];

beforeEach(() => {
  const fake = makeFakeQueryFn();
  instances = fake.instances;
  // Drive sessions with the fake SDK rather than spawning real agents.
  backend = new Backend(':memory:', fake.queryFn);
});

function park(i: number, toolName: string, input: Record<string, unknown>) {
  const fn = instances[i].options.canUseTool as (
    t: string, inp: Record<string, unknown>, o: { signal: AbortSignal },
  ) => Promise<unknown>;
  return fn(toolName, input, { signal: new AbortController().signal });
}

describe('Backend agent validation', () => {
  it('creates an agent with a permitted mode', () => {
    const a = backend.createAgent(agentInput);
    expect(a.permissionMode).toBe('default');
    expect(backend.listAgents()).toHaveLength(1);
  });

  it('rejects bypassPermissions, which would suppress every permission card', () => {
    expect(() =>
      backend.createAgent({ ...agentInput, permissionMode: 'bypassPermissions' as never }),
    ).toThrow(/permissionMode/);
  });

  it('rejects acceptEdits for the same reason', () => {
    expect(() =>
      backend.createAgent({ ...agentInput, permissionMode: 'acceptEdits' as never }),
    ).toThrow(/permissionMode/);
  });

  it('rejects a missing model rather than letting SQLite raise', () => {
    expect(() => backend.createAgent({ ...agentInput, model: '' })).toThrow(/model is required/);
  });

  it('rejects an update that would switch to a suppressing mode', () => {
    const a = backend.createAgent(agentInput);
    expect(() =>
      backend.updateAgent(a.id, { ...agentInput, permissionMode: 'bypassPermissions' as never }),
    ).toThrow(/permissionMode/);
  });

  it('reports a friendly conflict when deleting an agent that has sessions', () => {
    const a = backend.createAgent(agentInput);
    backend.startSession({ agentId: a.id, prompt: 'go' });
    expect(() => backend.deleteAgent(a.id)).toThrow(/cannot be deleted/);
  });

  it('deletes an agent with no sessions', () => {
    const a = backend.createAgent(agentInput);
    backend.deleteAgent(a.id);
    expect(backend.listAgents()).toHaveLength(0);
  });
});

describe('Backend sessions', () => {
  it('starts a session and lists it', () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    expect(s.state).toBe('starting');
    expect(backend.listSessions().map((x) => x.id)).toEqual([s.id]);
  });

  it('serves the parked request on the summary, which is what the tiles render', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    void park(0, 'Bash', { command: 'rm -rf build/' });
    await tick();

    const [summary] = backend.listSessions();
    expect(summary.id).toBe(s.id);
    expect(summary.state).toBe('awaiting_permission');
    expect(summary.pendingRequest).toMatchObject({
      kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf build/' },
    });
  });

  it('throws not found for an unknown session', () => {
    expect(() => backend.getSession('ghost')).toThrow(/not found/);
  });

  it('returns a session with its replayed events', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    instances[0].emit({
      type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] },
    });
    await tick();
    const { session, events } = backend.getSession(s.id);
    expect(session.id).toBe(s.id);
    expect(events.some((e) => e.type === 'assistant_text')).toBe(true);
  });
});

describe('Backend chat sessions', () => {
  it('starts a chat session on the built-in agent in the given folder', async () => {
    const s = await backend.startChatSession({ cwd: '/proj/x', prompt: 'hello' });
    expect(s.agentId).toBe('grid-agent-chat');
    expect(s.cwd).toBe('/proj/x');
    // A folder Claude Code never trusted: no committed project settings.
    expect(instances[0].options.settingSources).toEqual(['user', 'local']);
  });

  it('loads project settings for a folder trusted in Claude Code', async () => {
    const fake = makeFakeQueryFn();
    const b2 = new Backend(':memory:', fake.queryFn, undefined, (cwd) => cwd === '/trusted');
    await b2.startChatSession({ cwd: '/trusted', prompt: 'hi' });
    expect(fake.instances[0].options.settingSources).toEqual(['user', 'project', 'local']);
    await b2.dispose();
  });

  it('refuses an empty prompt', async () => {
    await expect(backend.startChatSession({ cwd: '/proj/x', prompt: '  ' })).rejects.toThrow(/prompt is required/);
  });

  it('continues a chat and returns its history as one chain', async () => {
    const a = await backend.startChatSession({ cwd: '/proj/x', prompt: 'one' });
    await backend.stop(a.id);
    const b = await backend.startChatSession({ cwd: '/proj/x', prompt: 'two', parentSessionId: a.id });
    expect(backend.chatHistory(b.id).map((seg) => seg.session.id)).toEqual([a.id, b.id]);
  });

  it("refuses to continue a saved agent's session in chat view", async () => {
    const agent = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: agent.id, prompt: 'go', cwd: '/proj/x' });
    await backend.stop(s.id);
    await expect(backend.startChatSession({ cwd: '/proj/x', prompt: 'more', parentSessionId: s.id }))
      .rejects.toThrow(/not a chat/);
  });

  it('refuses a parent from another folder', async () => {
    const a = await backend.startChatSession({ cwd: '/proj/other', prompt: 'one' });
    await backend.stop(a.id);
    await expect(backend.startChatSession({ cwd: '/proj/x', prompt: 'two', parentSessionId: a.id }))
      .rejects.toThrow(/not a chat/);
  });

  it('records the resume point when continuing an earlier session', async () => {
    const fake = makeFakeQueryFn();
    const b = new Backend(':memory:', fake.queryFn, {
      listSessions: (async () => []) as never,
      getSessionMessages: (async () => [{ type: 'user', uuid: 'first', message: {} }, { type: 'assistant', uuid: 'last', message: {} }]) as never,
      readHead: () => null,
    });
    const s = await b.startChatSession({ cwd: '/proj/x', prompt: 'go on', resumeSdkSessionId: 'ext' });
    expect(b.chatHistory(s.id)[0]).toMatchObject({ resumedFromSdk: 'ext', resumedUpTo: 'last' });
    await b.dispose();
  });
});

describe('Backend earlier chats', () => {
  it('lists and reads earlier sessions for a folder through the injected readers', async () => {
    const seen: unknown[] = [];
    const b = new Backend(':memory:', makeFakeQueryFn().queryFn, {
      listSessions: (async (o: unknown) => { seen.push(o); return [{ sessionId: 's', summary: 'S', lastModified: 1 }]; }) as never,
      getSessionMessages: (async () => [{ type: 'user', message: { content: 'hey' } }]) as never,
      readHead: () => null,
    });
    expect((await b.listEarlierChats('/proj')).map((c) => c.title)).toEqual(['S']);
    expect(seen).toEqual([{ dir: '/proj' }]);
    expect((await b.earlierHistory('s', '/proj'))[0]).toMatchObject({ type: 'user_message', payload: { text: 'hey' } });
    await b.dispose();
  });
});

describe('Backend controls', () => {
  it('interrupt on an ended session throws session has already ended', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    await backend.stop(s.id);
    await expect(backend.interrupt(s.id)).rejects.toThrow(/session has already ended/);
  });

  it('passes allow-always through to the parked call', async () => {
    const s = await backend.startChatSession({ cwd: '/proj/x', prompt: 'go' });
    await tick();
    const fn = instances[0].options.canUseTool as (
      t: string, i: Record<string, unknown>, o: { signal: AbortSignal; suggestions?: unknown[] },
    ) => Promise<unknown>;
    const sugg = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'localSettings' }];
    const pending = fn('Bash', { command: 'ls' }, { signal: new AbortController().signal, suggestions: sugg });
    await tick();
    const requestId = backend.listSessions()[0].pendingRequest!.requestId;
    backend.decidePermission(s.id, requestId, 'allow', undefined, true);
    await expect(pending).resolves.toMatchObject({ updatedPermissions: sugg });
  });

  it('resolves a parked permission with its requestId', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    const pending = park(0, 'Bash', { command: 'npm test' });
    await tick();

    const requestId = backend.listSessions()[0].pendingRequest!.requestId;
    backend.decidePermission(s.id, requestId, 'allow');
    await expect(pending).resolves.toEqual({
      behavior: 'allow', updatedInput: { command: 'npm test' },
    });
  });

  it('refuses a decision for a requestId that is not parked', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    expect(() => backend.decidePermission(s.id, 'stale-id', 'allow'))
      .toThrow(/is parked on this session/);
  });

  it('refuses a decision with no requestId', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    expect(() => backend.decidePermission(s.id, '', 'allow')).toThrow(/requestId is required/);
  });

  it('refuses a control action on a session that has ended', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    await backend.stop(s.id);
    await tick();
    expect(() => backend.say(s.id, 'hello')).toThrow(/already ended/);
  });

  it('sends a follow-up message to a live session', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    await tick();
    backend.say(s.id, 'use jest instead');
    await tick();
    expect(instances[0].sentMessages).toHaveLength(2);
  });
});

describe('Backend streams', () => {
  it('publishes summaries as sessions change', async () => {
    const a = backend.createAgent(agentInput);
    const seen: string[] = [];
    backend.onSummary((s) => seen.push(s.state));
    backend.startSession({ agentId: a.id, prompt: 'go' });
    instances[0].emit({ type: 'system', subtype: 'init', session_id: 'sdk-1' });
    await tick();
    expect(seen).toContain('running');
  });

  it('replays events after a cursor, matching the SSE contract', async () => {
    const a = backend.createAgent(agentInput);
    const s = backend.startSession({ agentId: a.id, prompt: 'go' });
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'one' }] } });
    instances[0].emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'two' }] } });
    await tick();
    const all = backend.eventsAfter(s.id, 0);
    const after = backend.eventsAfter(s.id, all[0].seq);
    expect(after.length).toBe(all.length - 1);
  });
});

describe('statusFor', () => {
  it('maps an already-settled or ended condition to 409, which the UI treats calmly', () => {
    expect(statusFor('session has already ended')).toBe(409);
    expect(statusFor('no permission request req-1 is parked on this session')).toBe(409);
    expect(statusFor('That agent has sessions, so it cannot be deleted.')).toBe(409);
  });

  it('maps a missing resource to 404', () => {
    expect(statusFor('not found')).toBe(404);
  });

  it('maps validation failures to 400', () => {
    expect(statusFor('model is required')).toBe(400);
    expect(statusFor('permissionMode must be one of default, plan')).toBe(400);
  });

  it('falls back to 500 for anything unrecognised', () => {
    expect(statusFor('something exploded')).toBe(500);
  });
});
