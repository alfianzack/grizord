import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { ensureEditorRootTable, addEditorRoot, getEditorRoot } from '../src/db/editor-roots.ts';
import { ensureProjectTable, listProjects, addProject, removeProject } from '../src/db/projects.ts';

let dir: string;
let a: string;
let b: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grid-agent-projects-'));
  a = join(dir, 'alpha');
  b = join(dir, 'beta');
  mkdirSync(a);
  mkdirSync(b);
  db = new Database(':memory:');
  ensureEditorRootTable(db);
  ensureProjectTable(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('projects', () => {
  it('lists added projects in the order they were added', () => {
    addProject(db, addEditorRoot(db, a).id);
    addProject(db, addEditorRoot(db, b).id);
    const list = listProjects(db);
    expect(list.map((p) => p.name)).toEqual([basename(a), basename(b)]);
    expect(list.every((p) => p.exists)).toBe(true);
  });

  it('adding the same root twice keeps one row and its position', () => {
    const idA = addEditorRoot(db, a).id;
    addProject(db, idA);
    addProject(db, addEditorRoot(db, b).id);
    addProject(db, idA);
    expect(listProjects(db).map((p) => p.id)[0]).toBe(idA);
    expect(listProjects(db)).toHaveLength(2);
  });

  it('marks a project whose folder is gone', () => {
    addProject(db, addEditorRoot(db, a).id);
    rmSync(a, { recursive: true, force: true });
    expect(listProjects(db)[0].exists).toBe(false);
  });

  it('removing a project keeps its editor root', () => {
    const { id } = addEditorRoot(db, a);
    addProject(db, id);
    removeProject(db, id);
    expect(listProjects(db)).toEqual([]);
    expect(getEditorRoot(db, id)).not.toBeNull();
  });

  it('names a folder given with a trailing separator by its last segment', () => {
    const p = addProject(db, addEditorRoot(db, a + '/').id);
    expect(p.name).toBe('alpha');
  });

  it('refuses an unknown root id', () => {
    expect(() => addProject(db, 'nope')).toThrow(/unknown folder/);
  });
});
