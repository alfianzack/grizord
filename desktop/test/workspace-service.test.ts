import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { ensureEditorRootTable, addEditorRoot } from '../src/db/editor-roots.ts';
import { ensureProjectTable, addProject } from '../src/db/projects.ts';
import { startChat, createProjectTerminal, deliverFirstMessage, pasteIntoChat, type WorkspaceDeps } from '../src/workspace-service.ts';

let dir: string;
let db: Db;
let projectId: string;
let calls: Array<string[]>;
let onPath: boolean;
let uuid: number;
let ready: boolean;

function deps(): WorkspaceDeps {
  return {
    db,
    ptys: {
      createTerminal: (id, cwd) => { calls.push(['terminal', id, cwd]); },
      createChat: (id, cwd, program) => { calls.push(['chat', id, cwd, program]); },
      waitForOutput: async (id, marker, opts) => {
        calls.push(['wait', id, marker.source, String(opts.timeoutMs)]);
        return ready;
      },
      paste: (id, text) => { calls.push(['paste', id, text]); },
    },
    env: { PATH: '/bin' },
    platform: 'linux',
    exists: (p) => onPath && p === '/bin/claude',
    newId: () => `uuid-${++uuid}`,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grid-agent-workspace-'));
  db = new Database(':memory:');
  ensureEditorRootTable(db);
  ensureProjectTable(db);
  projectId = addProject(db, addEditorRoot(db, dir).id).id;
  calls = [];
  onPath = true;
  uuid = 0;
  ready = true;
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('startChat', () => {
  it('starts claude in the project folder', () => {
    const r = startChat(deps(), projectId, 'claude');
    expect(r).toEqual({ chatId: 'chat:uuid-1', cwd: dir });
    expect(calls).toEqual([['chat', 'chat:uuid-1', dir, 'claude']]);
  });

  it('refuses an unknown agent and spawns nothing', () => {
    expect(() => startChat(deps(), projectId, 'rm -rf')).toThrow(/unknown agent: rm -rf/);
    expect(calls).toEqual([]);
  });

  it('refuses when the agent is not on PATH', () => {
    onPath = false;
    expect(() => startChat(deps(), projectId, 'claude')).toThrow(/Claude was not found on PATH/);
    expect(calls).toEqual([]);
  });

  it('refuses a project whose folder is gone', () => {
    rmSync(dir, { recursive: true, force: true });
    expect(() => startChat(deps(), projectId, 'claude')).toThrow(/folder no longer exists/);
    expect(calls).toEqual([]);
  });

  it('refuses an unknown project', () => {
    expect(() => startChat(deps(), 'nope', 'claude')).toThrow(/this project is no longer known/);
    expect(calls).toEqual([]);
  });
});

describe('createProjectTerminal', () => {
  it('opens a project terminal in its folder', () => {
    const r = createProjectTerminal(deps(), projectId);
    expect(r).toEqual({ terminalId: 'term:uuid-1', cwd: dir });
    expect(calls).toEqual([['terminal', 'term:uuid-1', dir]]);
  });

  it('refuses an unknown project', () => {
    expect(() => createProjectTerminal(deps(), 'nope')).toThrow(/no longer known/);
  });
});

describe('deliverFirstMessage', () => {
  it('pastes the task once claude is ready', async () => {
    await expect(deliverFirstMessage(deps(), 'chat:1', 'claude', 'fix it')).resolves.toBe('delivered');
    expect(calls).toEqual([['wait', 'chat:1', '─{10,}❯|\\?forshortcuts', '20000'], ['paste', 'chat:1', 'fix it']]);
  });

  it('pastes nothing and reports timed-out when claude never becomes ready', async () => {
    ready = false;
    await expect(deliverFirstMessage(deps(), 'chat:1', 'claude', 'fix it')).resolves.toBe('timed-out');
    expect(calls.some((c) => c[0] === 'paste')).toBe(false);
  });

  it('refuses an unknown agent without waiting', async () => {
    await expect(deliverFirstMessage(deps(), 'chat:1', 'rm -rf', 'x')).rejects.toThrow(/unknown agent/);
    expect(calls).toEqual([]);
  });

  it('refuses a non-chat id', async () => {
    await expect(deliverFirstMessage(deps(), 'term:1', 'claude', 'x')).rejects.toThrow(/not a chat/);
    expect(calls).toEqual([]);
  });

  it('treats blank text as nothing to deliver', async () => {
    await expect(deliverFirstMessage(deps(), 'chat:1', 'claude', '  \n')).resolves.toBe('delivered');
    expect(calls).toEqual([]);
  });
});

describe('pasteIntoChat', () => {
  it('pastes into a chat id and refuses anything else', () => {
    pasteIntoChat(deps(), 'chat:1', 'go');
    expect(calls).toEqual([['paste', 'chat:1', 'go']]);
    calls = [];
    expect(() => pasteIntoChat(deps(), 'term:1', 'go')).toThrow(/not a chat/);
    expect(calls).toEqual([]);
  });
});
