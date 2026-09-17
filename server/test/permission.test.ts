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
