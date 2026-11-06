import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { ensureEditorRootTable, addEditorRoot } from '../src/db/editor-roots.ts';
import { ensureProjectTable, addProject } from '../src/db/projects.ts';
import { startChat, createProjectTerminal, type WorkspaceDeps } from '../src/workspace-service.ts';

let dir: string;
let db: Db;
let projectId: string;
let calls: Array<string[]>;
let onPath: boolean;
let uuid: number;

function deps(): WorkspaceDeps {
  return {
    db,
    ptys: {
      createTerminal: (id, cwd) => { calls.push(['terminal', id, cwd]); },
      createChat: (id, cwd, program) => { calls.push(['chat', id, cwd, program]); },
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
