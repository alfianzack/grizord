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

  // The stored password wins: a typed one is only ever used when none is saved.
  // This makes "a typed password never overrides a stored one" true by
  // construction rather than a promise the renderer keeps — it is used for this
  // connect and then dropped.
  let stored: string | null;
  try {
    stored = revealPassword(deps.db, deps.secrets, id);
  } catch {
    // secrets.open() throwing is expected and survivable: a database copied
    // from another Windows account cannot be decrypted — DPAPI is keyed to the
    // account, not the file. A typed password (offered because hasPassword lies
    // about readability here) still works; otherwise send the operator to
    // re-enter one rather than crashing on a raw crypto error.
    if (typedPassword) stored = null;
    else {
      throw new Error(
        `the saved password for ${conn.name} can't be read on this machine — `
        + 'edit the connection and re-enter the password',
      );
    }
  }
  const password = stored ?? typedPassword;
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
