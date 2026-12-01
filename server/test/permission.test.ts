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
import type { Agent, NewAgent, PendingRequest } from '@grid-agent/shared';

type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  opts: { signal: AbortSignal; suggestions?: unknown[] },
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

/** Request ids in the order their request events were recorded. */
function requestIds(): string[] {
  return listEvents(db, sessionId, 0)
    .filter((e) => e.type === 'permission_request' || e.type === 'question_request')
    .map((e) => e.payload.requestId as string);
}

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
    expect(live.resolvePermission(requestIds()[0], 'allow')).toBe(true);
    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm test' },
    });
  });

  it('resolves deny with the operator message', async () => {
    const pending = callCanUseTool();
    await tick();
    live.resolvePermission(requestIds()[0], 'deny', 'do not delete that');
    await expect(pending).resolves.toEqual({
      behavior: 'deny',
      message: 'do not delete that',
    });
  });

  it('returns to running after a decision', async () => {
    void callCanUseTool();
    await tick();
    live.resolvePermission(requestIds()[0], 'allow');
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
    // Record the settle in the same ordered log FakeQuery uses for
    // 'interrupt', so a stop() that reordered settle-then-interrupt would
    // make this assertion fail instead of only the final-state checks below.
    pending.then(() => instances[0].actions.push('settled'));
    await live.stop();
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(instances[0].interrupted).toBe(true);
    expect(instances[0].actions).toEqual(['settled', 'interrupt']);
  });

  it('reports false when nothing is parked', () => {
    expect(live.resolvePermission('01ANYIDATALL', 'allow')).toBe(false);
  });

  it('CRITICAL: an abort clears the park, so a later resolvePermission is a no-op', async () => {
    const controller = new AbortController();
    const fn = instances[0].options.canUseTool as CanUseTool;
    const pending = fn('Bash', { command: 'sleep 1' }, { signal: controller.signal });
    await tick();
    controller.abort();
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    await tick();

    const eventsBefore = listEvents(db, sessionId, 0);
    const stateBefore = getSession(db, sessionId)!.state;

    expect(live.resolvePermission(requestIds()[0], 'allow')).toBe(false);
    await tick();

    const eventsAfter = listEvents(db, sessionId, 0);
    // The abort itself already recorded its deny resolution; the point here is
    // that the operator's late call added nothing on top of it.
    expect(eventsAfter).toEqual(eventsBefore);
    expect(eventsAfter.filter((e) => e.type === 'permission_resolved')).toHaveLength(1);
    expect(getSession(db, sessionId)!.state).toBe(stateBefore);
  });

  it('IMPORTANT: settles an outstanding park as deny when the stream fails, and clears it', async () => {
    const pending = callCanUseTool();
    await tick();
    instances[0].fail(new Error('sdk exploded'));
    await tick();
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(live.resolvePermission(requestIds()[0], 'allow')).toBe(false);
    expect(getSession(db, sessionId)!.state).toBe('error');
  });
});

