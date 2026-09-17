import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { createSession, getSession } from '../src/db/sessions.ts';
import { listEvents } from '../src/db/events.ts';
import { Bus } from '../src/bus.ts';
import { LiveSession } from '../src/live-session.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { Agent, NewAgent } from '@rowan/shared';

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

  it('sets settingSources to [], so on-disk allow rules cannot bypass canUseTool', () => {
    live.start();
    expect(instances[0].options.settingSources).toEqual([]);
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
    instances[0].fail(new Error('sdk exploded'));
    await tick();
    const row = getSession(db, sessionId)!;
    expect(row.state).toBe('error');
    expect(row.errorText).toMatch(/sdk exploded/);
    expect(row.endedAt).not.toBeNull();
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
