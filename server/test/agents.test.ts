import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createAgent, listAgents, getAgent, updateAgent, deleteAgent } from '../src/db/agents.ts';
import type { NewAgent } from '@grid-agent/shared';
import { ensureChatAgent, CHAT_AGENT_ID, isChatAgent } from '../src/chat-agent.ts';

const input: NewAgent = {
  name: 'test-fixer',
  description: 'fixes failing tests',
  cwd: '/proj/api',
  systemPrompt: null,
  model: 'claude-opus-5',
  disallowedTools: ['WebFetch'],
  permissionMode: 'default',
  maxTurns: 20,
};

let db: Database;
beforeEach(() => {
  db = openDb(':memory:');
});

describe('agent repository', () => {
  it('round-trips an agent including its JSON tool list', () => {
    const created = createAgent(db, input);
    expect(created.id).toBeTruthy();
    const found = getAgent(db, created.id);
    expect(found?.name).toBe('test-fixer');
    expect(found?.disallowedTools).toEqual(['WebFetch']);
    expect(found?.maxTurns).toBe(20);
  });

  it('lists agents', () => {
    createAgent(db, input);
    createAgent(db, { ...input, name: 'doc-writer' });
    expect(listAgents(db).map((a) => a.name).sort()).toEqual(['doc-writer', 'test-fixer']);
  });

  it('updates an agent and bumps updatedAt', () => {
    const created = createAgent(db, input);
    const updated = updateAgent(db, created.id, { ...input, name: 'renamed' });
    expect(updated.name).toBe('renamed');
    expect(updated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
  });

  it('deletes an agent', () => {
    const created = createAgent(db, input);
    deleteAgent(db, created.id);
    expect(getAgent(db, created.id)).toBeNull();
  });

  it('rejects a permission mode that would suppress permission cards at the db level', () => {
    expect(() => createAgent(db, { ...input, permissionMode: 'bypassPermissions' as never }))
      .toThrow(/CHECK constraint/i);
  });

  it('returns null for an unknown id', () => {
    expect(getAgent(db, 'nope')).toBeNull();
  });
});

describe('built-in chat agent', () => {
  it('ensureChatAgent is idempotent and hidden from listAgents', () => {
    const a = ensureChatAgent(db);
    const b = ensureChatAgent(db);
    expect(a.id).toBe(CHAT_AGENT_ID);
    expect(b).toEqual(a);
    expect(getAgent(db, CHAT_AGENT_ID)?.name).toBe('Claude (chat)');
    expect(isChatAgent(a)).toBe(true);
    createAgent(db, input);
    expect(listAgents(db).map((x) => x.id)).not.toContain(CHAT_AGENT_ID);
    expect(listAgents(db)).toHaveLength(1);
  });
});
