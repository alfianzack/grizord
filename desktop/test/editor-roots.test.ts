import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { ensureEditorRootTable, addEditorRoot, getEditorRoot } from '../src/db/editor-roots.ts';

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grid-agent-roots-'));
  db = new Database(':memory:');
  ensureEditorRootTable(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('editor roots', () => {
  it('stores a folder and looks it up by id', () => {
    const root = addEditorRoot(db, dir);
    expect(getEditorRoot(db, root.id)).toEqual({ id: root.id, path: dir, exists: true });
  });

  it('reuses the row when the same folder is picked again', () => {
    expect(addEditorRoot(db, dir).id).toBe(addEditorRoot(db, dir).id);
  });

  it('reports a folder that has since disappeared', () => {
    const root = addEditorRoot(db, dir);
    rmSync(dir, { recursive: true, force: true });
    expect(getEditorRoot(db, root.id)?.exists).toBe(false);
  });

  it('returns null for an unknown id', () => {
    expect(getEditorRoot(db, 'nope')).toBeNull();
  });
});
