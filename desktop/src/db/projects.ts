import { basename } from 'node:path';
import type { Database } from 'better-sqlite3';
import type { Project } from '@grid-agent/shared';
import { getEditorRoot } from './editor-roots.ts';

/**
 * Folders pinned in the sidebar, in the order the user added them.
 *
 * A project is an editor root plus a position: the path stays in `editor_root`
 * so main remains the only place a directory is chosen and resolved. Removing a
 * project drops only this row — other tabs may still hold the root's id.
 */

export function ensureProjectTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project (
      root_id  TEXT PRIMARY KEY REFERENCES editor_root(id),
      position INTEGER NOT NULL,
      added_at INTEGER NOT NULL
    );
  `);
}

/** Last path segment, ignoring trailing separators so `C:\work\api\` is `api`. */
function folderName(path: string): string {
  const trimmed = path.replace(/[\/]+$/, '');
  return basename(trimmed) || trimmed;
}

function toProject(root: { id: string; path: string; exists: boolean }): Project {
  return { id: root.id, name: folderName(root.path), path: root.path, exists: root.exists };
}

export function listProjects(db: Database): Project[] {
  const rows = db
    .prepare('SELECT root_id FROM project ORDER BY position')
    .all() as { root_id: string }[];
  const projects: Project[] = [];
  for (const row of rows) {
    const root = getEditorRoot(db, row.root_id);
    if (root) projects.push(toProject(root));
  }
  return projects;
}

export function addProject(db: Database, rootId: string): Project {
  const root = getEditorRoot(db, rootId);
  if (!root) throw new Error('unknown folder');
  // INSERT OR IGNORE keeps the existing row, so re-adding never moves a project.
  db.prepare(
    `INSERT OR IGNORE INTO project (root_id, position, added_at)
     VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM project), ?)`,
  ).run(rootId, Date.now());
  return toProject(root);
}

export function removeProject(db: Database, rootId: string): void {
  db.prepare('DELETE FROM project WHERE root_id = ?').run(rootId);
}
