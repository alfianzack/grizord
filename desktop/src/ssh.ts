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
  // `unknown` here (not the brief's `never`) because a class implementing this
  // interface directly — as the test's FakeClient does — cannot satisfy an `on`
  // whose callback parameter is `never`: TypeScript's method-bivariance relaxation
  // does not reach into the nested callback type. `unknown` typechecks cleanly
  // against both the fake and every registration below.
  on(event: string, cb: (arg: unknown) => void): unknown;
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
  /**
   * Node stream backpressure, which a ClientChannel has because it is a Duplex.
   * Pausing stops us reading; the remote then blocks on its own channel window
   * and nothing is dropped.
   */
  pause(): void;
  resume(): void;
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

// No 'client-socket' case here — that is the level ssh2 reports for a
// hostVerifier rejection, and it never reaches this default path: the
// hostVerifier callback in connectSsh below always sets `rejection` first, so
// the `client.on('error', ...)` handler above prefers that readable message
// over calling this function at all. If that invariant ever breaks, a
// changed-fingerprint refusal would surface as "could not connect to <host>"
// instead of naming the real reason.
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
    /** The reason the host key check failed, so `error`/`close` can report it usefully. */
    let rejection: Error | null = null;

    const done = (fn: () => void) => { if (!settled) { settled = true; fn(); } };

    client.on('error', ((err: SshError) => {
      done(() => reject(rejection ?? readable(err, t.host)));
    }) as never);

    // ssh2 clears the readyTimeout and emits a plain socket 'close' — no 'error' —
    // when the far end drops the connection before 'ready' (hosts.deny, MaxStartups
    // throttling, a non-SSH service on the port, a server that hangs up after the
    // banner). Without this, the promise would never settle and the client would
    // leak. Guarded by the same `done()`, so it is inert after a successful resolve.
    client.on('close', (() => {
      done(() => reject(rejection ?? new Error(`${t.host} closed the connection`)));
    }));

    client.on('ready', (() => {
      client.shell({ cols: t.cols, rows: t.rows, term: 'xterm-256color' }, (err, stream) => {
        if (err) {
          client.end(); // authenticated but the channel never opened — don't leak it.
          done(() => reject(new Error(`could not open a shell on ${t.host}`)));
          return;
        }
        done(() => resolve(wrap(client, stream)));
      });
    }));

    client.connect({
      host: t.host,
      port: t.port,
      username: t.username,
      password: t.password,
      readyTimeout: 20_000,
      /**
       * Keep an idle session open.
       *
       * Left alone, a NAT, a firewall or the server itself eventually decides a
       * quiet connection is dead and closes it — which is why the usual remedy
       * is leaving something like `top` running in a spare shell to manufacture
       * traffic. Asking the server for a sign of life every 30s does the same
       * thing properly, well inside the 60-300s idle timers those middleboxes
       * typically use.
       *
       * It cuts both ways, deliberately: three unanswered keepalives and ssh2
       * gives up, so a connection that has genuinely died is reported in ~90s
       * rather than leaving a pane that looks alive and is not. The pane then
       * offers Reconnect.
       *
       * This reaches the connection, not the login. A server that logs you out
       * on its own — bash's TMOUT, or sshd's own ClientAliveInterval — is a
       * different mechanism and no client keepalive prevents it.
       */
      keepaliveInterval: 30_000,
      keepaliveCountMax: 3,
      /**
       * Trust on first use. A CHANGED fingerprint is refused outright and is not
       * overridable from the UI: that is exactly the case where continuing hands
       * the password to whoever is in the middle.
       */
      hostVerifier: (key: Buffer, cb: (ok: boolean) => void) => {
        const fp = fingerprint(key);
        if (t.knownFp === null) {
          void deps.trustHostKey(fp, t.host).then(
            (ok) => {
              // A human can take long enough comparing a fingerprint that readyTimeout
              // (or a transport failure) settles the promise first. Don't persist trust
              // for a connection that has already been given up on.
              if (ok) { if (!settled) deps.rememberHostKey(fp); }
              else rejection = new Error(`host key for ${t.host} was not trusted`);
              cb(ok);
            },
            () => {
              // The prompt itself failed (IPC error, window destroyed, …). Treat it as
              // a refusal rather than leaving `cb` uncalled — which would stall the
              // handshake until readyTimeout and, worse, leave this rejection unhandled.
              rejection = new Error('could not confirm the host key');
              cb(false);
            },
          );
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
  /** The real exit status, when the remote shell reports one before closing. */
  let exitCode = 0;
  // ssh2's ClientChannel 'exit' has two shapes: `(code: number)` for a normal exit,
  // and `(code: null, signal: string, ...)` when the remote process was killed by a
  // signal (SIGTERM, SIGKILL, ...). Typing both here — rather than casting the
  // handler away — is what caught the second shape: a signal kill is not a clean
  // exit, so it must not fall back to the "no exit event at all" default of 0.
  stream.on('exit', (code: number | null, _signal?: string) => {
    exitCode = typeof code === 'number' ? code : 1;
  });

  return {
    onData(cb) {
      stream.on('data', ((chunk: Buffer | string) => cb(chunk.toString())) as never);
    },
    onExit(cb) {
      stream.on('close', () => cb({ exitCode }));
    },
    write(data) { stream.write(data); },
    // Node stream backpressure: pausing stops us reading, the remote blocks on
    // its own window, and nothing is dropped.
    pause() { stream.pause(); },
    resume() { stream.resume(); },
    resize(cols, rows) { stream.setWindow(rows, cols); },
    kill() { try { stream.close(); } catch { /* already gone */ } client.end(); },
  };
}
