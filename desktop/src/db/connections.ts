import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Connection, ConnectionInput } from '@grid-agent/shared';
import type { Secrets } from '../secrets.ts';

/**
 * Saved SSH connections.
 *
 * This table is created here rather than in the server's schema.sql: the server
 * also runs standalone over HTTP and has no business knowing about SSH. The
 * password column holds ciphertext from `Secrets` and nothing else — see the
 * test that greps the database file for the plaintext.
 */

interface Row {
  id: string;
  name: string;
  username: string;
  host: string;
  port: number;
  password_sealed: Buffer | null;
  host_key_fp: string | null;
  created_at: number;
  updated_at: number;
}

function toConnection(r: Row): Connection {
  return {
    id: r.id,
    name: r.name,
    username: r.username,
    host: r.host,
    port: r.port,
    hasPassword: r.password_sealed !== null,
    hostKeyFp: r.host_key_fp,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function ensureConnectionTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS connection (
      id              TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      username        TEXT NOT NULL,
      host            TEXT NOT NULL,
      port            INTEGER NOT NULL,
      password_sealed BLOB,
      host_key_fp     TEXT,
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );
  `);
}

/** Ciphertext for a password, or null for none. Refuses a plaintext fallback. */
function seal(secrets: Secrets, password: string): Buffer {
  if (!secrets.available()) {
    throw new Error(
      'password encryption is unavailable on this machine; save the connection without a password',
    );
  }
  return secrets.seal(password);
}

export function createConnection(
  db: Database, secrets: Secrets, input: ConnectionInput,
): Connection {
  const sealed = input.password ? seal(secrets, input.password) : null;
  const now = Date.now();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO connection
       (id, name, username, host, port, password_sealed, host_key_fp, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(id, input.name, input.username, input.host, input.port, sealed, now, now);
  return getConnection(db, id)!;
}

export function getConnection(db: Database, id: string): Connection | null {
  const row = db.prepare('SELECT * FROM connection WHERE id = ?').get(id) as Row | undefined;
  return row ? toConnection(row) : null;
}

export function listConnections(db: Database): Connection[] {
  const rows = db.prepare('SELECT * FROM connection ORDER BY name COLLATE NOCASE').all() as Row[];
  return rows.map(toConnection);
}

/**
 * An absent `password` keeps what is stored; '' clears it; anything else
 * replaces it. The renderer can never read the current one, so "leave it alone"
 * has to be expressible without sending it back and forth.
 */
export function updateConnection(
  db: Database, secrets: Secrets, id: string, input: ConnectionInput,
): Connection {
  const existing = db.prepare('SELECT * FROM connection WHERE id = ?').get(id) as Row | undefined;
  if (!existing) throw new Error(`connection not found: ${id}`);

  const sealed = input.password === undefined
    ? existing.password_sealed
    : input.password === ''
      ? null
      : seal(secrets, input.password);

  // A changed host or port invalidates any trusted fingerprint: it fails
  // closed today (a stale fp refuses a perfectly innocent reconnect after the
  // operator moves the server), and a different target deserves a fresh
  // trust-on-first-use prompt rather than a comparison against the old one.
  // `host` and `port` bare below read the PRE-update row — SQLite evaluates
  // every SET expression in an UPDATE against the old values, so this compares
  // the stored target to the new one rather than the new one to itself.
  db.prepare(
    `UPDATE connection
        SET name = ?, username = ?, host = ?, port = ?, password_sealed = ?,
            host_key_fp = CASE WHEN host <> ? OR port <> ? THEN NULL ELSE host_key_fp END,
            updated_at = ?
      WHERE id = ?`,
  ).run(
    input.name, input.username, input.host, input.port, sealed,
    input.host, input.port, Date.now(), id,
  );
  return getConnection(db, id)!;
}

export function deleteConnection(db: Database, id: string): void {
  db.prepare('DELETE FROM connection WHERE id = ?').run(id);
}

export function rememberHostKey(db: Database, id: string, fp: string): void {
  db.prepare('UPDATE connection SET host_key_fp = ?, updated_at = ? WHERE id = ?')
    .run(fp, Date.now(), id);
}

/**
 * Main-process only. The returned string must not be logged, persisted, or sent
 * over IPC to the renderer.
 */
export function revealPassword(db: Database, secrets: Secrets, id: string): string | null {
  const row = db.prepare('SELECT password_sealed FROM connection WHERE id = ?').get(id) as
    { password_sealed: Buffer | null } | undefined;
  if (!row?.password_sealed) return null;
  return secrets.open(row.password_sealed);
}
