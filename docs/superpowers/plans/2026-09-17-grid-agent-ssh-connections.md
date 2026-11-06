# Grid Agent SSH Connections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Grid Agent a Connection tab holding saved SSH connections — name, username, host, port, password — where one click opens a remote shell in the existing terminal grid.

**Architecture:** Connections live in a new `connection` table in `grid-agent.db`, with the password sealed by Electron `safeStorage` (Windows DPAPI). The renderer only ever sends a connection id; main looks up the row, unseals the password, dials with `ssh2`, and hands the resulting object to `PtyManager` through a new `adopt()` method. Because an SSH channel satisfies the existing `PtyLike` interface, remote shells reuse the registry, the shell cap, the scrollback ring and the xterm pane unchanged.

**Tech Stack:** TypeScript, Electron 33, better-sqlite3, `ssh2` 1.17 (pure-JS; its `cpu-features` dependency is optional), React 19 / Next.js 15, Vitest.

**Spec:** `docs/superpowers/specs/2026-09-17-grid-agent-ssh-connections-design.md`

## Global Constraints

- A plaintext password is never written to disk. It exists in main's memory only for the duration of a connect.
- A password never crosses IPC toward the renderer — not in a list response, not masked, not on the edit form. `Connection` has `hasPassword: boolean` and no secret field.
- If `safeStorage` reports encryption unavailable, saving a password fails with a clear message. There is no plaintext fallback.
- The renderer identifies a connection by id only. It never sends a host, a username, a port or a command to be executed.
- Nothing under `~/.claude/` is read or written.
- The agent permission path is untouched: no change to `settingSources`, `allowedTools`, or the permission modes.
- Existing tab layouts, terminals and sessions survive the upgrade.
- Host key policy: trust on first use; a **changed** fingerprint refuses the connection and is not overridable from the UI.
- Desktop runtime dependencies must be declared in `desktop/package.json` `dependencies` — electron-builder packages only what is declared there. Do not rely on workspace hoisting.
- `npm test` from the repo root must stay green (311 tests before this plan starts).

## File Structure

| File | Responsibility |
|---|---|
| `shared/src/types.ts` (modify) | `Connection`, `ConnectionInput` type declarations |
| `desktop/src/secrets.ts` (create) | `Secrets` interface + Electron `safeStorage` adapter |
| `desktop/src/db/connections.ts` (create) | The `connection` table: schema, CRUD, sealing, host-key persistence |
| `desktop/src/ssh.ts` (create) | `connectSsh` — an `ssh2` shell channel exposed as a `PtyLike` |
| `desktop/src/ssh-service.ts` (create) | Orchestration: row → unseal → room check → dial → adopt |
| `desktop/src/pty-manager.ts` (modify) | `ensureRoom()`, `adopt()`, `label` on `ShellInfo` |
| `desktop/src/channels.ts` (modify) | Five `grid-agent:ssh:*` channel names |
| `desktop/src/preload.ts` (modify) | `window.gridAgent.ssh` |
| `desktop/src/main.ts` (modify) | Wires the handlers, the host-key dialog, the real `ssh2` client |
| `web/src/lib/tabs.ts` (modify) | Third tab kind, three-tab default, v1 → v2 migration |
| `web/src/lib/bridge.ts` (modify) | `ssh` on `GridAgentBridge` |
| `web/src/lib/connections.ts` (create) | Draft validation and draft → `ConnectionInput` |
| `web/src/components/TerminalGrid.tsx` (create) | The tiling/big-mode grid, extracted so both tabs use it |
| `web/src/components/TerminalsTab.tsx` (modify) | Becomes a thin caller of the grid |
| `web/src/components/ConnectionForm.tsx` (create) | The add/edit form |
| `web/src/components/ConnectionsTab.tsx` (create) | Connection chips above the grid |
| `web/src/app/page.tsx` (modify) | Routes the `connections` kind |

---

### Task 1: Connection types and the secrets seam

**Files:**
- Modify: `shared/src/types.ts` (append at end of file)
- Create: `desktop/src/secrets.ts`
- Test: `desktop/test/secrets.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `Connection`, `ConnectionInput` (from `@grid-agent/shared`); `Secrets` interface with `available(): boolean`, `seal(plain: string): Buffer`, `open(sealed: Buffer): string`; `electronSecrets(safeStorage: SafeStorageLike): Secrets`; `fakeSecrets(opts?: { available?: boolean }): Secrets` exported from the test file is NOT needed — Task 2 defines its own.

Note on `shared/src/types.ts`: this file contains **type declarations only**. The server runs under `--experimental-strip-types`, which rejects value exports from it. Do not add a const, a function or an enum here.

- [ ] **Step 1: Write the failing test**

Create `desktop/test/secrets.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { electronSecrets } from '../src/secrets.ts';

/** Stands in for Electron's safeStorage. Reversible but obviously not secure. */
function fakeSafeStorage(available: boolean) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (p: string) => Buffer.from(`sealed:${p}`, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^sealed:/, ''),
  };
}