describe('unpark paths leave no dangling request in the transcript', () => {
  it('records a deny resolution when the abort signal fires', async () => {
    const controller = new AbortController();
    const fn = instances[0].options.canUseTool as CanUseTool;
    const pending = fn('Bash', { command: 'sleep 1' }, { signal: controller.signal });
    await tick();
    controller.abort();
    await pending;
    await tick();
    const resolved = listEvents(db, sessionId, 0).filter((e) => e.type === 'permission_resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0].payload).toMatchObject({ decision: 'deny', requestId: requestIds()[0] });
    expect(String(resolved[0].payload.reason)).toMatch(/abort/i);
  });

  it('records a deny resolution for each park the session ends on', async () => {
    void callCanUseTool('Bash', { command: 'first' });
    void callCanUseTool('AskUserQuestion', { questions: [] });
    await tick();
    instances[0].fail(new Error('sdk exploded'));
    await tick();
    const types = listEvents(db, sessionId, 0).map((e) => e.type);
    expect(types).toContain('permission_resolved');
    expect(types).toContain('question_resolved');
  });

  it('records a deny resolution when the operator stops the session', async () => {
    void callCanUseTool();
    await tick();
    await live.stop();
    await tick();
    const resolved = listEvents(db, sessionId, 0).filter((e) => e.type === 'permission_resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0].payload).toMatchObject({ decision: 'deny' });
    expect(String(resolved[0].payload.reason)).toMatch(/stopped/i);
  });
});

describe('parallel parks (two tool_use blocks in one assistant message)', () => {
  it('keeps both requests reachable and settles each one independently', async () => {
    const a = callCanUseTool('Bash', { command: 'npm test' });
    const b = callCanUseTool('Read', { file_path: '/a/b.ts' });
    await tick();

    const [idA, idB] = requestIds();
    expect(idA).toBeTruthy();
    expect(idB).toBeTruthy();
    expect(idA).not.toBe(idB);

    let bSettled = false;
    void b.then(() => { bSettled = true; });

    // Approving A must settle A, with A's own input - not B's.
    expect(live.resolvePermission(idA, 'allow')).toBe(true);
    await expect(a).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'npm test' },
    });
    await tick();
    expect(bSettled).toBe(false);
    // One outstanding permission remains, so the badge must stay up.
    expect(getSession(db, sessionId)!.state).toBe('awaiting_permission');

    expect(live.resolvePermission(idB, 'deny', 'not that file')).toBe(true);
    await expect(b).resolves.toEqual({ behavior: 'deny', message: 'not that file' });
    await tick();
    expect(getSession(db, sessionId)!.state).toBe('running');
  });

  it('CRITICAL: the summary published after one decision points at the sibling, not the decided request', async () => {
    const a = callCanUseTool('Bash', { command: 'npm test' });
    const b = callCanUseTool('Read', { file_path: '/a/b.ts' });
    await tick();
    const [idA, idB] = requestIds();

    const published: (PendingRequest | null)[] = [];
    bus.onSummary((s) => published.push(s.pendingRequest));

    expect(live.resolvePermission(idA, 'allow')).toBe(true);
    await tick();

    // Recording the resolution while the decided park was still in the map
    // republished the request the operator had just settled, and the state
    // never changes (a permission is still parked) so #syncParkState publishes
    // nothing on top of it. The dashboard would keep showing the dead card and
    // a second Approve would 409 on its stale id.
    expect(published.length).toBeGreaterThan(0);
    expect(published.every((pr) => pr?.requestId === idB)).toBe(true);
    expect(published.at(-1)).toMatchObject({ requestId: idB, toolName: 'Read' });

    live.resolvePermission(idB, 'deny');
    await Promise.all([a, b]);
  });

  it('CRITICAL: stop() settles every outstanding park, not just the newest', async () => {
    const a = callCanUseTool('Bash', { command: 'first' });
    const b = callCanUseTool('Bash', { command: 'second' });
    await tick();
    await live.stop();
    // If either promise were stranded the SDK would await it forever and the
    // session could never end; these awaits would hang the test.
    await expect(a).resolves.toMatchObject({ behavior: 'deny' });
    await expect(b).resolves.toMatchObject({ behavior: 'deny' });
    expect(getSession(db, sessionId)!.state).toBe('done');
  });

  it('settles every outstanding park when the stream fails', async () => {
    const a = callCanUseTool('Bash', { command: 'first' });
    const b = callCanUseTool('Bash', { command: 'second' });
    await tick();
    instances[0].fail(new Error('sdk exploded'));
    await tick();
    await expect(a).resolves.toMatchObject({ behavior: 'deny' });
    await expect(b).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('refuses an unknown or already-settled requestId', async () => {
    const a = callCanUseTool();
    await tick();
    const [idA] = requestIds();
    expect(live.resolvePermission('01NOTAREALREQUESTID', 'allow')).toBe(false);
    expect(live.resolvePermission(idA, 'allow')).toBe(true);
    // Stale: the same id a second time must not settle anything.
    expect(live.resolvePermission(idA, 'allow')).toBe(false);
    await a;
  });

  it('refuses to answer a permission park through the question path', async () => {
    const a = callCanUseTool();
    await tick();
    expect(live.resolveQuestion(requestIds()[0], { q: 'a' })).toBe(false);
    live.resolvePermission(requestIds()[0], 'deny');
    await a;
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

  it('publishes the sibling question after the first of two is answered', async () => {
    const second = [{
      question: 'Which reporter?', header: 'Reporter',
      options: [{ label: 'dot', description: 'terse' }], multiSelect: false,
    }];
    const a = callCanUseTool('AskUserQuestion', { questions });
    const b = callCanUseTool('AskUserQuestion', { questions: second });
    await tick();
    const [idA, idB] = requestIds();

    const published: (PendingRequest | null)[] = [];
    bus.onSummary((s) => published.push(s.pendingRequest));

    expect(live.resolveQuestion(idA, { 'Which test runner?': 'vitest' })).toBe(true);
    await tick();

    expect(published.length).toBeGreaterThan(0);
    expect(published.every((pr) => pr?.requestId === idB)).toBe(true);
    expect(published.at(-1)).toMatchObject({ requestId: idB, questions: second });

    live.resolveQuestion(idB, { 'Which reporter?': 'dot' });
    await Promise.all([a, b]);
  });

  it('answers by echoing questions alongside the answers map', async () => {
    const pending = callCanUseTool('AskUserQuestion', { questions });
    await tick();
    expect(live.resolveQuestion(requestIds()[0], { 'Which test runner?': 'vitest' })).toBe(true);
    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { questions, answers: { 'Which test runner?': 'vitest' } },
    });
  });
});

describe('allow always', () => {
  const rule = {
    type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
    behavior: 'allow', destination: 'localSettings',
  };
  const dirs = { type: 'addDirectories', directories: ['/proj'], destination: 'session' };
  const editsMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' };

  /** A chat-agent session: only chat view offers Allow always. */
  function chatLive(): { live: LiveSession; q: FakeQuery } {
    const chatAgent = ensureChatAgent(db);
    const id = createSession(db, {
      agentId: chatAgent.id, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new',
    }).id;
    const fake = makeFakeQueryFn();
    const l = new LiveSession({ db, bus, queryFn: fake.queryFn, sessionId: id, agent: chatAgent, prompt: 'p', cwd: '/proj' });
    l.start();
    return { live: l, q: fake.instances[0] };
  }
  function parkOn(q: FakeQuery, tool: string, sugg: unknown[] | undefined): Promise<Record<string, unknown>> {
    const fn = q.options.canUseTool as CanUseTool;
    return fn(tool, { command: 'npm test' }, { signal: new AbortController().signal, suggestions: sugg });
  }

  it('passes the rule suggestions back, without switching the session to accept every edit', async () => {
    const { live: l, q } = chatLive();
    const pending = parkOn(q, 'Bash', [rule, dirs, editsMode]);
    await tick();
    const req = l.pendingRequest!;
    expect(req.canAlwaysAllow).toBe(true);
    expect(req.alwaysLabel).toBe('Allow always');
    expect(l.resolvePermission(req.requestId, 'allow', undefined, true)).toBe(true);
    await expect(pending).resolves.toEqual({
      behavior: 'allow', updatedInput: { command: 'npm test' }, updatedPermissions: [rule, dirs],
    });
  });

  it('labels an edits-only suggestion for what it does: every edit for this session', async () => {
    const { live: l, q } = chatLive();
    const pending = parkOn(q, 'Write', [editsMode]);
    await tick();
    expect(l.pendingRequest!.alwaysLabel).toBe('Allow all edits this session');
    l.resolvePermission(l.pendingRequest!.requestId, 'allow', undefined, true);
    await expect(pending).resolves.toMatchObject({ updatedPermissions: [editsMode] });
  });

  it('plain allow sends no updatedPermissions', async () => {
    const { live: l, q } = chatLive();
    const pending = parkOn(q, 'Bash', [rule]);
    await tick();
    l.resolvePermission(l.pendingRequest!.requestId, 'allow');
    expect(await pending).not.toHaveProperty('updatedPermissions');
  });

  it('is never offered on a saved agent, and always is ignored there', async () => {
    const fn = instances[0].options.canUseTool as CanUseTool;
    const pending = fn('Bash', { command: 'npm test' }, { signal: new AbortController().signal, suggestions: [rule] });
    await tick();
    const req = live.pendingRequest!;
    expect(req.canAlwaysAllow).toBe(false);
    expect(req.alwaysLabel).toBeNull();
    live.resolvePermission(req.requestId, 'allow', undefined, true);
    expect(await pending).not.toHaveProperty('updatedPermissions');
  });

  it('canAlwaysAllow is false when the SDK offered no suggestions', async () => {
    const { live: l, q } = chatLive();
    void parkOn(q, 'Bash', undefined);
    await tick();
    expect(l.pendingRequest!.canAlwaysAllow).toBe(false);
  });
});

describe('interrupt', () => {
  it('settles parks before interrupting, keeps the session open, and say still delivers', async () => {
    instances[0].endOnInterrupt = false;
    const pending = callCanUseTool();
    await tick();
    pending.then(() => instances[0].actions.push('settled'));
    expect(await live.interrupt()).toBe(true);
    await tick();
    expect(instances[0].actions).toEqual(['settled', 'interrupt']);
    await expect(pending).resolves.toMatchObject({ behavior: 'deny', message: 'Interrupted by operator' });
    expect(live.state).toBe('awaiting_input');
    expect(live.ended).toBe(false);
    expect(live.say('next')).toBe(true);
    await tick();
    expect(instances[0].sentMessages.at(-1)).toMatchObject({ message: { content: 'next' } });
  });

  it('returns false once the session has ended', async () => {
    await live.stop();
    expect(await live.interrupt()).toBe(false);
  });
});
