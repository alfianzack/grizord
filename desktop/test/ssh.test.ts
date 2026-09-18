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
  /** Set by a test to make `shell()` fail instead of succeeding. */
  shellErr: Error | null = null;
  #handlers = new Map<string, (arg: unknown) => void>();

  on(event: string, cb: (arg: unknown) => void) { this.#handlers.set(event, cb); return this; }
  connect(cfg: Record<string, unknown>) { this.config = cfg; }
  shell(opts: { cols: number; rows: number }, cb: (e: Error | null, s: SshStreamLike) => void) {
    this.shellOpts = opts;
    if (this.shellErr) { cb(this.shellErr, this.stream); return; }
    cb(null, this.stream);
  }
  end() { this.ended = true; }

  /** Simulate the server completing authentication. */
  becomeReady() { this.#handlers.get('ready')?.(undefined); }
  /** Simulate a transport-level failure. */
  fail(err: Error) { this.#handlers.get('error')?.(err); }
  /**
   * Simulate the far end dropping the connection with no 'error' at all — a clean
   * FIN before 'ready' (hosts.deny, MaxStartups throttling, a non-SSH service, a
   * server that hangs up after the banner).
   */
  hangUp() { this.#handlers.get('close')?.(undefined); }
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
  paused = false;
  #data: ((c: Buffer | string) => void)[] = [];
  #close: (() => void)[] = [];
  #exit: ((code: number | null, signal?: string) => void)[] = [];

  on(event: string, cb: (...a: never[]) => void) {
    if (event === 'data') this.#data.push(cb as (c: Buffer | string) => void);
    if (event === 'close') this.#close.push(cb as () => void);
    if (event === 'exit') this.#exit.push(cb as (code: number | null, signal?: string) => void);
    return this;
  }
  write(d: string) { this.written.push(d); }
  setWindow(rows: number, cols: number) { this.window = { rows, cols }; }
  close() { this.closed = true; }
  pause() { this.paused = true; }
  resume() { this.paused = false; }

  emit(d: string) { for (const cb of this.#data) cb(Buffer.from(d, 'utf8')); }
  /** Simulate the remote command exiting normally, as ssh2 does — before the channel closes. */
  exit(code: number) { for (const cb of this.#exit) cb(code); }
  /** Simulate the remote command being killed by a signal — ssh2's other 'exit' shape. */
  exitBySignal(signal: string) { for (const cb of this.#exit) cb(null, signal); }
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

  it('treats a failing trust prompt as a refusal, not a hang', async () => {
    const client = new FakeClient();
    const promise = connectSsh({ ...target, knownFp: null }, {
      trustHostKey: async () => { throw new Error('dialog crashed'); },
      rememberHostKey: () => {},
      makeClient: () => client,
    });
    await expect(client.verify(KEY)).resolves.toBe(false);
    await expect(promise).rejects.toThrow(/confirm the host key/i);
  });

  it('does not remember a host key once the connection has already failed while asking', async () => {
    const client = new FakeClient();
    const remembered: string[] = [];
    let releaseTrust: (ok: boolean) => void = () => {};
    const trust = new Promise<boolean>((resolve) => { releaseTrust = resolve; });
    const promise = connectSsh({ ...target, knownFp: null }, {
      trustHostKey: () => trust,
      rememberHostKey: (fp) => remembered.push(fp),
      makeClient: () => client,
    });

    // The operator is being asked; nothing has answered yet.
    const verifier = client.config.hostVerifier as (k: Buffer, cb: (ok: boolean) => void) => void;
    verifier(KEY, () => {});

    // The transport gives up (e.g. readyTimeout) before the operator answers.
    client.fail(Object.assign(new Error('raw ssh2 text'), { code: 'ETIMEDOUT' }));
    await expect(promise).rejects.toThrow(/timed out/i);

    // The operator finally says "yes", after the connection is already dead.
    releaseTrust(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(remembered).toEqual([]);
  });
});

describe('connectSsh session', () => {
  it('asks the server for a sign of life so an idle session is not closed under us', async () => {
    // Without this the operator has to generate traffic by hand — the usual
    // trick is leaving `top` running in a spare shell — or a NAT, a firewall
    // or the server itself decides the connection is idle and drops it.
    const { client, promise } = harness();
    client.becomeReady();
    await promise;

    expect(client.config.keepaliveInterval).toBe(30_000);
    // The same setting is also how a dead connection is noticed: three
    // unanswered keepalives, then ssh2 gives up rather than leaving a pane
    // that looks alive and is not.
    expect(client.config.keepaliveCountMax).toBe(3);
  });

  it('dials with the target and never logs the password back out', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    await promise;
    expect(client.config.host).toBe('10.0.0.5');
    expect(client.config.port).toBe(22);
    expect(client.config.username).toBe('root');
    // The password does appear here — this is the one place it is allowed to.
    expect(client.config.password).toBe(target.password);
    expect(client.shellOpts).toMatchObject({ cols: 80, rows: 24 });

    // The claim in this test's title: even when the underlying library's raw
    // error text happens to contain the password, the message we surface must not.
    const leak = harness();
    leak.client.fail(Object.assign(new Error(`raw ssh2 text: ${target.password}`), { code: 'ECONNREFUSED' }));
    const err = await leak.promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(target.password);
  });

  it('rejects if the server closes the connection before it becomes ready', async () => {
    const { client, promise } = harness();
    client.hangUp();
    await expect(promise).rejects.toThrow(/closed the connection/i);
  });

  it('cleans up the client when the remote shell fails to open', async () => {
    const { client, promise } = harness();
    client.shellErr = new Error('channel open failed');
    client.becomeReady();
    await expect(promise).rejects.toThrow(/could not open a shell/i);
    expect(client.ended).toBe(true);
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

    // Backpressure reaches the channel. Without it a remote build out-runs
    // xterm's parser, which throws past 50MB queued and stops rendering.
    pty.pause?.();
    expect(client.stream.paused).toBe(true);
    pty.resume?.();
    expect(client.stream.paused).toBe(false);

    pty.kill();
    expect(client.ended).toBe(true);
  });

  it('reports the real exit code sent by the remote shell', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    const pty = await promise;
    const codes: number[] = [];
    pty.onExit((e) => codes.push(e.exitCode));
    client.stream.exit(3);
    client.stream.finish();
    expect(codes).toEqual([3]);
  });

  it('falls back to exit code 0 when the remote shell reports none', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    const pty = await promise;
    const codes: number[] = [];
    pty.onExit((e) => codes.push(e.exitCode));
    client.stream.finish();
    expect(codes).toEqual([0]);
  });

  it('reports a non-zero, numeric exit code when the remote shell is killed by a signal', async () => {
    const { client, promise } = harness();
    client.becomeReady();
    const pty = await promise;
    const codes: number[] = [];
    pty.onExit((e) => codes.push(e.exitCode));
    client.stream.exitBySignal('TERM');
    client.stream.finish();
    expect(codes).toHaveLength(1);
    expect(typeof codes[0]).toBe('number');
    expect(codes[0]).not.toBe(0);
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
