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

  it('never lets a typed password override one already stored', async () => {
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'stored-secret',
    });

    await connectConnection(deps, c.id, 'typed-attempt');

    expect(connect.mock.calls[0][0].password).toBe('stored-secret');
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

  it('fails with a readable message naming the connection when the stored password cannot be decrypted', async () => {
    // secrets.open() throwing is expected and survivable — e.g. grid-agent.db copied
    // from another Windows account, which DPAPI refuses to decrypt. It must
    // surface as an actionable message, not a raw crash, and must not dial.
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'hunter2',
    });
    deps.secrets = {
      ...fakeSecrets(),
      open: () => { throw new Error('DPAPI: decryption failed'); },
    };

    await expect(connectConnection(deps, c.id)).rejects.toThrow(/vps/);
    await expect(connectConnection(deps, c.id)).rejects.toThrow(/can't be read on this machine/i);
    expect(connect).not.toHaveBeenCalled();
  });

  it('falls back to a typed password when the stored one cannot be decrypted', async () => {
    const { deps, connect } = harness();
    const c = createConnection(db, fakeSecrets(), {
      name: 'vps', username: 'root', host: 'h', port: 22, password: 'hunter2',
    });
    deps.secrets = {
      ...fakeSecrets(),
      open: () => { throw new Error('DPAPI: decryption failed'); },
    };

    await connectConnection(deps, c.id, 'typed-recovery');
    expect(connect.mock.calls[0][0].password).toBe('typed-recovery');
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
