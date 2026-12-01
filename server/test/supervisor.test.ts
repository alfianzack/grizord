import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { createSession, getSession, patchSession } from '../src/db/sessions.ts';
import { Bus } from '../src/bus.ts';
import { Supervisor } from '../src/supervisor.ts';
import { makeFakeQueryFn, type FakeQuery } from './fake-query.ts';
import type { NewAgent } from '@grid-agent/shared';
import { listEvents } from '../src/db/events.ts';
import { ensureChatAgent, CHAT_AGENT_ID } from '../src/chat-agent.ts';
import { chainOf, chatHistory } from '../src/chat-history.ts';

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

  it('evicts a finished session from the live map', async () => {
    const s = sup.start({ agentId, prompt: 'go' });
    expect(sup.get(s.id)).toBeDefined();
    instances[0].end();
    await new Promise((r) => setTimeout(r, 5));
    expect(sup.get(s.id)).toBeUndefined();
    expect(getSession(db, s.id)!.state).toBe('done');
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

describe('chat sessions', () => {
  beforeEach(() => { ensureChatAgent(db); });

  it('resumeSdkSessionId passes resume through and records resumed_from first', () => {
    const s = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'go on', cwd: '/p', resumeSdkSessionId: 'ext-1' });
    expect(instances[0].options.resume).toBe('ext-1');
    expect(s.origin).toBe('resumed');
    const events = listEvents(db, s.id, 0);
    expect(events[0]).toMatchObject({ type: 'state', payload: { subtype: 'resumed_from', sdkSessionId: 'ext-1' } });
    expect(events[1]).toMatchObject({ type: 'user_message', payload: { text: 'go on' } });
  });

  it('refuses resumeSdkSessionId together with resumeOf', () => {
    const parent = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p' });
    expect(() => sup.start({
      agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: parent.id, resumeSdkSessionId: 'x',
    })).toThrow(/only one of/);
  });

  it('continuing a chat whose parent never got an sdk id starts fresh and keeps the parent link', async () => {
    const parent = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p' });
    await sup.get(parent.id)!.stop();
    const child = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: parent.id });
    expect(instances[1].options).not.toHaveProperty('resume');
    expect(child.parentSessionId).toBe(parent.id);
  });

  it('a saved agent resuming such a parent still throws', () => {
    const parent = sup.start({ agentId, prompt: 'a' });
    expect(() => sup.start({ agentId, prompt: 'b', resumeOf: parent.id })).toThrow(/no sdk session id/);
  });

  it('resumes from the nearest ancestor that has an sdk id, not just the parent', async () => {
    const a = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p' });
    patchSession(db, a.id, { sdkSessionId: 'sdk-a' });
    await sup.get(a.id)!.stop();
    const b = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: a.id });
    patchSession(db, b.id, { sdkSessionId: null as unknown as string });
    await sup.get(b.id)!.stop();
    sup.start({ agentId: CHAT_AGENT_ID, prompt: 'c', cwd: '/p', resumeOf: b.id });
    expect(instances[2].options.resume).toBe('sdk-a');
  });

  it('falls back to the earlier session the first session of the chat resumed', async () => {
    const a = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p', resumeSdkSessionId: 'ext-7' });
    await sup.get(a.id)!.stop();
    sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: a.id });
    expect(instances[1].options.resume).toBe('ext-7');
  });

  it('refuses to resume a Claude Code session another live session is writing', () => {
    const a = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p', resumeSdkSessionId: 'ext-1' });
    patchSession(db, a.id, { sdkSessionId: 'ext-1' });
    expect(() => sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeSdkSessionId: 'ext-1' }))
      .toThrow(/still running/);
    expect(() => sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: a.id }))
      .toThrow(/still running/);
  });

  it('records where in the earlier session the chat picked up', () => {
    const a = sup.start({
      agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p', resumeSdkSessionId: 'ext-2', resumeSdkUpTo: 'uuid-9',
    });
    expect(chatHistory(db, a.id)[0]).toMatchObject({ resumedFromSdk: 'ext-2', resumedUpTo: 'uuid-9' });
  });

  it('chainOf walks parents root-first', async () => {
    const a = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p' });
    patchSession(db, a.id, { sdkSessionId: 'sdk-a' });
    await sup.get(a.id)!.stop();
    const b = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: a.id });
    await sup.get(b.id)!.stop();
    const c = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'c', cwd: '/p', resumeOf: b.id });
    expect(chainOf(db, c.id).map((x) => x.id)).toEqual([a.id, b.id, c.id]);
  });

  it('chatHistory returns one segment per session with its events and resumedFromSdk', async () => {
    const a = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'a', cwd: '/p', resumeSdkSessionId: 'ext-9' });
    await sup.get(a.id)!.stop();
    const b = sup.start({ agentId: CHAT_AGENT_ID, prompt: 'b', cwd: '/p', resumeOf: a.id });
    const segs = chatHistory(db, b.id);
    expect(segs.map((x) => x.session.id)).toEqual([a.id, b.id]);
    expect(segs[0].resumedFromSdk).toBe('ext-9');
    expect(segs[1].resumedFromSdk).toBeNull();
    expect(segs[1].events.find((e) => e.type === 'user_message')?.payload.text).toBe('b');
  });
});
