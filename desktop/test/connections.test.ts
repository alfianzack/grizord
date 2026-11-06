import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import type { Secrets } from '../src/secrets.ts';
import {
  ensureConnectionTable, listConnections, getConnection, createConnection,
  updateConnection, deleteConnection, rememberHostKey, revealPassword,
} from '../src/db/connections.ts';

/** Reversible, and deliberately NOT the identity, so a leak is detectable. */
function fakeSecrets(available = true): Secrets {
  return {
    available: () => available,
    seal: (p) => Buffer.from([...Buffer.from(p, 'utf8')].map((b) => b ^ 0x5a)),
    open: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString('utf8'),
  };
}

const base = { name: 'vps', username: 'root', host: '10.0.0.5', port: 22 };

let dir: string;
let file: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grid-agent-conn-'));
  file = join(dir, 'test.db');
  db = new Database(file);
  ensureConnectionTable(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('createConnection', () => {
  it('stores a connection and returns it without any password field', () => {
    const c = createConnection(db, fakeSecrets(), { ...base, password: 'hunter2' });
    expect(c.name).toBe('vps');
    expect(c.port).toBe(22);
    expect(c.hasPassword).toBe(true);
    expect(c.hostKeyFp).toBeNull();
    expect(Object.keys(c)).not.toContain('password');
  });

  it('never writes the plaintext password into the database file', () => {
    createConnection(db, fakeSecrets(), { ...base, password: 'hunter2' });
    db.close();
    const bytes = readFileSync(file);
    expect(bytes.includes(Buffer.from('hunter2', 'utf8'))).toBe(false);
    db = new Database(file);   // reopen so afterEach can close it
  });

  it('refuses to save a password when encryption is unavailable', () => {
    expect(() => createConnection(db, fakeSecrets(false), { ...base, password: 'hunter2' }))
      .toThrow(/encryption/i);
    expect(listConnections(db)).toHaveLength(0);
  });

  it('saves a connection with no password at all', () => {
    const c = createConnection(db, fakeSecrets(false), base);
    expect(c.hasPassword).toBe(false);
  });
});

describe('revealPassword', () => {
  it('unseals the stored password for main', () => {
    const c = createConnection(db, fakeSecrets(), { ...base, password: 'hunter2' });
    expect(revealPassword(db, fakeSecrets(), c.id)).toBe('hunter2');
  });

  it('returns null when none is stored', () => {
    const c = createConnection(db, fakeSecrets(), base);
    expect(revealPassword(db, fakeSecrets(), c.id)).toBeNull();
  });
});

describe('updateConnection', () => {
  it('keeps the stored password when none is supplied', () => {
    const c = createConnection(db, fakeSecrets(), { ...base, password: 'hunter2' });
    const after = updateConnection(db, fakeSecrets(), c.id, { ...base, name: 'renamed' });
    expect(after.name).toBe('renamed');
    expect(after.hasPassword).toBe(true);
    expect(revealPassword(db, fakeSecrets(), c.id)).toBe('hunter2');
  });

  it('clears the password when an empty string is supplied', () => {
    const c = createConnection(db, fakeSecrets(), { ...base, password: 'hunter2' });
    const after = updateConnection(db, fakeSecrets(), c.id, { ...base, password: '' });
    expect(after.hasPassword).toBe(false);
    expect(revealPassword(db, fakeSecrets(), c.id)).toBeNull();
  });

  it('replaces the password when a new one is supplied', () => {
    const c = createConnection(db, fakeSecrets(), { ...base, password: 'hunter2' });
    updateConnection(db, fakeSecrets(), c.id, { ...base, password: 'correct-horse' });
    expect(revealPassword(db, fakeSecrets(), c.id)).toBe('correct-horse');
  });

  it('throws for an id that is not there', () => {
    expect(() => updateConnection(db, fakeSecrets(), 'nope', base)).toThrow(/not found/i);
  });

  it('clears the trusted host key fingerprint when the host changes', () => {
    const c = createConnection(db, fakeSecrets(), base);
    rememberHostKey(db, c.id, 'SHA256:abc');
    const after = updateConnection(db, fakeSecrets(), c.id, { ...base, host: '10.0.0.9' });
    expect(after.hostKeyFp).toBeNull();
  });

  it('clears the trusted host key fingerprint when the port changes', () => {
    const c = createConnection(db, fakeSecrets(), base);
    rememberHostKey(db, c.id, 'SHA256:abc');
    const after = updateConnection(db, fakeSecrets(), c.id, { ...base, port: 2222 });
    expect(after.hostKeyFp).toBeNull();
  });

  it('keeps the trusted host key fingerprint when an unrelated field changes', () => {
    const c = createConnection(db, fakeSecrets(), base);
    rememberHostKey(db, c.id, 'SHA256:abc');
    const after = updateConnection(db, fakeSecrets(), c.id, { ...base, name: 'renamed' });
    expect(after.hostKeyFp).toBe('SHA256:abc');
  });
});

describe('host keys', () => {
  it('remembers a fingerprint against a connection', () => {
    const c = createConnection(db, fakeSecrets(), base);
    rememberHostKey(db, c.id, 'SHA256:abc');
    expect(getConnection(db, c.id)?.hostKeyFp).toBe('SHA256:abc');
  });
});

describe('listConnections and deleteConnection', () => {
  it('lists by name', () => {
    createConnection(db, fakeSecrets(), { ...base, name: 'zulu' });
    createConnection(db, fakeSecrets(), { ...base, name: 'alpha' });
    expect(listConnections(db).map((c) => c.name)).toEqual(['alpha', 'zulu']);
  });

  it('lists by name case-insensitively, so "alpha" does not sort after "Zulu"', () => {
    createConnection(db, fakeSecrets(), { ...base, name: 'Zulu' });
    createConnection(db, fakeSecrets(), { ...base, name: 'alpha' });
    expect(listConnections(db).map((c) => c.name)).toEqual(['alpha', 'Zulu']);
  });

  it('deletes', () => {
    const c = createConnection(db, fakeSecrets(), base);
    deleteConnection(db, c.id);
    expect(listConnections(db)).toHaveLength(0);
  });

  it('is safe to call ensureConnectionTable twice', () => {
    ensureConnectionTable(db);
    expect(listConnections(db)).toEqual([]);
  });
});
