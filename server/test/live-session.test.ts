import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { createSession, getSession } from '../src/db/sessions.ts';
import { listEvents } from '../src/db/events.ts';
import { Bus } from '../src/bus.ts';
import { LiveSession } from '../src/live-session.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import { ensureChatAgent } from '../src/chat-agent.ts';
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

  it('saved agents keep settingSources [] so on-disk allow rules cannot bypass canUseTool', () => {
    live.start();
    expect(instances[0].options.settingSources).toEqual([]);
  });

  function startChatAgent(trusted = true): FakeQuery {
    const chatAgent = ensureChatAgent(db);
    const id = createSession(db, {
      agentId: chatAgent.id, prompt: 'hi', cwd: '/proj', parentSessionId: null, origin: 'new',
    }).id;
    const fake = makeFakeQueryFn();
    new LiveSession({
      db, bus, queryFn: fake.queryFn, sessionId: id, agent: chatAgent, prompt: 'hi', cwd: '/proj',
      projectTrusted: () => trusted,
    }).start();
    return fake.instances[0];
  }

  it('the chat agent loads user, project and local settings', () => {
    expect(startChatAgent().options.settingSources).toEqual(['user', 'project', 'local']);
  });

  it('a folder never trusted in Claude Code does not get its committed project settings', () => {
    expect(startChatAgent(false).options.settingSources).toEqual(['user', 'local']);
  });

  it('the chat agent never sets allowedTools either', () => {
    expect(startChatAgent().options).not.toHaveProperty('allowedTools');
  });

  it("omits model when the agent's model is empty", () => {
    expect(startChatAgent().options).not.toHaveProperty('model');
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
    expect(events.map((e) => e.type)).toEqual(['user_message', 'assistant_text', 'tool_use']);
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
    instances[0].fail(new Error('sdk exploded'));
    await tick();
    const row = getSession(db, sessionId)!;
    expect(row.state).toBe('error');
    expect(row.errorText).toMatch(/sdk exploded/);
    expect(row.endedAt).not.toBeNull();
  });
});

describe('LiveSession partial messages', () => {
  it('publishes a stream_event to the live bus without appending an event row', async () => {
    const seen: string[] = [];
    bus.onEvent(sessionId, (e) => seen.push(e.type));
    live.start();
    instances[0].emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'he' } },
    });
    await tick();
    expect(seen).toContain('stream_event');
    const rows = listEvents(db, sessionId, 0);
    expect(rows.map((e) => e.type)).not.toContain('stream_event');
    expect(rows.filter((r) => r.type !== 'user_message')).toHaveLength(0);
  });

  it('gives a partial message no sequence number of its own', async () => {
    const seen: number[] = [];
    bus.onEvent(sessionId, (e) => { if (e.type === 'stream_event') seen.push(e.seq); });
    live.start();
    instances[0].emit({ type: 'stream_event', event: { type: 'content_block_delta' } });
    await tick();
    expect(seen).toEqual([0]);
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

  it('tells the supervisor to drop it when it finishes', async () => {
    const dropped: string[] = [];
    const fake = makeFakeQueryFn();
    const s2 = new LiveSession({
      db, bus, queryFn: fake.queryFn, sessionId, agent, prompt: 'p', cwd: '/proj',
      onFinish: (id) => dropped.push(id),
    });
    s2.start();
    await tick();
    fake.instances[0].end();
    await tick();
    expect(dropped).toEqual([sessionId]);
  });

  it('refuses a follow-up on an ended session instead of discarding it', async () => {
    live.start();
    await tick();
    expect(live.say('still listening?')).toBe(true);
    await live.stop();
    expect(live.say('too late')).toBe(false);
    expect(instances[0].sentMessages).toHaveLength(2);
  });

  it('is idempotent on a second stop: one terminal event, one ended_at', async () => {
    live.start();
    await tick();
    await live.stop();
    const after = getSession(db, sessionId)!;
    const terminal = listEvents(db, sessionId, 0).filter((e) => e.type === 'state');
    await live.stop();
    await tick();
    const again = getSession(db, sessionId)!;
    expect(again.state).toBe('done');
    expect(again.endedAt).toBe(after.endedAt);
    expect(listEvents(db, sessionId, 0).filter((e) => e.type === 'state')).toEqual(terminal);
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

describe('LiveSession user messages', () => {
  it('records the start prompt as a user_message event', () => {
    live.start();
    const first = listEvents(db, sessionId, 0)[0];
    expect(first.type).toBe('user_message');
    expect(first.payload).toEqual({ text: 'fix tests' });
  });

  it('records each accepted say as a user_message, and nothing for a refused one', async () => {
    live.start();
    expect(live.say('two')).toBe(true);
    const texts = () => listEvents(db, sessionId, 0)
      .filter((e) => e.type === 'user_message').map((e) => e.payload.text);
    expect(texts()).toEqual(['fix tests', 'two']);
    await live.stop();
    expect(live.say('x')).toBe(false);
    expect(texts()).toEqual(['fix tests', 'two']);
  });
});
