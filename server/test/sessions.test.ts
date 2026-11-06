import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import {
  createSession, getSession, listSessionSummaries, patchSession, findStaleSessions,
} from '../src/db/sessions.ts';
import { appendEvent, listEvents } from '../src/db/events.ts';
import type { NewAgent } from '@grid-agent/shared';

const agentInput: NewAgent = {
  name: 'test-fixer', description: null, cwd: '/proj', systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: null,
};

let db: Database;
let agentId: string;
beforeEach(() => {
  db = openDb(':memory:');
  agentId = createAgent(db, agentInput).id;
});

describe('session repository', () => {
  it('creates a session in the starting state', () => {
    const s = createSession(db, {
      agentId, prompt: 'fix tests', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    expect(s.state).toBe('starting');
    expect(s.turns).toBe(0);
    expect(s.origin).toBe('new');
  });

  it('patches denormalized columns', () => {
    const s = createSession(db, {
      agentId, prompt: 'fix tests', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    patchSession(db, s.id, { state: 'running', currentActivity: 'Bash: npm test', turns: 3 });
    const found = getSession(db, s.id)!;
    expect(found.state).toBe('running');
    expect(found.currentActivity).toBe('Bash: npm test');
    expect(found.turns).toBe(3);
  });

  it('joins the agent name into summaries', () => {
    createSession(db, {
      agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new',
    });
    const [summary] = listSessionSummaries(db);
    expect(summary.agentName).toBe('test-fixer');
  });

  it('finds sessions left live by a crashed process', () => {
    const a = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    const b = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    patchSession(db, a.id, { state: 'running' });
    patchSession(db, b.id, { state: 'done' });
    expect(findStaleSessions(db).map((s) => s.id)).toEqual([a.id]);
  });
});

describe('event log', () => {
  it('assigns per-session sequence numbers starting at 1', () => {
    const s = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    const first = appendEvent(db, s.id, 'state', { state: 'running' });
    const second = appendEvent(db, s.id, 'assistant_text', { text: 'hi' });
    expect([first.seq, second.seq]).toEqual([1, 2]);
  });

  it('replays only events after a cursor', () => {
    const s = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    appendEvent(db, s.id, 'assistant_text', { text: 'a' });
    appendEvent(db, s.id, 'assistant_text', { text: 'b' });
    appendEvent(db, s.id, 'assistant_text', { text: 'c' });
    const after = listEvents(db, s.id, 1);
    expect(after.map((e) => e.payload.text)).toEqual(['b', 'c']);
  });

  it('keeps sequences independent per session', () => {
    const a = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    const b = createSession(db, { agentId, prompt: 'p', cwd: '/proj', parentSessionId: null, origin: 'new' });
    appendEvent(db, a.id, 'state', {});
    const firstOfB = appendEvent(db, b.id, 'state', {});
    expect(firstOfB.seq).toBe(1);
  });
});
