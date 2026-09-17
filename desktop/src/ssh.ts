import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { PtyLike } from './pty-manager.ts';

/**
 * An SSH shell channel, shaped like a local PTY.
 *
 * Rowan uses the ssh2 library rather than spawning the system `ssh.exe` for one
 * reason: ssh.exe reads its password from its own console, so a saved password
 * could only ever be something you copy and paste. Here it is a real login.
 *
 * The client is injected so the whole handshake — including the host key policy,
 * which is the security-relevant part — is testable with no server anywhere.
 */

/** The slice of ssh2's Client we depend on. */
export interface SshClientLike {
  // `any` here (not `never`) because implementers register concrete-typed callbacks
  // for a single generic event name; `never` would reject any real callback shape
  // when a class implements this interface directly (as the test's FakeClient does).
  on(event: string, cb: (arg: any) => void): unknown;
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
