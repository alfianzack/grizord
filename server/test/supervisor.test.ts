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
