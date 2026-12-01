import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { openDb } from '../src/db/index.ts';
import { createSession, patchSession } from '../src/db/sessions.ts';
import { createAgent } from '../src/db/agents.ts';
import { ensureChatAgent, CHAT_AGENT_ID } from '../src/chat-agent.ts';
import {
  listEarlierChats, earlierHistory, projectDirName, readProjectTrusted, lastMessageUuid, type EarlierDeps,
} from '../src/earlier.ts';

let db: Database;
beforeEach(() => {
  db = openDb(':memory:');
  ensureChatAgent(db);
});

type Info = { sessionId: string; summary: string; lastModified: number; customTitle?: string; createdAt?: number };

function deps(over: Partial<{ sessions: Info[]; heads: Record<string, string>; messages: Record<string, unknown[]> }> = {}): EarlierDeps {
  return {
    listSessions: (async () => over.sessions ?? []) as unknown as EarlierDeps['listSessions'],
    getSessionMessages: (async (id: string) => over.messages?.[id] ?? []) as unknown as EarlierDeps['getSessionMessages'],
    readHead: (id) => over.heads?.[id] ?? null,
  };
}

describe('listEarlierChats', () => {
  it('lists newest first with customTitle preferred over summary', async () => {
    const out = await listEarlierChats(db, deps({ sessions: [
      { sessionId: 'a', summary: 'old one', lastModified: 100 },
      { sessionId: 'b', summary: 'auto', customTitle: 'Named', lastModified: 300, createdAt: 50 },
    ] }), '/p');
    expect(out.map((c) => [c.sdkSessionId, c.title])).toEqual([['b', 'Named'], ['a', 'old one']]);
    expect(out[0].createdAt).toBe(50);
    expect(out[1].createdAt).toBeNull();
  });

  it('maps entrypoint cli and claude-vscode to source tags, and unknown to null', async () => {
    const out = await listEarlierChats(db, deps({
      sessions: [
        { sessionId: 'c', summary: 'c', lastModified: 3 },
        { sessionId: 'v', summary: 'v', lastModified: 2 },
        { sessionId: 's', summary: 's', lastModified: 1 },
      ],
      heads: {
        c: '{"type":"user","entrypoint":"cli","x":1}',
        v: '{"entrypoint":"claude-vscode"}',
        s: '{"entrypoint":"sdk-ts"}',
      },
    }), '/p');
    expect(out.map((c) => c.source)).toEqual(['terminal', 'vscode', null]);
  });

  it('does not link a saved agent session, which chat view must never take over', async () => {
    const saved = createAgent(db, {
      name: 'fixer', description: null, cwd: '/p', systemPrompt: null, model: 'm',
      disallowedTools: [], permissionMode: 'default', maxTurns: null,
    });
    const row = createSession(db, { agentId: saved.id, prompt: 'x', cwd: '/p', parentSessionId: null, origin: 'new' });
    patchSession(db, row.id, { sdkSessionId: 'agent-run' });
    const out = await listEarlierChats(db, deps({ sessions: [{ sessionId: 'agent-run', summary: 'a', lastModified: 1 }] }), '/p');
    expect(out[0].gridSessionId).toBeNull();
  });

  it('links a session already in the DB through gridSessionId', async () => {
    const row = createSession(db, { agentId: CHAT_AGENT_ID, prompt: 'x', cwd: '/p', parentSessionId: null, origin: 'new' });
    patchSession(db, row.id, { sdkSessionId: 'known' });
    const out = await listEarlierChats(db, deps({ sessions: [
      { sessionId: 'known', summary: 'k', lastModified: 2 },
      { sessionId: 'other', summary: 'o', lastModified: 1 },
    ] }), '/p');
    expect(out[0].gridSessionId).toBe(row.id);
    expect(out[1].gridSessionId).toBeNull();
  });
});

describe('earlierHistory', () => {
  it('turns user text, assistant text, tool_use and tool_result into events in order', async () => {
    const events = await earlierHistory(deps({ messages: { s1: [
      { type: 'user', message: { role: 'user', content: 'hello' } },
      { type: 'assistant', message: { content: [
        { type: 'text', text: 'hi there' },
        { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } },
      ] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'file' }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'thanks' }] } },
    ] } }), 's1', '/p');
    expect(events.map((e) => e.type)).toEqual(['user_message', 'assistant_text', 'tool_use', 'tool_result', 'user_message']);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(events[0].payload).toEqual({ text: 'hello' });
    expect(events[4].payload).toEqual({ text: 'thanks' });
  });

  it('stops at the message the chat resumed from, so turns added since are not drawn twice', async () => {
    const events = await earlierHistory(deps({ messages: { s1: [
      { type: 'user', uuid: 'u1', message: { content: 'old' } },
      { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'old reply' }] } },
      { type: 'user', uuid: 'u2', message: { content: 'new from chat view' } },
    ] } }), 's1', '/p', 'a1');
    expect(events.map((e) => e.payload.text)).toEqual(['old', 'old reply']);
  });

  it('returns [] for an unknown session', async () => {
    expect(await earlierHistory(deps(), 'nope', '/p')).toEqual([]);
  });
});

describe('projectDirName', () => {
  it('encodes a Windows cwd the way Claude Code names project folders', () => {
    expect(projectDirName(String.raw`C:\Users\alfia\Documents\fahmi\project\produk\grizord`))
      .toBe('C--Users-alfia-Documents-fahmi-project-produk-grizord');
    expect(projectDirName('/home/a.b/x_y')).toBe('-home-a-b-x-y');
  });
});

describe('readProjectTrusted', () => {
  function config(projects: Record<string, unknown>): string {
    const file = join(mkdtempSync(join(tmpdir(), 'trust-')), '.claude.json');
    writeFileSync(file, JSON.stringify({ projects }));
    return file;
  }

  it('is true only for a folder whose trust question was accepted, matching Windows paths', () => {
    const file = config({ 'C:/work/alpha': { hasTrustDialogAccepted: true }, 'C:/work/beta': { hasTrustDialogAccepted: false } });
    expect(readProjectTrusted(String.raw`C:\work\alpha`, file)).toBe(true);
    expect(readProjectTrusted('c:/work/alpha/', file)).toBe(true);
    expect(readProjectTrusted(String.raw`C:\work\beta`, file)).toBe(false);
    expect(readProjectTrusted(String.raw`C:\work\gamma`, file)).toBe(false);
  });

  it('is false when the config cannot be read', () => {
    expect(readProjectTrusted('/x', join(tmpdir(), 'no-such-dir-xyz', '.claude.json'))).toBe(false);
  });
});

describe('lastMessageUuid', () => {
  it('returns the id of the newest message, or null for an unknown session', async () => {
    const d = deps({ messages: { s: [{ type: 'user', uuid: 'u1', message: {} }, { type: 'assistant', uuid: 'a9', message: {} }] } });
    expect(await lastMessageUuid(d, 's', '/p')).toBe('a9');
    expect(await lastMessageUuid(d, 'none', '/p')).toBeNull();
  });
});