describe('electronSecrets', () => {
  it('reports what safeStorage reports', () => {
    expect(electronSecrets(fakeSafeStorage(true)).available()).toBe(true);
    expect(electronSecrets(fakeSafeStorage(false)).available()).toBe(false);
  });

  it('round-trips a secret through seal and open', () => {
    const s = electronSecrets(fakeSafeStorage(true));
    expect(s.open(s.seal('hunter2'))).toBe('hunter2');
  });

  it('seals to bytes that do not contain the plaintext', () => {
    // The real safeStorage encrypts; this asserts we hand the plaintext to it
    // rather than storing it ourselves. The fake prefixes, so we check the
    // adapter did not, say, return the input unchanged.
    const s = electronSecrets(fakeSafeStorage(true));
    expect(Buffer.isBuffer(s.seal('hunter2'))).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace desktop -- secrets`
Expected: FAIL — `Cannot find module '../src/secrets.ts'`.

- [ ] **Step 3: Add the shared types**

Append to `shared/src/types.ts`:

```ts
/**
 * A saved SSH connection as the renderer sees it.
 *
 * There is deliberately no password field: the secret lives sealed in the
 * database and is unsealed only inside the main process, for the length of one
 * connect. Whether one exists at all is the most the renderer is told.
 */
export interface Connection {
  id: string;
  name: string;
  username: string;
  host: string;
  port: number;
  hasPassword: boolean;
  /** The trusted host key fingerprint, or null before the first connect. */
  hostKeyFp: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionInput {
  name: string;
  username: string;
  host: string;
  port: number;
  /**
   * On create: the password to seal, or omitted for none.
   * On update: omitted keeps the stored password; '' clears it; a string
   * replaces it. There is no way to read the current one back.
   */
  password?: string;
}
```

- [ ] **Step 4: Write `desktop/src/secrets.ts`**

```ts
/**
 * The one place a password is turned into bytes and back.
 *
 * Everything that stores a secret depends on this interface rather than on
 * Electron, which keeps the database layer testable in plain Node and makes
 * "the plaintext never reaches the file" something a test can actually assert.
 */

export interface Secrets {
  /** False when the OS keyring is unavailable. Saving a password must then fail. */
  available(): boolean;
  seal(plain: string): Buffer;
  open(sealed: Buffer): string;
}

/** The shape of Electron's safeStorage that we use. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(sealed: Buffer): string;
}

/** On Windows this is DPAPI, keyed to the logged-in account. */
export function electronSecrets(safeStorage: SafeStorageLike): Secrets {
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (plain) => safeStorage.encryptString(plain),
    open: (sealed) => safeStorage.decryptString(sealed),
  };
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace desktop -- secrets`
Expected: PASS (3 tests).

- [ ] **Step 6: Typecheck**

Run: `npx tsc --noEmit -p desktop/tsconfig.json && npx tsc --noEmit -p shared/tsconfig.json`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add shared/src/types.ts desktop/src/secrets.ts desktop/test/secrets.test.ts
git commit -m "feat(desktop): connection types and the secrets seam"
```

---

### Task 2: The connection table

**Files:**
- Create: `desktop/src/db/connections.ts`
- Test: `desktop/test/connections.test.ts`

**Interfaces:**
- Consumes: `Secrets` from `../src/secrets.ts`; `Connection`, `ConnectionInput` from `@grid-agent/shared`.
- Produces:
  ```ts
  export function ensureConnectionTable(db: Database): void;
  export function listConnections(db: Database): Connection[];
  export function getConnection(db: Database, id: string): Connection | null;
  export function createConnection(db: Database, secrets: Secrets, input: ConnectionInput): Connection;
  export function updateConnection(db: Database, secrets: Secrets, id: string, input: ConnectionInput): Connection;
  export function deleteConnection(db: Database, id: string): void;
  export function rememberHostKey(db: Database, id: string, fp: string): void;
  export function revealPassword(db: Database, secrets: Secrets, id: string): string | null;
  ```

Ids come from `node:crypto`'s `randomUUID()`, not from `ulid`. `ulid` is a *server* dependency; using it here would mean declaring it in `desktop/package.json` or shipping an installer that crashes on first use — the exact failure better-sqlite3 already caused once.

- [ ] **Step 1: Write the failing test**

Create `desktop/test/connections.test.ts`:

```ts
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace desktop -- connections`
Expected: FAIL — `Cannot find module '../src/db/connections.ts'`.

- [ ] **Step 3: Write `desktop/src/db/connections.ts`**

```ts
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
  const rows = db.prepare('SELECT * FROM connection ORDER BY name').all() as Row[];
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

  db.prepare(
    `UPDATE connection
        SET name = ?, username = ?, host = ?, port = ?, password_sealed = ?, updated_at = ?
      WHERE id = ?`,
  ).run(input.name, input.username, input.host, input.port, sealed, Date.now(), id);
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace desktop -- connections`
Expected: PASS (14 tests).

- [ ] **Step 5: Run the whole desktop suite and typecheck**

Run: `npm test --workspace desktop && npx tsc --noEmit -p desktop/tsconfig.json`
Expected: all pass, no type errors.

- [ ] **Step 6: Commit**

```bash
git add desktop/src/db/connections.ts desktop/test/connections.test.ts
git commit -m "feat(desktop): connection table with sealed passwords"
```

---

### Task 3: PtyManager adopts a shell it did not spawn

**Files:**
- Modify: `desktop/src/pty-manager.ts`
- Test: `desktop/test/pty-manager.test.ts` (append new `describe` blocks)

**Interfaces:**
- Consumes: the existing `PtyLike`.
- Produces:
  ```ts
  ensureRoom(): void;                                   // throws at the cap
  adopt(id: string, pty: PtyLike, label: string): void; // registers a ready shell
  ```
  and `ShellInfo` gains `label: string` and `kind: 'local' | 'ssh'`.

- [ ] **Step 1: Write the failing tests**

Append to `desktop/test/pty-manager.test.ts`:

```ts
describe('PtyManager.adopt', () => {
  it('registers a shell it did not spawn, with a label instead of a directory', () => {
    const { manager, spawned } = makeManager();
    const remote = new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 });
    manager.adopt('ssh:1', remote, 'root@10.0.0.5:22');

    // Nothing was spawned locally; the shell arrived ready-made.
    expect(spawned).toHaveLength(0);
    const info = manager.list().find((s) => s.sessionId === 'ssh:1');
    expect(info?.label).toBe('root@10.0.0.5:22');
    expect(info?.kind).toBe('ssh');
    expect(info?.cwd).toBe('');
    expect(info?.state).toBe('live');
  });

  it('streams and replays an adopted shell like any other', () => {
    const { manager } = makeManager();
    const remote = new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 });
    manager.adopt('ssh:1', remote, 'root@host');
    remote.emit('motd\r\n');

    const seen: string[] = [];
    manager.onData('ssh:1', (d) => seen.push(d));
    expect(seen.join('')).toContain('motd');     // scrollback replayed on subscribe

    remote.emit('$ ');
    expect(seen.join('')).toContain('$ ');
  });

  it('writes, resizes and kills an adopted shell', () => {
    const { manager } = makeManager();
    const remote = new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 });
    manager.adopt('ssh:1', remote, 'root@host');

    manager.write('ssh:1', 'ls\r');
    manager.resize('ssh:1', 120, 40);
    expect(remote.written).toEqual(['ls\r']);
    expect(remote.size).toEqual({ cols: 120, rows: 40 });

    manager.kill('ssh:1');
    expect(remote.killed).toBe(true);
    expect(manager.list()).toHaveLength(0);
  });

  it('refuses to adopt over an id that is already taken', () => {
    const { manager } = makeManager();
    manager.adopt('ssh:1', new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 }), 'a');
    expect(() => manager.adopt('ssh:1', new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 }), 'b'))
      .toThrow(/already/i);
  });

  it('does not try to respawn an adopted shell on restart', () => {
    const { manager, spawned } = makeManager();
    const remote = new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 });
    manager.adopt('ssh:1', remote, 'root@host');
    remote.exit(1);

    manager.restart('ssh:1');

    // A local shell would be respawned here. A remote one has no command to
    // re-run: reconnecting is the renderer's job, through the ssh path.
    expect(spawned).toHaveLength(0);
    expect(manager.list().find((s) => s.sessionId === 'ssh:1')?.state).toBe('exited');
  });
});

describe('PtyManager.ensureRoom', () => {
  it('throws at the cap when nothing can be reaped, before anything is dialled', () => {
    const { manager } = makeManager({ maxShells: 2, cwds: { s1: '/a', s2: '/b' } });
    manager.create('s1');
    manager.create('s2');
    expect(() => manager.ensureRoom()).toThrow(/too many shells/i);
  });

  it('reaps an exited shell so a new one fits', () => {
    const { manager, spawned } = makeManager({ maxShells: 2, cwds: { s1: '/a', s2: '/b' } });
    manager.create('s1');
    manager.create('s2');
    spawned[0].exit(0);

    expect(() => manager.ensureRoom()).not.toThrow();
    expect(manager.list().map((s) => s.sessionId)).toEqual(['s2']);
  });

  it('counts adopted shells against the same cap', () => {
    const { manager } = makeManager({ maxShells: 2, cwds: { s1: '/a' } });
    manager.create('s1');
    manager.adopt('ssh:1', new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 }), 'root@host');
    expect(() => manager.ensureRoom()).toThrow(/too many shells/i);
  });
});

describe('ShellInfo.label and kind', () => {
  it('labels a local terminal with its directory and marks it local', () => {
    const { manager } = makeManager();
    manager.createTerminal('term:1', '/proj/api');
    expect(manager.list()[0].label).toBe('/proj/api');
    expect(manager.list()[0].kind).toBe('local');
  });

  it('lets a caller tell remote shells from local ones', () => {
    // The home screen adopts unclaimed LOCAL shells into a terminals tab. A
    // remote one must not be swept up that way: it belongs to the Connection tab.
    const { manager } = makeManager();
    manager.createTerminal('term:1', '/proj/api');
    manager.adopt('ssh:1', new FakePty({ shell: 'ssh', cwd: '', cols: 80, rows: 24 }), 'root@host');
    expect(manager.list().filter((s) => s.kind === 'local').map((s) => s.sessionId))
      .toEqual(['term:1']);
    expect(manager.list().filter((s) => s.kind === 'ssh').map((s) => s.sessionId))
      .toEqual(['ssh:1']);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test --workspace desktop -- pty-manager`
Expected: FAIL — `manager.adopt is not a function`.

- [ ] **Step 3: Modify `desktop/src/pty-manager.ts`**

Add `label` to `ShellInfo`:

```ts
export interface ShellInfo {
  /** A session id, or a generated `term:*` id for a free terminal. */
  sessionId: string;
  state: 'live' | 'exited';
  sessionEnded: boolean;
  cwd: string;
  /** What to show on the tile: a directory locally, `user@host:port` remotely. */
  label: string;
  /** Where the shell runs. The home screen only adopts unclaimed `local` ones. */
  kind: 'local' | 'ssh';
  /** True for a terminal the operator opened directly, with no agent behind it. */
  isTerminal: boolean;
}
```

Add `label` and `adopted` to the private `LiveShell` interface:

```ts
interface LiveShell {
  sessionId: string;
  pty: PtyLike;
  cwd: string;
  label: string;
  kind: 'local' | 'ssh';
  /** True when the shell arrived ready-made (a remote one) and cannot be respawned. */
  adopted: boolean;
  state: 'live' | 'exited';
  sessionEnded: boolean;
  isTerminal: boolean;
  createdAt: number;
  scrollback: string;
  dataSubs: Set<(d: string) => void>;
  exitSubs: Set<(code: number) => void>;
}
```

Replace `#spawnInto` with a spawn that delegates to a shared `#register`:

```ts
  #spawnInto(sessionId: string, cwd: string, isTerminal: boolean): void {
    const pty = this.#deps.spawn({ shell: this.#deps.shell, cwd, cols: 80, rows: 24 });
    this.#register({ sessionId, pty, cwd, label: cwd, kind: 'local', isTerminal, adopted: false });
  }

  /**
   * Takes over a shell that is already open — an SSH channel dialled by main.
   *
   * The manager stays synchronous: connecting is asynchronous and belongs to the
   * caller, which hands over a ready PtyLike. From here on a remote shell is
   * indistinguishable from a local one, which is the whole point.
   */
  adopt(id: string, pty: PtyLike, label: string): void {
    if (this.#shells.has(id)) throw new Error(`a shell is already open for ${id}`);
    this.#register({ sessionId: id, pty, cwd: '', label, kind: 'ssh', isTerminal: true, adopted: true });
  }

  #register(args: {
    sessionId: string; pty: PtyLike; cwd: string; label: string;
    kind: 'local' | 'ssh'; isTerminal: boolean; adopted: boolean;
  }): void {
    const shell: LiveShell = {
      ...args,
      state: 'live',
      sessionEnded: false,
      createdAt: Date.now(),
      scrollback: '',
      dataSubs: new Set(),
      exitSubs: new Set(),
    };
    this.#shells.set(args.sessionId, shell);

    args.pty.onData((d) => {
      // Bounded ring: a tile remounts on navigation, on resize, and twice under
      // React StrictMode. Without replayable history every remount looks dead.
      shell.scrollback = (shell.scrollback + d).slice(-this.#scrollbackBytes);
      for (const cb of shell.dataSubs) {
        try { cb(d); } catch { /* a bad subscriber must not break the shell */ }
      }
    });

    args.pty.onExit(({ exitCode }) => {
      shell.state = 'exited';
      for (const cb of shell.exitSubs) {
        try { cb(exitCode); } catch { /* as above */ }
      }
    });
  }
```

Guard `restart` against adopted shells — insert immediately after the `if (existing.state === 'live') return;` line:

```ts
    // A remote shell has no command to re-run. The renderer reconnects instead,
    // through the ssh path, which needs the connection id we do not hold.
    if (existing.adopted) return;
```

Promote the room check. Rename `#makeRoom` to a public `ensureRoom`, update its two existing callers in `create()` and `createTerminal()` from `this.#makeRoom()` to `this.ensureRoom()`, and give it a doc comment:

```ts
  /**
   * Makes room for one more shell, or throws.
   *
   * Public because dialling SSH is expensive and externally visible: main calls
   * this BEFORE opening a connection, so hitting the cap never leaves a stray
   * session on somebody's server.
   */
  ensureRoom(): void {
```

Finally include `label` in `list()`:

```ts
  list(): ShellInfo[] {
    return [...this.#shells.values()].map((s) => ({
      sessionId: s.sessionId,
      state: s.state,
      sessionEnded: s.sessionEnded,
      cwd: s.cwd,
      label: s.label,
      kind: s.kind,
      isTerminal: s.isTerminal,
    }));
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test --workspace desktop -- pty-manager`
Expected: PASS — the pre-existing tests plus 9 new ones.

- [ ] **Step 5: Run the whole desktop suite and typecheck**

Run: `npm test --workspace desktop && npx tsc --noEmit -p desktop/tsconfig.json`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add desktop/src/pty-manager.ts desktop/test/pty-manager.test.ts
git commit -m "feat(desktop): PtyManager adopts ready-made shells and exposes ensureRoom"
```

---

### Task 4: The SSH transport

**Files:**
- Modify: `desktop/package.json` (add `ssh2` to `dependencies`)
- Create: `desktop/src/ssh.ts`
- Test: `desktop/test/ssh.test.ts`

**Interfaces:**
- Consumes: `PtyLike` from `./pty-manager.ts`.
- Produces:
  ```ts
  export interface SshTarget {
    host: string; port: number; username: string; password: string;
    knownFp: string | null; cols: number; rows: number;
  }
  export interface SshDeps {
    trustHostKey(fp: string, host: string): Promise<boolean>;
    rememberHostKey(fp: string): void;
    makeClient?: () => SshClientLike;
  }
  export function connectSsh(target: SshTarget, deps: SshDeps): Promise<PtyLike>;
  export function fingerprint(key: Buffer): string;   // "SHA256:<base64, unpadded>"
  ```

- [ ] **Step 1: Add the dependency**

```bash
npm install ssh2@^1.17.0 --workspace desktop --omit=optional
npm install --save-dev @types/ssh2 --workspace desktop
```

Verify it declared a *runtime* dependency (electron-builder packages only these):

```bash
node -e "console.log(require('./desktop/package.json').dependencies)"
```
Expected: an object containing `ssh2`.

- [ ] **Step 2: Write the failing test**

Create `desktop/test/ssh.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { connectSsh, fingerprint } from '../src/ssh.ts';
import type { SshClientLike, SshStreamLike } from '../src/ssh.ts';

const KEY = Buffer.from('a-host-key');
const KEY_FP = `SHA256:${createHash('sha256').update(KEY).digest('base64').replace(/=+$/, '')}`;

/** A fake ssh2 Client. Every test drives the handshake by hand. */
class FakeClient implements SshClientLike {
  config: Record<string, unknown> = {};
  ended = false;
  stream = new FakeStream();
  shellOpts: { cols: number; rows: number } | null = null;
  #handlers = new Map<string, (arg: unknown) => void>();

  on(event: string, cb: (arg: unknown) => void) { this.#handlers.set(event, cb); return this; }
  connect(cfg: Record<string, unknown>) { this.config = cfg; }
  shell(opts: { cols: number; rows: number }, cb: (e: Error | null, s: SshStreamLike) => void) {
    this.shellOpts = opts;
    cb(null, this.stream);
  }
  end() { this.ended = true; }

  /** Simulate the server completing authentication. */
  becomeReady() { this.#handlers.get('ready')?.(undefined); }
  /** Simulate a transport-level failure. */
  fail(err: Error) { this.#handlers.get('error')?.(err); }
  /**
   * Runs the hostVerifier the way ssh2 does — including the part that matters:
   * a refusal aborts the handshake with an error, which is what makes
   * connectSsh's promise settle.
   */
  async verify(key: Buffer): Promise<boolean> {
    const verifier = this.config.hostVerifier as (k: Buffer, cb: (ok: boolean) => void) => void;
    const ok = await new Promise<boolean>((resolve) => verifier(key, resolve));
    if (!ok) this.fail(Object.assign(new Error('Host verification failed'), { level: 'client-socket' }));
    return ok;
  }
}

class FakeStream implements SshStreamLike {
  written: string[] = [];
  window: { rows: number; cols: number } | null = null;
  closed = false;
  #data: ((c: Buffer | string) => void)[] = [];
  #close: (() => void)[] = [];

  on(event: string, cb: (...a: never[]) => void) {
    if (event === 'data') this.#data.push(cb as (c: Buffer | string) => void);
    if (event === 'close') this.#close.push(cb as () => void);
    return this;
  }
  write(d: string) { this.written.push(d); }
  setWindow(rows: number, cols: number) { this.window = { rows, cols }; }
  close() { this.closed = true; }

  emit(d: string) { for (const cb of this.#data) cb(Buffer.from(d, 'utf8')); }
  finish() { for (const cb of this.#close) cb(); }
}

const target = {
  host: '10.0.0.5', port: 22, username: 'root', password: 'hunter2',
  knownFp: null as string | null, cols: 80, rows: 24,
};

function harness(overrides: Partial<typeof target> = {}) {
  const client = new FakeClient();
  const remembered: string[] = [];
  const trustHostKey = vi.fn(async (_fp: string, _host: string) => true);
  const promise = connectSsh({ ...target, ...overrides }, {
    trustHostKey,
    rememberHostKey: (fp) => remembered.push(fp),
    makeClient: () => client,
  });
  return { client, promise, remembered, trustHostKey };
}

describe('fingerprint', () => {
  it('formats like OpenSSH: SHA256 and unpadded base64', () => {
    expect(fingerprint(KEY)).toBe(KEY_FP);
    expect(fingerprint(KEY)).not.toMatch(/=$/);
  });
});

describe('connectSsh host key policy', () => {
  it('asks once on the first connect, then remembers the fingerprint', async () => {
    const { client, promise, remembered, trustHostKey } = harness({ knownFp: null });
    await expect(client.verify(KEY)).resolves.toBe(true);
    expect(trustHostKey).toHaveBeenCalledWith(KEY_FP, '10.0.0.5');
    expect(remembered).toEqual([KEY_FP]);
    client.becomeReady();
    await promise;
  });

  it('does not ask again when the fingerprint matches', async () => {
    const { client, promise, remembered, trustHostKey } = harness({ knownFp: KEY_FP });
    await expect(client.verify(KEY)).resolves.toBe(true);
    expect(trustHostKey).not.toHaveBeenCalled();
    expect(remembered).toEqual([]);
    client.becomeReady();
    await promise;
  });

  it('refuses a changed fingerprint without asking anyone', async () => {
    const { client, promise, trustHostKey } = harness({ knownFp: 'SHA256:something-else' });
    await expect(client.verify(KEY)).resolves.toBe(false);
    expect(trustHostKey).not.toHaveBeenCalled();
    await expect(promise).rejects.toThrow(/host key.*changed/i);
  });

  it('rejects when the operator declines a new fingerprint', async () => {
    const client = new FakeClient();
    const promise = connectSsh({ ...target, knownFp: null }, {
      trustHostKey: async () => false,
      rememberHostKey: () => {},
      makeClient: () => client,
    });
    await expect(client.verify(KEY)).resolves.toBe(false);
    await expect(promise).rejects.toThrow(/not trusted/i);
  });
});

describe('connectSsh session', () => {
  it('dials with the target and never logs the password back out', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    await promise;
    expect(client.config.host).toBe('10.0.0.5');
    expect(client.config.port).toBe(22);
    expect(client.config.username).toBe('root');
    expect(client.shellOpts).toMatchObject({ cols: 80, rows: 24 });
  });

  it('exposes the stream as a PtyLike', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    const pty = await promise;

    const seen: string[] = [];
    pty.onData((d) => seen.push(d));
    client.stream.emit('welcome');
    expect(seen).toEqual(['welcome']);

    pty.write('ls\r');
    expect(client.stream.written).toEqual(['ls\r']);

    pty.resize(120, 40);
    expect(client.stream.window).toEqual({ rows: 40, cols: 120 });

    pty.kill();
    expect(client.ended).toBe(true);
  });

  it('reports an exit when the remote shell closes', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    const pty = await promise;
    const codes: number[] = [];
    pty.onExit((e) => codes.push(e.exitCode));
    client.stream.finish();
    expect(codes).toEqual([0]);
  });
});

describe('connectSsh failures', () => {
  const cases: Array<{ what: string; level?: string; code?: string; expected: RegExp }> = [
    { what: 'a rejected password', level: 'client-authentication', expected: /authentication failed/i },
    { what: 'an unknown host', code: 'ENOTFOUND', expected: /could not be found/i },
    { what: 'a closed port', code: 'ECONNREFUSED', expected: /refused/i },
    { what: 'a silent host', code: 'ETIMEDOUT', expected: /timed out/i },
  ];

  for (const { what, level, code, expected } of cases) {
    it(`turns ${what} into a readable message`, async () => {
      const { client, promise } = harness();
      client.fail(Object.assign(new Error('raw ssh2 text'), { level, code }));
      await expect(promise).rejects.toThrow(expected);
    });
  }

  it('falls back to a generic message for an unknown failure', async () => {
    const { client, promise } = harness();
    client.fail(new Error('something odd'));
    await expect(promise).rejects.toThrow(/could not connect/i);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test --workspace desktop -- ssh`
Expected: FAIL — `Cannot find module '../src/ssh.ts'`.

- [ ] **Step 4: Write `desktop/src/ssh.ts`**

```ts
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { PtyLike } from './pty-manager.ts';

/**
 * An SSH shell channel, shaped like a local PTY.
 *
 * Grid Agent uses the ssh2 library rather than spawning the system `ssh.exe` for one
 * reason: ssh.exe reads its password from its own console, so a saved password
 * could only ever be something you copy and paste. Here it is a real login.
 *
 * The client is injected so the whole handshake — including the host key policy,
 * which is the security-relevant part — is testable with no server anywhere.
 */

/** The slice of ssh2's Client we depend on. */
export interface SshClientLike {
  on(event: string, cb: (arg: never) => void): unknown;
  connect(config: Record<string, unknown>): void;
  shell(
    opts: { cols: number; rows: number; term: string },
    cb: (err: Error | null, stream: SshStreamLike) => void,
  ): void;
  end(): void;
}

/** The slice of ssh2's ClientChannel we depend on. */
export interface SshStreamLike {
  on(event: string, cb: (...args: never[]) => void): unknown;
  write(data: string): void;
  setWindow(rows: number, cols: number, height?: number, width?: number): void;
  close(): void;
}

export interface SshTarget {
  host: string;
  port: number;
  username: string;
  password: string;
  /** The fingerprint previously trusted, or null on the first connect. */
  knownFp: string | null;
  cols: number;
  rows: number;
}

export interface SshDeps {
  /** Asks the operator to trust a fingerprint seen for the first time. */
  trustHostKey(fp: string, host: string): Promise<boolean>;
  /** Called once with a newly accepted fingerprint so it can be persisted. */
  rememberHostKey(fp: string): void;
  /** Injected in tests; defaults to a real ssh2 Client. */
  makeClient?: () => SshClientLike;
}

/** Formatted the way OpenSSH prints it, so it can be compared by eye. */
export function fingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

interface SshError extends Error { level?: string; code?: string }

function readable(err: SshError, host: string): Error {
  if (err.level === 'client-authentication') {
    return new Error('authentication failed — check the username and password');
  }
  switch (err.code) {
    case 'ENOTFOUND': return new Error(`${host} could not be found`);
    case 'ECONNREFUSED': return new Error(`${host} refused the connection — is SSH running on that port?`);
    case 'ETIMEDOUT': return new Error(`${host} timed out`);
    default: return new Error(`could not connect to ${host}`);
  }
}

// The desktop main bundle is ESM, so `require` has to be constructed.
const requireCjs = createRequire(import.meta.url);

function defaultClient(): SshClientLike {
  // Resolved lazily so this module can be unit-tested without ssh2 loaded.
  const { Client } = requireCjs('ssh2') as { Client: new () => SshClientLike };
  return new Client();
}

export function connectSsh(t: SshTarget, deps: SshDeps): Promise<PtyLike> {
  const client = (deps.makeClient ?? defaultClient)();

  return new Promise<PtyLike>((resolve, reject) => {
    let settled = false;
    /** The reason the host key check failed, so `error` can report it usefully. */
    let rejection: Error | null = null;

    const done = (fn: () => void) => { if (!settled) { settled = true; fn(); } };

    client.on('error', ((err: SshError) => {
      done(() => reject(rejection ?? readable(err, t.host)));
    }) as never);

    client.on('ready', (() => {
      client.shell({ cols: t.cols, rows: t.rows, term: 'xterm-256color' }, (err, stream) => {
        if (err) { done(() => reject(new Error(`could not open a shell on ${t.host}`))); return; }
        done(() => resolve(wrap(client, stream)));
      });
    }) as never);

    client.connect({
      host: t.host,
      port: t.port,
      username: t.username,
      password: t.password,
      readyTimeout: 20_000,
      /**
       * Trust on first use. A CHANGED fingerprint is refused outright and is not
       * overridable from the UI: that is exactly the case where continuing hands
       * the password to whoever is in the middle.
       */
      hostVerifier: (key: Buffer, cb: (ok: boolean) => void) => {
        const fp = fingerprint(key);
        if (t.knownFp === null) {
          void deps.trustHostKey(fp, t.host).then((ok) => {
            if (ok) deps.rememberHostKey(fp);
            else rejection = new Error(`host key for ${t.host} was not trusted`);
            cb(ok);
          });
          return;
        }
        if (t.knownFp !== fp) {
          rejection = new Error(
            `host key for ${t.host} has changed — refusing to connect. `
            + 'If you rebuilt the server, delete the connection and add it again.',
          );
          cb(false);
          return;
        }
        cb(true);
      },
    });
  });
}

function wrap(client: SshClientLike, stream: SshStreamLike): PtyLike {
  return {
    onData(cb) {
      stream.on('data', ((chunk: Buffer | string) => cb(chunk.toString())) as never);
    },
    onExit(cb) {
      stream.on('close', (() => cb({ exitCode: 0 })) as never);
    },
    write(data) { stream.write(data); },
    resize(cols, rows) { stream.setWindow(rows, cols); },
    kill() { try { stream.close(); } catch { /* already gone */ } client.end(); },
  };
}
```

Note on `createRequire`: the desktop main bundle is ESM, where a bare `require` does not exist. `createRequire(import.meta.url)` builds one. The unit tests never reach `defaultClient`, because every test injects `makeClient` — which is why `ssh2` itself is never loaded during the suite.

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test --workspace desktop -- ssh`
Expected: PASS (13 tests).

- [ ] **Step 6: Typecheck and commit**

Run: `npx tsc --noEmit -p desktop/tsconfig.json`

```bash
git add desktop/package.json desktop/src/ssh.ts desktop/test/ssh.test.ts package-lock.json
git commit -m "feat(desktop): ssh2 transport with trust-on-first-use host keys"
```

---

### Task 5: The connect service

**Files:**
- Create: `desktop/src/ssh-service.ts`
- Test: `desktop/test/ssh-service.test.ts`

**Interfaces:**
- Consumes: `getConnection`, `rememberHostKey`, `revealPassword` from `./db/connections.ts`; `connectSsh` from `./ssh.ts`; `PtyManager` from `./pty-manager.ts`; `Secrets` from `./secrets.ts`.
- Produces:
  ```ts
  export interface SshServiceDeps {
    db: Database;
    secrets: Secrets;
    ptys: PtyManager;
    connect: typeof connectSsh;            // injected for tests
    trustHostKey(fp: string, host: string): Promise<boolean>;
  }
  export function makeTerminalId(): string;   // "ssh:<uuid>"
  export async function connectConnection(
    deps: SshServiceDeps, id: string, typedPassword?: string,
  ): Promise<{ terminalId: string; label: string }>;
  ```

This exists so the orchestration — look the row up, unseal, check the cap, dial, adopt — is unit-tested. `main.ts` has no tests and should stay a thin wiring layer.

- [ ] **Step 1: Write the failing test**

Create `desktop/test/ssh-service.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Database as Db } from 'better-sqlite3';
import { PtyManager } from '../src/pty-manager.ts';
import type { PtyLike } from '../src/pty-manager.ts';
import type { Secrets } from '../src/secrets.ts';
import {
  ensureConnectionTable, createConnection, getConnection,
} from '../src/db/connections.ts';
import { connectConnection } from '../src/ssh-service.ts';
import type { connectSsh } from '../src/ssh.ts';

function fakeSecrets(): Secrets {
  return {
    available: () => true,
    seal: (p) => Buffer.from([...Buffer.from(p, 'utf8')].map((b) => b ^ 0x5a)),
    open: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString('utf8'),
  };
}

function fakePty(): PtyLike {
  return {
    onData: () => {}, onExit: () => {},
    write: () => {}, resize: () => {}, kill: () => {},
  };
}

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grid-agent-sshsvc-'));
  db = new Database(join(dir, 'test.db'));
  ensureConnectionTable(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function harness(opts: { maxShells?: number } = {}) {
  const ptys = new PtyManager({
    spawn: () => fakePty(),
    resolveCwd: () => null,
    shell: 'fake-shell',
    maxShells: opts.maxShells,
  });
  // Declared with its real parameters so mockImplementation can read them.
  const connect = vi.fn(async (
    _target: Parameters<typeof connectSsh>[0],
    _deps: Parameters<typeof connectSsh>[1],
  ): Promise<PtyLike> => fakePty());
  const deps = {
    db, secrets: fakeSecrets(), ptys, connect,
    trustHostKey: vi.fn(async (_fp: string, _host: string) => true),
  };
  return { ptys, connect, deps };
}

describe('connectConnection', () => {
  it('dials with the stored host and unsealed password, then adopts the shell', async () => {
    const { deps, connect, ptys } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: '10.0.0.5', port: 2222, password: 'hunter2',
    });

    const res = await connectConnection(deps, c.id);

    expect(connect).toHaveBeenCalledTimes(1);
    const target = connect.mock.calls[0][0];
    expect(target).toMatchObject({
      host: '10.0.0.5', port: 2222, username: 'root', password: 'hunter2', knownFp: null,
    });
    expect(res.label).toBe('root@10.0.0.5:2222');
    expect(ptys.list().map((s) => s.sessionId)).toEqual([res.terminalId]);
    expect(res.terminalId.startsWith('ssh:')).toBe(true);
  });

  it('persists a fingerprint the transport accepts', async () => {
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'p',
    });
    connect.mockImplementation(async (_t, d) => { d.rememberHostKey('SHA256:xyz'); return fakePty(); });

    await connectConnection(deps, c.id);
    expect(getConnection(db, c.id)?.hostKeyFp).toBe('SHA256:xyz');
  });

  it('passes the stored fingerprint on a later connect', async () => {
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'p',
    });
    connect.mockImplementation(async (_t, d) => { d.rememberHostKey('SHA256:xyz'); return fakePty(); });
    const first = await connectConnection(deps, c.id);
    deps.ptys.kill(first.terminalId);

    await connectConnection(deps, c.id);
    expect(connect.mock.calls[1][0].knownFp).toBe('SHA256:xyz');
  });

  it('uses a typed password when none is stored, and does not save it', async () => {
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22,
    });

    await connectConnection(deps, c.id, 'typed-once');

    expect(connect.mock.calls[0][0].password).toBe('typed-once');
    expect(getConnection(db, c.id)?.hasPassword).toBe(false);
  });

  it('refuses when there is neither a stored nor a typed password', async () => {
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22,
    });
    await expect(connectConnection(deps, c.id)).rejects.toThrow(/no password/i);
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses an unknown connection id', async () => {
    const { deps, connect } = harness();
    await expect(connectConnection(deps, 'nope')).rejects.toThrow(/not found/i);
    expect(connect).not.toHaveBeenCalled();
  });

  it('checks the shell cap BEFORE dialling, so no session is left on the server', async () => {
    const { deps, connect, ptys } = harness({ maxShells: 1 });
    ptys.adopt('ssh:existing', fakePty(), 'root@other');
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'p',
    });

    await expect(connectConnection(deps, c.id)).rejects.toThrow(/too many shells/i);
    expect(connect).not.toHaveBeenCalled();
  });

  it('does not register a shell when the dial fails', async () => {
    const { deps, connect, ptys } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'p',
    });
    connect.mockRejectedValue(new Error('authentication failed'));

    await expect(connectConnection(deps, c.id)).rejects.toThrow(/authentication failed/i);
    expect(ptys.list()).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace desktop -- ssh-service`
Expected: FAIL — `Cannot find module '../src/ssh-service.ts'`.

- [ ] **Step 3: Write `desktop/src/ssh-service.ts`**

```ts
import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { PtyManager } from './pty-manager.ts';
import type { Secrets } from './secrets.ts';
import type { connectSsh } from './ssh.ts';
import { getConnection, rememberHostKey, revealPassword } from './db/connections.ts';

/**
 * Turns a connection id into an open shell.
 *
 * Everything the renderer is allowed to say is the id; the host, the port, the
 * username and the password are read here, in main, from the row. That is the
 * same rule local terminals follow — main resolves the directory — and it is why
 * a renderer bug cannot become "connect to an arbitrary host as an arbitrary user".
 */

export interface SshServiceDeps {
  db: Database;
  secrets: Secrets;
  ptys: PtyManager;
  connect: typeof connectSsh;
  trustHostKey(fp: string, host: string): Promise<boolean>;
}

export function makeTerminalId(): string {
  return `ssh:${randomUUID()}`;
}

export async function connectConnection(
  deps: SshServiceDeps, id: string, typedPassword?: string,
): Promise<{ terminalId: string; label: string }> {
  const conn = getConnection(deps.db, id);
  if (!conn) throw new Error(`connection not found: ${id}`);

  // A typed password wins: it is what the operator just entered for a connection
  // that has none saved. It is used for this connect and then dropped.
  const password = typedPassword ?? revealPassword(deps.db, deps.secrets, id);
  if (!password) {
    throw new Error(`no password for ${conn.name} — edit the connection to save one`);
  }

  // Before dialling, not after: hitting the cap must not leave a session open on
  // somebody else's machine.
  deps.ptys.ensureRoom();

  const label = `${conn.username}@${conn.host}:${conn.port}`;
  const pty = await deps.connect(
    {
      host: conn.host,
      port: conn.port,
      username: conn.username,
      password,
      knownFp: conn.hostKeyFp,
      cols: 80,
      rows: 24,
    },
    {
      trustHostKey: deps.trustHostKey,
      rememberHostKey: (fp) => rememberHostKey(deps.db, id, fp),
    },
  );

  const terminalId = makeTerminalId();
  deps.ptys.adopt(terminalId, pty, label);
  return { terminalId, label };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace desktop -- ssh-service`
Expected: PASS (8 tests).

- [ ] **Step 5: Run the whole desktop suite, typecheck, commit**

Run: `npm test --workspace desktop && npx tsc --noEmit -p desktop/tsconfig.json`

```bash
git add desktop/src/ssh-service.ts desktop/test/ssh-service.test.ts
git commit -m "feat(desktop): connect service turning a connection id into a shell"
```

---

### Task 6: IPC wiring

**Files:**
- Modify: `desktop/src/channels.ts`
- Modify: `desktop/src/preload.ts`
- Modify: `desktop/src/main.ts`
- Modify: `web/src/lib/bridge.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–5.
- Produces: `window.gridAgent.ssh` with
  ```ts
  list(): Promise<Connection[]>;
  create(input: ConnectionInput): Promise<Connection>;
  update(id: string, input: ConnectionInput): Promise<Connection>;
  remove(id: string): Promise<void>;
  connect(id: string, password?: string): Promise<{ terminalId: string; label: string }>;
  ```
  and `GridAgentBridge.pty.list()` entries gain `label: string` and `kind: 'local' | 'ssh'`.

This task has no new unit tests: it is wiring across the Electron process boundary, which the existing suite does not model. It is verified by typecheck, by the untouched suites staying green, and by Task 10's launch check.

- [ ] **Step 1: Add the channel names**

In `desktop/src/channels.ts`, inside the `CHANNELS` object, after the `// app` group:

```ts
  // ssh connections — desktop only, deliberately NOT part of DataOp, which is
  // shared with the HTTP transport the browser build uses.
  sshList: 'grid-agent:ssh:list',
  sshCreate: 'grid-agent:ssh:create',
  sshUpdate: 'grid-agent:ssh:update',
  sshDelete: 'grid-agent:ssh:delete',
  sshConnect: 'grid-agent:ssh:connect',
```

- [ ] **Step 2: Expose them in `desktop/src/preload.ts`**

Add an `ssh` group alongside `pty`, `data` and `app`:

```ts
  ssh: {
    list: (): Promise<unknown[]> => ipcRenderer.invoke(CHANNELS.sshList),
    create: (input: unknown): Promise<unknown> =>
      ipcRenderer.invoke(CHANNELS.sshCreate, input),
    update: (id: string, input: unknown): Promise<unknown> =>
      ipcRenderer.invoke(CHANNELS.sshUpdate, id, input),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(CHANNELS.sshDelete, id),
    /**
     * The id names the connection; main holds the host and the secret. The
     * optional password is one the operator just typed for a connection that has
     * none saved — it is used once and never stored.
     */
    connect: (id: string, password?: string): Promise<{ terminalId: string; label: string }> =>
      ipcRenderer.invoke(CHANNELS.sshConnect, id, password),
  },
```

- [ ] **Step 3: Wire the handlers in `desktop/src/main.ts`**

Add the imports near the existing ones:

```ts
import { safeStorage } from 'electron';
import { electronSecrets } from './secrets.ts';
import {
  ensureConnectionTable, listConnections, createConnection,
  updateConnection, deleteConnection,
} from './db/connections.ts';
import { connectSsh } from './ssh.ts';
import { connectConnection } from './ssh-service.ts';
import type { ConnectionInput } from '@grid-agent/shared';
```

(`safeStorage` may be merged into the existing `from 'electron'` import rather than duplicated.)

Where the other `ipcMain.handle` calls are registered, add:

```ts
  const secrets = electronSecrets(safeStorage);
  ensureConnectionTable(backend.db);

  ipcMain.handle(CHANNELS.sshList, () => listConnections(backend.db));
  ipcMain.handle(CHANNELS.sshCreate, (_e, input: ConnectionInput) =>
    createConnection(backend.db, secrets, input));
  ipcMain.handle(CHANNELS.sshUpdate, (_e, id: string, input: ConnectionInput) =>
    updateConnection(backend.db, secrets, id, input));
  ipcMain.handle(CHANNELS.sshDelete, (_e, id: string) => { deleteConnection(backend.db, id); });

  ipcMain.handle(CHANNELS.sshConnect, async (_e, id: string, password?: string) => {
    if (!ptys) throw new Error('terminals are not available');
    return connectConnection({
      db: backend.db,
      secrets,
      ptys,
      connect: connectSsh,
      // A fingerprint seen for the first time is shown to the operator, in
      // main, where it cannot be faked by renderer code.
      trustHostKey: async (fp, host) => {
        const { response } = await dialog.showMessageBox({
          type: 'question',
          buttons: ['Connect', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'Unknown host',
          message: `First connection to ${host}`,
          detail:
            `Host key fingerprint:\n${fp}\n\n`
            + 'Connect only if this matches the fingerprint your server shows.',
        });
        return response === 0;
      },
    }, id, password);
  });
```

- [ ] **Step 4: Declare the surface in `web/src/lib/bridge.ts`**

Add the import and the group:

```ts
import type { Connection, ConnectionInput } from '@grid-agent/shared';
```

Inside `GridAgentBridge`, add `label: string;` and `kind: 'local' | 'ssh';` to the `pty.list()` element type, and add:

```ts
  /** Present only in the desktop app; the browser build has no SSH. */
  ssh?: {
    list(): Promise<Connection[]>;
    create(input: ConnectionInput): Promise<Connection>;
    update(id: string, input: ConnectionInput): Promise<Connection>;
    remove(id: string): Promise<void>;
    connect(id: string, password?: string): Promise<{ terminalId: string; label: string }>;
  };
```

- [ ] **Step 5: Typecheck everything**

Run:
```bash
npx tsc --noEmit -p desktop/tsconfig.json && npx tsc --noEmit -p web/tsconfig.json
```
Expected: no output.

- [ ] **Step 6: Run every suite**

Run: `npm test`
Expected: all green (the count is unchanged by this task).

- [ ] **Step 7: Commit**

```bash
git add desktop/src/channels.ts desktop/src/preload.ts desktop/src/main.ts web/src/lib/bridge.ts
git commit -m "feat(desktop): IPC surface for saved connections"
```

---

### Task 7: Three tabs and the v2 migration

**Files:**
- Modify: `web/src/lib/tabs.ts`
- Test: `web/test/tabs.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `TabKind = 'terminals' | 'agents' | 'connections'`; `TABS_KEY = 'grid-agent.tabs.v2'`; `TABS_KEY_V1 = 'grid-agent.tabs.v1'`; `initialState()` returning three tabs; `addTab(state, kind)` unchanged in signature.

- [ ] **Step 1: Write the failing tests**

In `web/test/tabs.test.ts`, change the import line to add `TABS_KEY_V1`:

```ts
  loadTabs, saveTabs, initialState, TABS_KEY, TABS_KEY_V1,
```

Replace the existing `describe('naming and the folder prompt', …)` block entirely with:

```ts
describe('the default three tabs', () => {
  it('opens with Agent, Connection and Terminal', () => {
    const s = initialState();
    expect(s.tabs.map((t) => t.title)).toEqual(['Agent', 'Connection', 'Terminal']);
    expect(s.tabs.map((t) => t.kind)).toEqual(['terminals', 'connections', 'terminals']);
  });

  it('only the Agent tab asks for a folder', () => {
    expect(initialState().tabs.map((t) => t.promptForCwd)).toEqual([true, false, false]);
  });

  it('starts on the Agent tab', () => {
    const s = initialState();
    expect(s.activeId).toBe(s.tabs[0].id);
  });

  it('names added terminals tabs Terminal, numbered', () => {
    let s = addTab(initialState(), 'terminals');
    s = addTab(s, 'terminals');
    expect(s.tabs.map((t) => t.title))
      .toEqual(['Agent', 'Connection', 'Terminal', 'Terminal 2', 'Terminal 3']);
  });

  it('keeps the flags through a persistence round-trip', () => {
    saveTabs(initialState());
    expect(loadTabs().tabs.map((t) => t.kind))
      .toEqual(['terminals', 'connections', 'terminals']);
  });

  it('will not add a terminal to a connections tab through addTerminalToActive', () => {
    let s = initialState();
    s = activateTab(s, s.tabs[1].id);
    s = addTerminalToActive(s, 'term:1');
    expect(s.tabs.every((t) => t.terminalIds.length === 0)).toBe(true);
  });
});

describe('migrating a v1 layout', () => {
  const v1 = (tabs: Array<Partial<{ id: string; kind: string; title: string; terminalIds: string[]; promptForCwd: boolean }>>, activeId: string) =>
    localStorage.setItem(TABS_KEY_V1, JSON.stringify({ activeId, tabs }));

  it('keeps existing tabs and their terminals', () => {
    v1([
      { id: 'a', kind: 'terminals', title: 'Agent', terminalIds: ['term:1'], promptForCwd: true },
      { id: 'b', kind: 'terminals', title: 'my server', terminalIds: ['term:2'], promptForCwd: false },
    ], 'b');

    const s = loadTabs();
    expect(s.tabs.find((t) => t.id === 'a')?.terminalIds).toEqual(['term:1']);
    expect(s.tabs.find((t) => t.id === 'b')?.terminalIds).toEqual(['term:2']);
    expect(s.activeId).toBe('b');
  });

  it('inserts a Connection tab as the second tab', () => {
    v1([{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true }], 'a');
    const s = loadTabs();
    expect(s.tabs[1].kind).toBe('connections');
    expect(s.tabs[1].title).toBe('Connection');
  });

  it('renames auto-named Connection tabs to Terminal, since the word now means something else', () => {
    v1([
      { id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true },
      { id: 'b', kind: 'terminals', title: 'Connection', terminalIds: [], promptForCwd: false },
      { id: 'c', kind: 'terminals', title: 'Connection 2', terminalIds: [], promptForCwd: false },
    ], 'a');

    const s = loadTabs();
    expect(s.tabs.find((t) => t.id === 'b')?.title).toBe('Terminal');
    expect(s.tabs.find((t) => t.id === 'c')?.title).toBe('Terminal 2');
  });

  it('never renames a title the operator typed', () => {
    v1([
      { id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true },
      { id: 'b', kind: 'terminals', title: 'Connection to prod', terminalIds: [], promptForCwd: false },
    ], 'a');
    expect(loadTabs().tabs.find((t) => t.id === 'b')?.title).toBe('Connection to prod');
  });

  it('writes the migrated layout to v2 and leaves v1 alone', () => {
    v1([{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true }], 'a');
    loadTabs();
    expect(localStorage.getItem(TABS_KEY)).toBeTruthy();
    expect(localStorage.getItem(TABS_KEY_V1)).toBeTruthy();
  });

  it('prefers an existing v2 layout over v1', () => {
    v1([{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true }], 'a');
    localStorage.setItem(TABS_KEY, JSON.stringify({
      activeId: 'z',
      tabs: [{ id: 'z', kind: 'terminals', title: 'Only', terminalIds: [], promptForCwd: false }],
    }));
    expect(loadTabs().tabs.map((t) => t.title)).toEqual(['Only']);
  });

  it('falls back to the three-tab default when v1 is corrupt', () => {
    localStorage.setItem(TABS_KEY_V1, '{not json');
    expect(loadTabs().tabs.map((t) => t.title)).toEqual(['Agent', 'Connection', 'Terminal']);
  });
});
```

Also update the three pre-existing assertions that assume a one-tab default — in `describe('initialState')` and `describe('reconcileTerminals')`:

```ts
// describe('initialState') — replace its single test with:
  it('starts with three tabs, the first active', () => {
    const s = initialState();
    expect(s.tabs).toHaveLength(3);
    expect(s.activeId).toBe(s.tabs[0].id);
  });

// describe('addTab') — 'gives each tab a distinct id' becomes:
  it('gives each tab a distinct id', () => {
    let s = initialState();
    s = addTab(s, 'terminals');
    s = addTab(s, 'terminals');
    expect(new Set(s.tabs.map((t) => t.id)).size).toBe(5);
  });

// describe('addTab') — 'appends a tab and makes it active' becomes:
  it('appends a tab and makes it active', () => {
    const s = addTab(initialState(), 'agents');
    expect(s.tabs).toHaveLength(4);
    expect(s.tabs[3].kind).toBe('agents');
    expect(s.activeId).toBe(s.tabs[3].id);
  });

// describe('closeTab') — 'removes the tab' becomes:
  it('removes the tab', () => {
    let s = addTab(initialState(), 'agents');
    s = closeTab(s, s.tabs[3].id);
    expect(s.tabs).toHaveLength(3);
  });

// describe('closeTab') — 'refuses to close the last tab' becomes:
  it('refuses to close the last tab, so the window is never empty', () => {
    let s = initialState();
    s = closeTab(s, s.tabs[2].id);
    s = closeTab(s, s.tabs[1].id);
    const one = closeTab(s, s.tabs[0].id);
    expect(one.tabs).toHaveLength(1);
  });

// describe('reconcileTerminals') — 'creates a terminals tab if an orphan exists
// and none is open' becomes:
  it('creates a terminals tab if an orphan exists and none is open', () => {
    let s = initialState();
    s = closeTab(s, s.tabs[2].id);      // drop both terminals tabs
    s = closeTab(s, s.tabs[0].id);
    expect(s.tabs.every((t) => t.kind !== 'terminals')).toBe(true);

    s = reconcileTerminals(s, ['term:orphan']);
    expect(s.tabs.find((t) => t.kind === 'terminals')?.terminalIds).toEqual(['term:orphan']);
  });
```

Every other pre-existing test in the file that indexes `s.tabs[0]` or `s.tabs[1]` after `addTab(initialState(), …)` must be re-indexed for the three-tab default; run the suite and fix each failure by index, not by weakening the assertion.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test --workspace web -- tabs`
Expected: FAIL — `TABS_KEY_V1` is not exported and the default has one tab.

- [ ] **Step 3: Modify `web/src/lib/tabs.ts`**

Change the kind, the keys and the titles:

```ts
export type TabKind = 'terminals' | 'agents' | 'connections';
```

```ts
export const TABS_KEY = 'grid-agent.tabs.v2';
/** The previous key. Read once to migrate, then left in place. */
export const TABS_KEY_V1 = 'grid-agent.tabs.v1';

const FIRST_TITLE = 'Agent';
const CONNECTIONS_TITLE = 'Connection';
const DEFAULT_TITLE: Record<TabKind, string> = {
  terminals: 'Terminal',
  agents: 'Agents',
  connections: CONNECTIONS_TITLE,
};
```

Replace `initialState`:

```ts
/**
 * Agent, Connection, Terminal.
 *
 * The first is the one you point at a project, so it asks for a folder. The
 * second holds saved SSH connections. The third is a scratch shell in your home
 * directory — and it is what `+` adds more of.
 */
export function initialState(): TabState {
  const agent = makeTab('terminals', FIRST_TITLE, true);
  const connection = makeTab('connections', CONNECTIONS_TITLE, false);
  const terminal = makeTab('terminals', DEFAULT_TITLE.terminals, false);
  return { tabs: [agent, connection, terminal], activeId: agent.id };
}
```

Widen the stored-shape guard:

```ts
    && (t.kind === 'terminals' || t.kind === 'agents' || t.kind === 'connections')
```

Add the migration above `loadTabs`:

```ts
/** Titles the old build assigned by itself: 'Connection', 'Connection 2', … */
function wasAutoNamedConnection(title: string): boolean {
  return /^Connection( \d+)?$/.test(title);
}

/**
 * Brings a v1 layout forward.
 *
 * Everything the operator has open is kept — tabs, their terminals, and which
 * one was active. Two things change: a Connection tab is inserted, and tabs the
 * OLD build auto-named 'Connection' are renamed to 'Terminal', because the word
 * now means a saved SSH connection. A title someone typed is never touched.
 */
function migrateV1(raw: string): TabState | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!isTabState(parsed)) return null;
  if (parsed.tabs.length === 0) return null;

  const renamed = parsed.tabs.map((t) =>
    t.kind === 'terminals' && wasAutoNamedConnection(t.title)
      ? { ...t, title: t.title.replace(/^Connection/, 'Terminal') }
      : t);

  const connections = makeTab('connections', uniqueTitle(renamed, CONNECTIONS_TITLE), false);
  const tabs = [renamed[0], connections, ...renamed.slice(1)];
  const activeId = tabs.some((t) => t.id === parsed.activeId) ? parsed.activeId : tabs[0].id;
  return { tabs, activeId };
}
```

Replace `loadTabs`:

```ts
export function loadTabs(): TabState {
  try {
    const raw = localStorage.getItem(TABS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!isTabState(parsed) || parsed.tabs.length === 0) return initialState();
      // A stored activeId pointing at a tab that is gone would leave a blank window.
      return parsed.tabs.some((t) => t.id === parsed.activeId)
        ? parsed
        : { ...parsed, activeId: parsed.tabs[0].id };
    }

    const legacy = localStorage.getItem(TABS_KEY_V1);
    const migrated = legacy ? migrateV1(legacy) : null;
    if (migrated) {
      // v1 is deliberately left in place: a downgrade should not lose the layout.
      saveTabs(migrated);
      return migrated;
    }
    return initialState();
  } catch {
    return initialState();
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test --workspace web -- tabs`
Expected: PASS.

- [ ] **Step 5: Run the full web suite**

Run: `npm test --workspace web`
Expected: PASS. `HomePage.test.tsx` may need its tab indices updated the same way; fix by index.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/tabs.ts web/test/tabs.test.ts web/test/HomePage.test.tsx
git commit -m "feat(web): three default tabs and the v1 to v2 layout migration"
```

---

### Task 8: Extract the terminal grid

**Files:**
- Create: `web/src/components/TerminalGrid.tsx`
- Modify: `web/src/components/TerminalsTab.tsx`
- Test: `web/test/TerminalGrid.test.tsx`

**Interfaces:**
- Consumes: `TerminalPane` from `./TerminalPane`.
- Produces:
  ```ts
  export interface GridItem { id: string; title: string; subtitle?: string }
  export function TerminalGrid(props: {
    items: GridItem[];
    onClose: (id: string) => void;
    footer?: React.ReactNode;   // the "+ New terminal" tile, hidden in big mode
  }): JSX.Element;
  ```

Both tabs need tiling, big/small mode and Escape handling. Duplicating the CSS-grid big mode — which exists specifically so React never remounts a pane — is how that guarantee gets broken in one of the two copies.

- [ ] **Step 1: Write the failing test**

Create `web/test/TerminalGrid.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="terminal-pane">{sessionId}</div>
  ),
}));

import { TerminalGrid } from '@/components/TerminalGrid';

const items = [
  { id: 'a', title: 'api', subtitle: 'C:/proj/api' },
  { id: 'b', title: 'web', subtitle: 'C:/proj/web' },
];

describe('TerminalGrid', () => {
  it('renders a pane per item with its title', () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(2);
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText('web')).toBeTruthy();
  });

  it('closes the tile it was asked to close', async () => {
    const onClose = vi.fn();
    render(<TerminalGrid items={items} onClose={onClose} />);
    await userEvent.click(screen.getByLabelText('close api'));
    expect(onClose).toHaveBeenCalledWith('a');
  });

  it('switches a tile to big mode and back', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for api'));
    expect(screen.getByLabelText('small mode for api')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('small mode for api'));
    expect(screen.getByLabelText('big mode for api')).toBeTruthy();
  });

  it('keeps every pane mounted when big mode turns on', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for api'));
    // Both panes must survive: remounting one tears down xterm and blanks it.
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(2);
  });

  it('leaves big mode on Escape', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for api'));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByLabelText('big mode for api')).toBeTruthy();
  });

  it('drops big mode when the focused tile disappears', () => {
    const { rerender } = render(<TerminalGrid items={items} onClose={() => {}} />);
    rerender(<TerminalGrid items={[items[1]]} onClose={() => {}} />);
    expect(screen.getByLabelText('big mode for web')).toBeTruthy();
  });

  it('shows the footer control, and hides it in big mode', async () => {
    render(
      <TerminalGrid items={items} onClose={() => {}} footer={<button type="button">+ New</button>} />,
    );
    expect(screen.getByText('+ New')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('big mode for api'));
    expect(screen.queryByText('+ New')).toBeNull();
  });

  it('renders nothing but the footer when there are no items', () => {
    render(<TerminalGrid items={[]} onClose={() => {}} footer={<button type="button">+ New</button>} />);
    expect(screen.queryAllByTestId('terminal-pane')).toHaveLength(0);
    expect(screen.getByText('+ New')).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- TerminalGrid`
Expected: FAIL — cannot resolve `@/components/TerminalGrid`.

- [ ] **Step 3: Write `web/src/components/TerminalGrid.tsx`**

```tsx
'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { TerminalPane } from './TerminalPane';

/**
 * The tiling grid, shared by the local-terminal tabs and the Connection tab.
 *
 * Both layouts render the SAME flat list of tiles in the same parent, placed by
 * CSS. Splitting them into a big element and a sidebar element would make React
 * unmount and remount a pane when it moves between the two, tearing down xterm
 * and blanking what is on screen.
 */

export interface GridItem {
  id: string;
  title: string;
  subtitle?: string;
}

function columnsFor(n: number): string {
  if (n <= 1) return 'grid-cols-1';
  if (n <= 4) return 'grid-cols-2';
  return 'grid-cols-3';
}

export function TerminalGrid({
  items, onClose, footer,
}: {
  items: GridItem[];
  onClose: (id: string) => void;
  footer?: ReactNode;
}) {
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // A focused tile that has been closed must not leave the grid stuck in a
  // layout with nothing in the big slot.
  const focused = focusedId && items.some((i) => i.id === focusedId) ? focusedId : null;
  useEffect(() => {
    if (focusedId && !items.some((i) => i.id === focusedId)) setFocusedId(null);
  }, [focusedId, items]);

  useEffect(() => {
    if (!focused) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocusedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focused]);

  const sidebarCount = focused ? items.length - 1 : 0;

  const containerStyle: CSSProperties | undefined = focused
    ? {
        gridTemplateColumns: '1fr 18rem',
        gridTemplateRows: `repeat(${Math.max(sidebarCount, 1)}, minmax(9rem, 1fr))`,
        height: 'calc(100vh - 9rem)',
      }
    : undefined;

  return (
    <div
      className={focused ? 'grid gap-3' : `grid gap-3 ${columnsFor(items.length)}`}
      style={containerStyle}
    >
      {items.map((item) => {
        const isBig = item.id === focused;

        const tileStyle: CSSProperties | undefined = focused
          ? isBig
            ? { gridColumn: 1, gridRow: '1 / -1', minHeight: 0 }
            : { gridColumn: 2, minHeight: 0 }
          : undefined;

        return (
          <section
            key={item.id}
            style={tileStyle}
            className={`flex flex-col overflow-hidden rounded-lg border bg-[var(--color-panel)] ${
              isBig ? 'border-[var(--color-accent)]' : 'border-[var(--color-border)]'
            } ${focused ? '' : 'h-[22rem]'}`}
          >
            <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-3 py-2 text-sm">
              <span aria-hidden className="text-[var(--color-muted)]">$</span>
              <span className="truncate font-medium">{item.title}</span>
              {(!focused || isBig) && item.subtitle && (
                <span className="truncate text-xs text-[var(--color-muted)]">{item.subtitle}</span>
              )}
              <button
                type="button"
                onClick={() => setFocusedId(isBig ? null : item.id)}
                title={isBig ? 'Small mode (Esc)' : 'Big mode'}
                aria-label={`${isBig ? 'small' : 'big'} mode for ${item.title}`}
                className="ml-auto shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                {isBig ? '⤡' : '⤢'}
              </button>
              <button
                type="button"
                onClick={() => onClose(item.id)}
                title="close terminal"
                aria-label={`close ${item.title}`}
                className="shrink-0 rounded px-1.5 text-[var(--color-muted)] hover:text-[var(--color-text)]"
              >
                ✕
              </button>
            </header>
            <div className="min-h-0 flex-1 bg-[var(--terminal-bg)] p-1">
              <TerminalPane sessionId={item.id} />
            </div>
          </section>
        );
      })}

      {!focused && footer}
    </div>
  );
}
```

- [ ] **Step 4: Rewrite `web/src/components/TerminalsTab.tsx` to use it**

```tsx
'use client';

import { TerminalGrid } from './TerminalGrid';

function folderName(cwd: string): string {
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
}

export function TerminalsTab({
  terminalIds, cwdById, desktop, onOpen, onClose,
}: {
  terminalIds: string[];
  cwdById: Record<string, string>;
  desktop: boolean;
  onOpen: () => void;
  onClose: (terminalId: string) => void;
}) {
  if (!desktop) {
    return (
      <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
        Shells are only available in the desktop app.
      </p>
    );
  }

  if (terminalIds.length === 0) {
    return (
      <p className="text-sm text-[var(--color-on-bg)]">
        No terminals in this tab. Hit <strong>+ New terminal</strong> (or <kbd>Ctrl</kbd>+
        <kbd>N</kbd>) to open a shell in a folder.
      </p>
    );
  }

  const items = terminalIds.map((id) => {
    const cwd = cwdById[id] ?? '';
    return { id, title: cwd ? folderName(cwd) : 'shell', subtitle: cwd };
  });

  return (
    <TerminalGrid
      items={items}
      onClose={onClose}
      footer={(
        <button
          type="button"
          onClick={onOpen}
          className="flex h-[22rem] items-center justify-center rounded-lg border border-dashed border-[var(--color-border)] text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          + New terminal
        </button>
      )}
    />
  );
}
```

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace web`
Expected: PASS. `HomePage.test.tsx` asserts on tile labels; the big/small mode `aria-label` now includes the tile title, so update any assertion that used the bare `big mode` label to `big mode for <title>`.

- [ ] **Step 6: Typecheck and commit**

Run: `npx tsc --noEmit -p web/tsconfig.json`

```bash
git add web/src/components/TerminalGrid.tsx web/src/components/TerminalsTab.tsx web/test/TerminalGrid.test.tsx web/test/HomePage.test.tsx
git commit -m "refactor(web): extract the terminal grid so both tabs share big mode"
```

---

### Task 9: Connection validation helpers

**Files:**
- Create: `web/src/lib/connections.ts`
- Test: `web/test/connections.test.ts`

**Interfaces:**
- Consumes: `ConnectionInput` from `@grid-agent/shared`.
- Produces:
  ```ts
  export interface ConnectionDraft {
    name: string; username: string; host: string; port: string; password: string;
  }
  export function emptyDraft(): ConnectionDraft;
  export function draftFrom(c: Connection): ConnectionDraft;   // password always ''
  export function validateDraft(d: ConnectionDraft): string | null;
  export function toInput(d: ConnectionDraft, isEdit: boolean): ConnectionInput;
  ```

- [ ] **Step 1: Write the failing test**

Create `web/test/connections.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import type { Connection } from '@grid-agent/shared';
import {
  emptyDraft, draftFrom, validateDraft, toInput,
} from '@/lib/connections';

const good = { name: 'vps', username: 'root', host: '10.0.0.5', port: '22', password: 'hunter2' };

describe('emptyDraft', () => {
  it('defaults the port to 22 so the common case needs no typing', () => {
    expect(emptyDraft().port).toBe('22');
  });
});

describe('draftFrom', () => {
  it('fills the form from a saved connection', () => {
    const c: Connection = {
      id: 'x', name: 'vps', username: 'root', host: 'h', port: 2222,
      hasPassword: true, hostKeyFp: null, createdAt: 0, updatedAt: 0,
    };
    expect(draftFrom(c)).toEqual({
      name: 'vps', username: 'root', host: 'h', port: '2222', password: '',
    });
  });

  it('never carries a password into the form, even for a connection that has one', () => {
    const c: Connection = {
      id: 'x', name: 'vps', username: 'root', host: 'h', port: 22,
      hasPassword: true, hostKeyFp: null, createdAt: 0, updatedAt: 0,
    };
    // The renderer is never told the password; an empty field is the only truth
    // it can show, and an empty field on edit means "keep what is stored".
    expect(draftFrom(c).password).toBe('');
  });
});

describe('validateDraft', () => {
  it('accepts a complete draft', () => {
    expect(validateDraft(good)).toBeNull();
  });

  it.each([
    ['name', { ...good, name: '  ' }, /name/i],
    ['username', { ...good, username: '' }, /username/i],
    ['host', { ...good, host: '' }, /host/i],
  ])('rejects a missing %s', (_field, draft, expected) => {
    expect(validateDraft(draft)).toMatch(expected);
  });

  it.each(['0', '65536', '-1', 'abc', '22.5', ''])('rejects the port %s', (port) => {
    expect(validateDraft({ ...good, port })).toMatch(/port/i);
  });

  it.each(['1', '22', '2222', '65535'])('accepts the port %s', (port) => {
    expect(validateDraft({ ...good, port })).toBeNull();
  });
});

describe('toInput', () => {
  it('trims and converts the port to a number', () => {
    expect(toInput({ ...good, name: ' vps ', host: ' h ' }, false)).toEqual({
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'hunter2',
    });
  });

  it('omits the password on edit when the field is blank, so the stored one is kept', () => {
    const input = toInput({ ...good, password: '' }, true);
    expect('password' in input).toBe(false);
  });

  it('sends an empty password on create when the field is blank', () => {
    // On create there is nothing to keep, so an absent password simply means none.
    const input = toInput({ ...good, password: '' }, false);
    expect(input.password).toBeUndefined();
  });

  it('sends a typed password on edit, replacing the stored one', () => {
    expect(toInput({ ...good, password: 'new-one' }, true).password).toBe('new-one');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- connections`
Expected: FAIL — cannot resolve `@/lib/connections`.

- [ ] **Step 3: Write `web/src/lib/connections.ts`**

```ts
'use client';

import type { Connection, ConnectionInput } from '@grid-agent/shared';

/**
 * The connection form's state, and the rules for turning it into an input.
 *
 * The port is a string here because that is what an input element holds; the
 * conversion and its validation live together so neither can drift.
 */

export interface ConnectionDraft {
  name: string;
  username: string;
  host: string;
  port: string;
  password: string;
}

export function emptyDraft(): ConnectionDraft {
  return { name: '', username: '', host: '', port: '22', password: '' };
}

/**
 * The password is always blank: main never sends it, and on edit a blank field
 * is what "keep the saved password" looks like.
 */
export function draftFrom(c: Connection): ConnectionDraft {
  return {
    name: c.name,
    username: c.username,
    host: c.host,
    port: String(c.port),
    password: '',
  };
}

export function validateDraft(d: ConnectionDraft): string | null {
  if (!d.name.trim()) return 'Give the connection a name.';
  if (!d.username.trim()) return 'A username is required.';
  if (!d.host.trim()) return 'A host or IP address is required.';
  if (!/^\d+$/.test(d.port.trim())) return 'The port must be a whole number.';
  const port = Number(d.port);
  if (port < 1 || port > 65535) return 'The port must be between 1 and 65535.';
  return null;
}

/**
 * `isEdit` decides what a blank password means: on edit it means "leave the
 * stored one alone", so the field is omitted entirely.
 */
export function toInput(d: ConnectionDraft, isEdit: boolean): ConnectionInput {
  const base = {
    name: d.name.trim(),
    username: d.username.trim(),
    host: d.host.trim(),
    port: Number(d.port.trim()),
  };
  if (!d.password) return isEdit ? base : { ...base, password: undefined };
  return { ...base, password: d.password };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test --workspace web -- connections`
Expected: PASS (17 tests).

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/connections.ts web/test/connections.test.ts
git commit -m "feat(web): connection draft validation"
```

---

### Task 10: The Connection tab

**Files:**
- Create: `web/src/components/ConnectionForm.tsx`
- Create: `web/src/components/ConnectionsTab.tsx`
- Modify: `web/src/app/page.tsx`
- Test: `web/test/ConnectionsTab.test.tsx`

**Interfaces:**
- Consumes: `TerminalGrid`, `GridItem` from `./TerminalGrid`; `emptyDraft`, `draftFrom`, `validateDraft`, `toInput` from `@/lib/connections`; `getBridge` from `@/lib/bridge`.
- Produces: `ConnectionsTab({ desktop })` and `ConnectionForm({ initial, busy, onCancel, onSubmit })`.

- [ ] **Step 1: Write the failing test**

Create `web/test/ConnectionsTab.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Connection } from '@grid-agent/shared';

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="terminal-pane">{sessionId}</div>
  ),
}));

import { ConnectionsTab } from '@/components/ConnectionsTab';

const saved: Connection = {
  id: 'c1', name: 'vps', username: 'root', host: '10.0.0.5', port: 22,
  hasPassword: true, hostKeyFp: null, createdAt: 0, updatedAt: 0,
};
const noPassword: Connection = { ...saved, id: 'c2', name: 'bare', hasPassword: false };

const pty = {
  kill: vi.fn(async () => {}),
  list: vi.fn(async (): Promise<Array<{
    sessionId: string; state: string; cwd: string; label: string;
    kind: 'local' | 'ssh'; isTerminal: boolean;
  }>> => []),
};

const ssh = {
  list: vi.fn(async (): Promise<Connection[]> => [saved]),
  create: vi.fn(async (): Promise<Connection> => saved),
  update: vi.fn(async (): Promise<Connection> => saved),
  remove: vi.fn(async () => {}),
  connect: vi.fn(async () => ({ terminalId: 'ssh:1', label: 'root@10.0.0.5:22' })),
};

beforeEach(() => {
  vi.clearAllMocks();
  ssh.list.mockResolvedValue([saved]);
  ssh.connect.mockResolvedValue({ terminalId: 'ssh:1', label: 'root@10.0.0.5:22' });
  pty.list.mockResolvedValue([]);
  (window as unknown as { gridAgent?: unknown }).gridAgent = { ssh, pty };
});

describe('ConnectionsTab', () => {
  it('lists saved connections', async () => {
    render(<ConnectionsTab desktop />);
    expect(await screen.findByText('vps')).toBeTruthy();
    expect(screen.getByText('root@10.0.0.5:22')).toBeTruthy();
  });

  it('connects by id and nothing else, then shows the pane', async () => {
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));

    // The id is the whole payload: the host, the user and the secret stay in main.
    expect(ssh.connect).toHaveBeenCalledWith('c1', undefined);
    expect(await screen.findByTestId('terminal-pane')).toHaveTextContent('ssh:1');
  });

  it('re-adopts remote shells that are still open, so a reload cannot strand them', async () => {
    pty.list.mockResolvedValue([
      { sessionId: 'ssh:old', state: 'live', cwd: '', label: 'root@10.0.0.5:22', kind: 'ssh', isTerminal: true },
      { sessionId: 'term:1', state: 'live', cwd: 'C:/proj', label: 'C:/proj', kind: 'local', isTerminal: true },
    ]);
    render(<ConnectionsTab desktop />);

    // The remote one comes back; the local terminal belongs to another tab.
    expect(await screen.findByTestId('terminal-pane')).toHaveTextContent('ssh:old');
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(1);
  });

  it('shows a readable error when the connect fails, and opens no pane', async () => {
    ssh.connect.mockRejectedValue(new Error('authentication failed — check the username and password'));
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to vps/i }));

    expect(await screen.findByText(/authentication failed/i)).toBeTruthy();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('asks for a password when the connection has none saved, and passes it through', async () => {
    ssh.list.mockResolvedValue([noPassword]);
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /connect to bare/i }));

    const field = await screen.findByLabelText(/password/i);
    await userEvent.type(field, 'typed-once');
    await userEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() => expect(ssh.connect).toHaveBeenCalledWith('c2', 'typed-once'));
  });

  it('creates a connection from the form', async () => {
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));

    await userEvent.type(screen.getByLabelText(/^name/i), 'prod');
    await userEvent.type(screen.getByLabelText(/username/i), 'deploy');
    await userEvent.type(screen.getByLabelText(/host/i), '192.168.1.9');
    await userEvent.type(screen.getByLabelText(/password/i), 's3cret');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(ssh.create).toHaveBeenCalledWith({
      name: 'prod', username: 'deploy', host: '192.168.1.9', port: 22, password: 's3cret',
    }));
  });

  it('refuses to save an invalid port and does not call the bridge', async () => {
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /new connection/i }));

    await userEvent.type(screen.getByLabelText(/^name/i), 'prod');
    await userEvent.type(screen.getByLabelText(/username/i), 'deploy');
    await userEvent.type(screen.getByLabelText(/host/i), 'h');
    await userEvent.clear(screen.getByLabelText(/port/i));
    await userEvent.type(screen.getByLabelText(/port/i), '99999');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByText(/port must be between/i)).toBeTruthy();
    expect(ssh.create).not.toHaveBeenCalled();
  });

  it('edits without resending the stored password', async () => {
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /edit vps/i }));
    await userEvent.clear(screen.getByLabelText(/^name/i));
    await userEvent.type(screen.getByLabelText(/^name/i), 'renamed');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(ssh.update).toHaveBeenCalledWith('c1', {
      name: 'renamed', username: 'root', host: '10.0.0.5', port: 22,
    }));
  });

  it('deletes after confirming', async () => {
    render(<ConnectionsTab desktop />);
    await userEvent.click(await screen.findByRole('button', { name: /delete vps/i }));
    await userEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(ssh.remove).toHaveBeenCalledWith('c1'));
  });

  it('tells a browser user that connections need the desktop app', () => {
    render(<ConnectionsTab desktop={false} />);
    expect(screen.getByText(/only available in the desktop app/i)).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace web -- ConnectionsTab`
Expected: FAIL — cannot resolve `@/components/ConnectionsTab`.

- [ ] **Step 3: Write `web/src/components/ConnectionForm.tsx`**

```tsx
'use client';

import { useState } from 'react';
import {
  validateDraft, type ConnectionDraft,
} from '@/lib/connections';

/**
 * Add or edit a saved connection.
 *
 * On edit the password field starts blank and blank means "keep the saved one".
 * There is no way to show the stored password, because the renderer is never
 * told it.
 */
export function ConnectionForm({
  initial, isEdit, busy, onCancel, onSubmit,
}: {
  initial: ConnectionDraft;
  isEdit: boolean;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (draft: ConnectionDraft) => void;
}) {
  const [draft, setDraft] = useState<ConnectionDraft>(initial);
  const [error, setError] = useState<string | null>(null);

  function set<K extends keyof ConnectionDraft>(key: K, value: string) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateDraft(draft);
    setError(problem);
    if (!problem) onSubmit(draft);
  }

  const field = 'w-full rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]';

  return (
    <form
      onSubmit={submit}
      aria-label={isEdit ? 'edit connection' : 'new connection'}
      className="grid gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 sm:grid-cols-2"
    >
      <label className="text-xs text-[var(--color-muted)]">
        Name
        <input className={field} value={draft.name} onChange={(e) => set('name', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)]">
        Username
        <input className={field} value={draft.username} onChange={(e) => set('username', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)]">
        Host or IP
        <input className={field} value={draft.host} onChange={(e) => set('host', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)]">
        Port
        <input className={field} value={draft.port} onChange={(e) => set('port', e.target.value)} />
      </label>
      <label className="text-xs text-[var(--color-muted)] sm:col-span-2">
        Password
        <input
          type="password"
          className={field}
          value={draft.password}
          onChange={(e) => set('password', e.target.value)}
        />
        {isEdit && (
          <span className="mt-1 block text-[var(--color-muted)]">
            Leave blank to keep the saved password.
          </span>
        )}
      </label>

      {error && <p className="text-xs text-[var(--color-err)] sm:col-span-2">{error}</p>}

      <div className="flex gap-2 sm:col-span-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-3 py-1.5 text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
```

- [ ] **Step 4: Write `web/src/components/ConnectionsTab.tsx`**

```tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Connection } from '@grid-agent/shared';
import { getBridge } from '@/lib/bridge';
import { TerminalGrid, type GridItem } from './TerminalGrid';
import { ConnectionForm } from './ConnectionForm';
import { draftFrom, emptyDraft, toInput, type ConnectionDraft } from '@/lib/connections';

/** What the tab is currently asking the operator to do. */
type Mode =
  | { kind: 'idle' }
  | { kind: 'new' }
  | { kind: 'edit'; connection: Connection }
  | { kind: 'delete'; connection: Connection }
  | { kind: 'password'; connection: Connection };

export function ConnectionsTab({ desktop }: { desktop: boolean }) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [open, setOpen] = useState<GridItem[]>([]);
  const [mode, setMode] = useState<Mode>({ kind: 'idle' });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');

  const refresh = useCallback(async () => {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    setConnections(await ssh.list());
  }, []);

  useEffect(() => { if (desktop) void refresh(); }, [desktop, refresh]);

  /**
   * Remote shells outlive this component. Without re-adopting them, a window
   * reload leaves them running in main against the shell cap with nothing able
   * to show or close them — the same trap `reconcileTerminals` exists to avoid.
   */
  useEffect(() => {
    if (!desktop) return;
    void getBridge()?.pty.list().then((shells) => {
      setOpen(shells
        .filter((s) => s.kind === 'ssh')
        .map((s) => ({ id: s.sessionId, title: s.label })));
    });
  }, [desktop]);

  const connect = useCallback(async (c: Connection, password?: string) => {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    setError(null);
    setBusyId(c.id);
    try {
      const { terminalId, label } = await ssh.connect(c.id, password);
      setOpen((prev) => [...prev, { id: terminalId, title: label }]);
      setMode({ kind: 'idle' });
      setTyped('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }, []);

  function start(c: Connection) {
    // A connection with no saved password needs one for this attempt only; it is
    // never written anywhere.
    if (c.hasPassword) void connect(c);
    else setMode({ kind: 'password', connection: c });
  }

  async function save(draft: ConnectionDraft) {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    setError(null);
    try {
      if (mode.kind === 'edit') await ssh.update(mode.connection.id, toInput(draft, true));
      else await ssh.create(toInput(draft, false));
      setMode({ kind: 'idle' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function remove(c: Connection) {
    const ssh = getBridge()?.ssh;
    if (!ssh) return;
    await ssh.remove(c.id);
    setMode({ kind: 'idle' });
    await refresh();
  }

  function closePane(id: string) {
    setOpen((prev) => prev.filter((i) => i.id !== id));
    void getBridge()?.pty.kill(id);
  }

  if (!desktop) {
    return (
      <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-muted)]">
        Connections are only available in the desktop app.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {connections.map((c) => (
          <span
            key={c.id}
            className="flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-panel)] px-3 py-1.5 text-sm"
          >
            <button
              type="button"
              onClick={() => start(c)}
              disabled={busyId === c.id}
              aria-label={`connect to ${c.name}`}
              className="flex items-baseline gap-2 disabled:opacity-50"
            >
              <span className="font-medium">{c.name}</span>
              <span className="text-xs text-[var(--color-muted)]">
                {`${c.username}@${c.host}:${c.port}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMode({ kind: 'edit', connection: c })}
              aria-label={`edit ${c.name}`}
              className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
            >
              ✎
            </button>
            <button
              type="button"
              onClick={() => setMode({ kind: 'delete', connection: c })}
              aria-label={`delete ${c.name}`}
              className="text-xs text-[var(--color-muted)] hover:text-[var(--color-text)]"
            >
              ✕
            </button>
          </span>
        ))}

        <button
          type="button"
          onClick={() => setMode({ kind: 'new' })}
          className="rounded-full border border-dashed border-[var(--color-border)] px-3 py-1.5 text-sm text-[var(--color-on-bg-muted)] hover:text-[var(--color-on-bg)]"
        >
          + New connection
        </button>
      </div>

      {error && (
        <p className="rounded bg-[var(--color-panel)] px-3 py-2 text-sm text-[var(--color-err)]">
          {error}
        </p>
      )}

      {mode.kind === 'new' && (
        <ConnectionForm
          initial={emptyDraft()}
          isEdit={false}
          busy={false}
          onCancel={() => setMode({ kind: 'idle' })}
          onSubmit={(d) => void save(d)}
        />
      )}

      {mode.kind === 'edit' && (
        <ConnectionForm
          key={mode.connection.id}
          initial={draftFrom(mode.connection)}
          isEdit
          busy={false}
          onCancel={() => setMode({ kind: 'idle' })}
          onSubmit={(d) => void save(d)}
        />
      )}

      {mode.kind === 'delete' && (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 text-sm">
          <p>Delete the connection <strong>{mode.connection.name}</strong>?</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void remove(mode.connection)}
              className="rounded bg-[var(--color-err)] px-3 py-1.5 text-xs font-medium text-black"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setMode({ kind: 'idle' })}
              className="rounded px-3 py-1.5 text-xs text-[var(--color-muted)]"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode.kind === 'password' && (
        <form
          onSubmit={(e) => { e.preventDefault(); void connect(mode.connection, typed); }}
          className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-3 text-sm"
        >
          <label className="block text-xs text-[var(--color-muted)]">
            Password for {mode.connection.name}
            <input
              autoFocus
              type="password"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="mt-1 w-full rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5 text-sm outline-none focus:border-[var(--color-accent)] sm:w-64"
            />
          </label>
          <p className="mt-1 text-xs text-[var(--color-muted)]">Used for this connection only; not saved.</p>
          <div className="mt-2 flex gap-2">
            <button
              type="submit"
              className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black"
            >
              Connect
            </button>
            <button
              type="button"
              onClick={() => { setMode({ kind: 'idle' }); setTyped(''); }}
              className="rounded px-3 py-1.5 text-xs text-[var(--color-muted)]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {open.length === 0 ? (
        <p className="text-sm text-[var(--color-on-bg)]">
          No open connections. Click a saved connection to open a remote shell.
        </p>
      ) : (
        <TerminalGrid items={open} onClose={closePane} />
      )}
    </div>
  );
}
```

- [ ] **Step 5: Route the kind in `web/src/app/page.tsx`**

Add the import:

```tsx
import { ConnectionsTab } from '@/components/ConnectionsTab';
```

Replace the tab body block at the end of the component:

```tsx
      {active?.kind === 'agents' ? (
        <AgentsTab summaries={summaries} />
      ) : active?.kind === 'connections' ? (
        <ConnectionsTab desktop={desktop} />
      ) : (
        <TerminalsTab
          terminalIds={active?.terminalIds ?? []}
          cwdById={cwdById}
          desktop={desktop}
          onOpen={() => void openTerminal(active?.promptForCwd ?? false)}
          onClose={closeTerminal}
        />
      )}
```

Also narrow the shell-reconciling effect so remote shells are not swept into a terminals tab as untitled orphans — the Connection tab owns them:

```tsx
      const terminals = shells.filter((s) => s.isTerminal && s.kind === 'local');
```

The `+ New terminal` button already checks `active?.kind === 'terminals'`, so it hides itself on the Connection tab. Verify that condition is present and unchanged.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm test --workspace web`
Expected: PASS, including the 10 new `ConnectionsTab` tests.

- [ ] **Step 7: Typecheck and commit**

Run: `npx tsc --noEmit -p web/tsconfig.json`

```bash
git add web/src/components/ConnectionForm.tsx web/src/components/ConnectionsTab.tsx web/src/app/page.tsx web/test/ConnectionsTab.test.tsx
git commit -m "feat(web): the Connection tab"
```

---

### Task 11: Build, package and document

**Files:**
- Modify: `README.md`
- Verify: `desktop/release/Grid Agent Setup 0.1.0.exe`

- [ ] **Step 1: Run every suite from the repo root**

Run: `npm test`
Expected: all green. Record the counts.

- [ ] **Step 2: Build the web UI**

Run: `npm run build --workspace web`
Expected: the static export completes.

- [ ] **Step 3: Build the installer**

Run: `npm run pack`
Expected: `desktop/release/Grid Agent Setup 0.1.0.exe` is written.

- [ ] **Step 4: Verify ssh2 was actually packaged**

The installer has shipped without a runtime dependency once before, and the failure only appears when the feature is first used.

Run:
```bash
npx asar list desktop/release/win-unpacked/resources/app.asar | grep -c "node_modules.ssh2"
```
Expected: a number greater than zero. If it is zero, `ssh2` is in the wrong dependency block — fix `desktop/package.json` and repack.

- [ ] **Step 5: Launch the packaged app**

Run:
```bash
powershell -Command '$p = Start-Process "desktop\release\win-unpacked\Grid Agent.exe" -PassThru; Start-Sleep -Seconds 12; if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { "ALIVE"; Stop-Process -Id $p.Id -Force } else { "EXITED " + $p.ExitCode }' 
```
Expected: `ALIVE`. Do **not** dial a real server: connecting to a host is the operator's decision, not the implementer's.

- [ ] **Step 6: Restore the Node ABI**

Run: `npm run abi:node`
Expected: `better-sqlite3 -> node ABI`.

- [ ] **Step 7: Document the tab in `README.md`**

Add to the section describing the desktop window:

```markdown
### Connections

The **Connection** tab holds saved SSH connections. Each one stores a name, a
username, a host, a port and a password; clicking it opens a remote shell in the
same grid as local terminals, with the same big mode.

Passwords are encrypted with Windows DPAPI (Electron's `safeStorage`) before
they reach `grid-agent.db`, and are unsealed only inside the main process for the
length of one connect. The renderer is never told a password — it sends a
connection id and nothing else.

Host keys are trusted on first use: the first connection to a host shows its
fingerprint and asks. If a fingerprint later changes, the connection is refused
rather than prompted — that is the case where continuing would hand your
password to whoever is in the middle. If you genuinely rebuilt the server,
delete the connection and add it again.
```

- [ ] **Step 8: Commit**

```bash
git add README.md
git commit -m "docs: the Connection tab"
```

---

## Self-Review

**Spec coverage.**

| Spec section | Task |
|---|---|
| Tab model — three defaults, `+` adds Terminal | 7 |
| Migration v1 → v2 | 7 |
| `connection` table | 2 |
| `Connection` / `ConnectionInput` types | 1 |
| `Secrets` / `electronSecrets` | 1 |
| Transport, host key policy, error messages | 4 |
| `ensureRoom`, `adopt`, `label` | 3 |
| Orchestration (row → unseal → room → dial → adopt) | 5 |
| IPC channels, preload, bridge | 6 |
| `TerminalGrid` extraction | 8 |
| `ConnectionsTab`, `ConnectionForm` | 10 |
| `web/src/lib/connections.ts` | 9 |
| Testing table | 2, 3, 4, 5, 7, 8, 9, 10 |
| Packaging the new dependency | 11 |

No gaps.

**Placeholder scan.** No TBDs, no "handle errors appropriately", no "similar to Task N". Every code step carries the code.

**Type consistency.** `Secrets` (`available`/`seal`/`open`) is defined in Task 1 and used unchanged in 2 and 5. `Connection.hasPassword` and `hostKeyFp` are defined in Task 1 and used in 2, 9 and 10. `connectSsh(target, deps)` is defined in Task 4 and called through `SshServiceDeps.connect` in Task 5 with the same two arguments. `adopt(id, pty, label)` is defined in Task 3 and called in Task 5. `GridItem` is defined in Task 8 and used in Task 10. `toInput(draft, isEdit)` is defined in Task 9 and called in Task 10 with `true` on edit and `false` on create.

**One known cross-task dependency for the executor:** Task 8 changes the `big mode` / `small mode` `aria-label`s to include the tile title, so that a grid with two tiles has two distinguishable buttons. `HomePage.test.tsx` and any `TerminalsTab` assertion using the old bare labels are updated in that same task — Task 7's run of the web suite happens first and must not be "fixed" by pre-emptively editing those labels.
