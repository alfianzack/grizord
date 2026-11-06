import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Database } from 'better-sqlite3';
import type { EditorRoot } from '@grid-agent/shared';

/**
 * Folders opened in Editor tabs.
 *
 * A tab stores only the id. The path is chosen in main's folder dialog and read
 * back from here, so the renderer never hands main a directory to trust — the
 * same shape as saved SSH connections. Created here rather than in the server's
 * schema.sql for the same reason as `connection`: the HTTP server has no editor.
 */

export function ensureEditorRootTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS editor_root (
      id         TEXT PRIMARY KEY,
      path       TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
  `);
}

export function addEditorRoot(db: Database, path: string): EditorRoot {
  const found = db.prepare('SELECT id FROM editor_root WHERE path = ?').get(path) as
    | { id: string } | undefined;
  const id = found?.id ?? randomUUID();
  if (!found) {
    db.prepare('INSERT INTO editor_root (id, path, created_at) VALUES (?, ?, ?)')
      .run(id, path, Date.now());
  }
  return { id, path, exists: existsSync(path) };
}

export function getEditorRoot(db: Database, id: string): EditorRoot | null {
  const row = db.prepare('SELECT id, path FROM editor_root WHERE id = ?').get(id) as
    | { id: string; path: string } | undefined;
  return row ? { id: row.id, path: row.path, exists: existsSync(row.path) } : null;
}
