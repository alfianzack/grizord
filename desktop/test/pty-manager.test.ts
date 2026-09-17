import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PtyManager } from '../src/pty-manager.ts';
import type { PtyLike, SpawnArgs } from '../src/pty-manager.ts';

/** A fake PTY. No process is spawned; every test drives it by hand. */
class FakePty implements PtyLike {
  killed = false;
  written: string[] = [];
  size: { cols: number; rows: number } = { cols: 80, rows: 24 };
  #data: ((d: string) => void)[] = [];
  #exit: ((e: { exitCode: number }) => void)[] = [];

  constructor(readonly args: SpawnArgs) {}

  onData(cb: (d: string) => void) { this.#data.push(cb); }
  onExit(cb: (e: { exitCode: number }) => void) { this.#exit.push(cb); }
  write(d: string) { this.written.push(d); }
  resize(cols: number, rows: number) { this.size = { cols, rows }; }
  kill() { this.killed = true; }

  /** Simulate the shell producing output. */
  emit(d: string) { for (const cb of this.#data) cb(d); }
  /** Simulate the shell exiting on its own (the operator typed `exit`). */
  exit(code = 0) { for (const cb of this.#exit) cb({ exitCode: code }); }
}

function makeManager(opts: {
  cwds?: Record<string, string | null>;
  maxShells?: number;
  scrollbackBytes?: number;
} = {}) {
  const spawned: FakePty[] = [];
  const cwds = opts.cwds ?? { s1: '/proj/a', s2: '/proj/b', s3: '/proj/c' };
  const manager = new PtyManager({
    spawn: (args) => { const p = new FakePty(args); spawned.push(p); return p; },
    resolveCwd: (sessionId) => cwds[sessionId] ?? null,
    shell: 'fake-shell',
    maxShells: opts.maxShells,
    scrollbackBytes: opts.scrollbackBytes,
  });
  return { manager, spawned };
}

describe('PtyManager.create', () => {
  it('spawns a shell in the directory resolved from the session, not from the caller', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args.cwd).toBe('/proj/a');
    expect(spawned[0].args.shell).toBe('fake-shell');
  });

  it('refuses a session it cannot resolve a directory for', () => {
    const { manager, spawned } = makeManager();
    expect(() => manager.create('nope')).toThrow(/unknown session|no working directory/i);
    expect(spawned).toHaveLength(0);
  });

  it('is idempotent — a second create for the same session reuses the shell', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    manager.create('s1');
    expect(spawned).toHaveLength(1);
  });
});

describe('PtyManager scrollback', () => {
  it('replays prior output to a late subscriber, so a remounted tile is not blank', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    spawned[0].emit('line one\r\n');
    spawned[0].emit('line two\r\n');

    const seen: string[] = [];
    manager.onData('s1', (d) => seen.push(d));
    expect(seen.join('')).toBe('line one\r\nline two\r\n');
  });

  it('keeps streaming to a subscriber after the replay', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    spawned[0].emit('before\r\n');
    const seen: string[] = [];
    manager.onData('s1', (d) => seen.push(d));
    spawned[0].emit('after\r\n');
    expect(seen.join('')).toBe('before\r\nafter\r\n');
  });

  it('bounds the scrollback rather than growing without limit', () => {
    const { manager, spawned } = makeManager({ scrollbackBytes: 16 });
    manager.create('s1');
    spawned[0].emit('aaaaaaaaaa');
    spawned[0].emit('bbbbbbbbbb');
    const seen: string[] = [];
    manager.onData('s1', (d) => seen.push(d));
    const replayed = seen.join('');
    expect(replayed.length).toBeLessThanOrEqual(16);
    expect(replayed.endsWith('bbbbbbbbbb')).toBe(true);
  });

  it('stops delivering to an unsubscribed listener', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    const seen: string[] = [];
    const off = manager.onData('s1', (d) => seen.push(d));
    off();
    spawned[0].emit('ignored');
    expect(seen.join('')).toBe('');
  });
});

describe('PtyManager lifetime', () => {
  it('keeps the shell alive when its session ends, so the work can be inspected', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    manager.markSessionEnded('s1');
    expect(spawned[0].killed).toBe(false);
    expect(manager.list()).toEqual([
      { sessionId: 's1', state: 'live', sessionEnded: true, cwd: '/proj/a' },
    ]);
  });

  it('marks a shell exited when the operator types exit, without removing the tile', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    spawned[0].exit(0);
    expect(manager.list()[0].state).toBe('exited');
  });

  it('notifies exit subscribers with the code', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    const codes: number[] = [];
    manager.onExit('s1', (c) => codes.push(c));
    spawned[0].exit(3);
    expect(codes).toEqual([3]);
  });

  it('kills and forgets a shell only when the tile is closed', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    manager.kill('s1');
    expect(spawned[0].killed).toBe(true);
    expect(manager.list()).toEqual([]);
  });

  it('can restart a shell that exited', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    spawned[0].exit(0);
    manager.restart('s1');
    expect(spawned).toHaveLength(2);
    expect(manager.list()[0].state).toBe('live');
  });
});

describe('PtyManager cap', () => {
  it('reaps ended-session shells oldest-first when the cap is reached', () => {
    const { manager, spawned } = makeManager({
      cwds: { a: '/a', b: '/b', c: '/c' },
      maxShells: 2,
    });
    manager.create('a');
    manager.create('b');
    manager.markSessionEnded('a');   // 'a' is reapable, 'b' is not

    manager.create('c');

    expect(spawned[0].killed).toBe(true);
    expect(manager.list().map((s) => s.sessionId).sort()).toEqual(['b', 'c']);
  });

  it('refuses a new shell rather than killing a live session when nothing is reapable', () => {
    const { manager } = makeManager({ cwds: { a: '/a', b: '/b', c: '/c' }, maxShells: 2 });
    manager.create('a');
    manager.create('b');
    expect(() => manager.create('c')).toThrow(/too many shells/i);
    expect(manager.list()).toHaveLength(2);
  });
});

describe('PtyManager write and resize', () => {
  it('forwards keystrokes to the shell', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    manager.write('s1', 'git status\r');
    expect(spawned[0].written).toEqual(['git status\r']);
  });

  it('forwards a resize', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    manager.resize('s1', 120, 40);
    expect(spawned[0].size).toEqual({ cols: 120, rows: 40 });
  });

  it('ignores writes to an unknown session rather than throwing into the IPC layer', () => {
    const { manager } = makeManager();
    expect(() => manager.write('ghost', 'x')).not.toThrow();
  });

  it('kills every shell on disposeAll', () => {
    const { manager, spawned } = makeManager();
    manager.create('s1');
    manager.create('s2');
    manager.disposeAll();
    expect(spawned.every((p) => p.killed)).toBe(true);
    expect(manager.list()).toEqual([]);
  });
});
