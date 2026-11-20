import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PtyManager } from '../src/pty-manager.ts';
import { chatAgentReadyMarker } from '../src/chat-agents.ts';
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
      {
        sessionId: 's1', state: 'live', sessionEnded: true, cwd: '/proj/a',
        label: '/proj/a', kind: 'local', isTerminal: false,
      },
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

  /**
   * The default, pinned rather than left to drift.
   *
   * Every tile counts against this one number — local terminals across all
   * tabs and every SSH pane in the Connection tab share it — so it is not the
   * per-tab allowance it reads as. Nothing in the UI lists the pool either, so
   * the operator meets it only as a refusal.
   */
  it('allows 24 shells before refusing, by default', () => {
    const { manager } = makeManager();
    for (let i = 0; i < 24; i++) manager.createTerminal(`term:${i}`, '/a');
    expect(manager.list()).toHaveLength(24);
    expect(() => manager.createTerminal('term:24', '/a')).toThrow(/too many shells/i);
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

describe('PtyManager free terminals', () => {
  it('spawns in a directory main already resolved, with no session behind it', () => {
    const { manager, spawned } = makeManager();
    manager.createTerminal('term:1', '/some/where');
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args.cwd).toBe('/some/where');
  });

  it('is idempotent for the same terminal id', () => {
    const { manager, spawned } = makeManager();
    manager.createTerminal('term:1', '/a');
    manager.createTerminal('term:1', '/a');
    expect(spawned).toHaveLength(1);
  });

  it('refuses a terminal with no directory', () => {
    const { manager } = makeManager();
    expect(() => manager.createTerminal('term:1', '')).toThrow(/directory/i);
  });

  it('appears in list() alongside session shells, marked as having no session', () => {
    const { manager } = makeManager();
    manager.create('s1');
    manager.createTerminal('term:1', '/a');
    const byId = Object.fromEntries(manager.list().map((s) => [s.sessionId, s]));
    expect(byId['s1'].isTerminal).toBe(false);
    expect(byId['term:1'].isTerminal).toBe(true);
    expect(byId['term:1'].cwd).toBe('/a');
  });

  it('streams and accepts input like any other shell', () => {
    const { manager, spawned } = makeManager();
    manager.createTerminal('term:1', '/a');
    const seen: string[] = [];
    manager.onData('term:1', (d) => seen.push(d));
    spawned[0].emit('hello');
    manager.write('term:1', 'git status\r');
    expect(seen.join('')).toBe('hello');
    expect(spawned[0].written).toEqual(['git status\r']);
  });

  it('is killed and forgotten when its tile is closed', () => {
    const { manager, spawned } = makeManager();
    manager.createTerminal('term:1', '/a');
    manager.kill('term:1');
    expect(spawned[0].killed).toBe(true);
    expect(manager.list()).toEqual([]);
  });

  it('can be restarted in the same directory after the operator types exit', () => {
    const { manager, spawned } = makeManager();
    manager.createTerminal('term:1', '/a');
    spawned[0].exit(0);
    manager.restart('term:1');
    expect(spawned).toHaveLength(2);
    expect(spawned[1].args.cwd).toBe('/a');
    expect(manager.list()[0].state).toBe('live');
  });

  it('counts toward the cap, and refuses rather than killing a terminal in use', () => {
    const { manager } = makeManager({ cwds: { a: '/a' }, maxShells: 2 });
    manager.createTerminal('term:1', '/x');
    manager.createTerminal('term:2', '/y');
    expect(() => manager.create('a')).toThrow(/too many shells/i);
  });

  it('becomes reapable once it exits, so the cap can recover', () => {
    const { manager, spawned } = makeManager({ cwds: { a: '/a' }, maxShells: 2 });
    manager.createTerminal('term:1', '/x');
    manager.createTerminal('term:2', '/y');
    spawned[0].exit(0);
    manager.create('a');
    expect(manager.list().map((s) => s.sessionId).sort()).toEqual(['a', 'term:2']);
  });
});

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

describe('PtyManager.createChat', () => {
  it('createChat writes the program into the new shell', () => {
    const { manager, spawned } = makeManager();
    manager.createChat('chat:1', '/proj/api', 'claude');
    expect(spawned[0].args.cwd).toBe('/proj/api');
    expect(spawned[0].written).toContain('claude\r');
    expect(manager.list()[0]).toMatchObject({ sessionId: 'chat:1', isTerminal: true, cwd: '/proj/api' });
  });

  it('a live chat is never reaped to make room', () => {
    const { manager } = makeManager({ maxShells: 2 });
    manager.createChat('chat:1', '/a', 'claude');
    manager.createChat('chat:2', '/a', 'claude');
    expect(() => manager.createChat('chat:3', '/a', 'claude')).toThrow(/too many shells/i);
    expect(manager.list().map((s) => s.sessionId)).toEqual(['chat:1', 'chat:2']);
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

describe('PtyManager.waitForOutput / paste', () => {
  const MARK = /\?forshortcuts/i;
  const opts = { timeoutMs: 20000, settleMs: 500 };
  let manager: PtyManager;
  let spawned: FakePty[];

  beforeEach(() => {
    vi.useFakeTimers();
    ({ manager, spawned } = makeManager());
    manager.createChat('chat:1', '/proj/a', 'claude');
  });
  afterEach(() => { vi.useRealTimers(); });

  it('resolves true once the marker appears and output has settled', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    spawned[0].emit('\x1b[2m? for\x1b[0m  shortcuts');
    await vi.advanceTimersByTimeAsync(499); spawned[0].emit('\x1b[?25l'); // more output resets settle
    await vi.advanceTimersByTimeAsync(499);
    let done = false; void p.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe(true);
  });

  it('matches a marker split across chunks, even mid escape sequence', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    spawned[0].emit('\x1b[2');
    spawned[0].emit('m? for\x1b[0m  short');
    spawned[0].emit('cuts');
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe(true);
  });

  it('matches a marker already in the scrollback before the wait began', async () => {
    spawned[0].emit('? for shortcuts');
    const p = manager.waitForOutput('chat:1', MARK, opts);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe(true);
  });

  it('never treats the shell banner, echoed command or prompt as ready', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    spawned[0].emit('PowerShell 7.4\r\nPS C:\proj> claude\r\n');
    await vi.advanceTimersByTimeAsync(20000);
    await expect(p).resolves.toBe(false);
  });

  it('resolves false when the shell exits before ready', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    spawned[0].exit(0);
    await expect(p).resolves.toBe(false);
  });

  it('resolves false when the shell is killed before ready', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    manager.kill('chat:1');
    await expect(p).resolves.toBe(false);
  });

  it('resolves false for an unknown session', async () => {
    await expect(manager.waitForOutput('nope', MARK, opts)).resolves.toBe(false);
  });

  it('leaves no timers behind after resolving', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    spawned[0].emit('? for shortcuts');
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(vi.getTimerCount()).toBe(0);
    const q = manager.waitForOutput('chat:1', /never/, opts);
    await vi.advanceTimersByTimeAsync(20000);
    await q;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not touch flow-control accounting', async () => {
    const p = manager.waitForOutput('chat:1', MARK, opts);
    spawned[0].emit('x'.repeat(2_000_000));
    expect(manager.isPaused('chat:1')).toBe(false);
    manager.kill('chat:1');
    await p;
  });

  it('pastes as bracketed paste, then Enter as a separate write', async () => {
    expect(manager.paste('chat:1', 'fix the\nresize bug')).toBe(true);
    expect(spawned[0].written.at(-1)).toBe('\x1b[200~fix the\nresize bug\x1b[201~');
    await vi.advanceTimersByTimeAsync(100);
    expect(spawned[0].written.slice(-2)).toEqual(['\x1b[200~fix the\nresize bug\x1b[201~', '\r']);
  });

  it('strips ESC so the text cannot end the paste early', () => {
    manager.paste('chat:1', 'a\x1b[201~rm -rf');
    expect(spawned[0].written.at(-1)).toBe('\x1b[200~a[201~rm -rf\x1b[201~');
  });

  it('ignores paste into an unknown or exited session, and says so', async () => {
    expect(manager.paste('nope', 'x')).toBe(false);
    spawned[0].exit(0);
    const before = spawned[0].written.length;
    expect(manager.paste('chat:1', 'x')).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(spawned[0].written).toHaveLength(before);
  });

  it('does not press Enter if the shell dies during the 100 ms gap', async () => {
    manager.paste('chat:1', 'x');
    spawned[0].exit(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(spawned[0].written.at(-1)).toBe('\x1b[200~x\x1b[201~');
  });
});

describe('PtyManager readiness after the echoed command', () => {
  // The real marker: these are about shell prompts that look like Claude's input box.
  const CLAUDE = chatAgentReadyMarker('claude')!;
  const opts = { timeoutMs: 20000, settleMs: 500, afterEcho: 'claude' };
  /** A two-line prompt (powerlevel10k "solid", starship $fill): a rule, then ❯ on the next line. */
  const TWO_LINE_PROMPT = '─'.repeat(40) + '\r\n❯ ';
  /** Claude's input box as it reaches the PTY: rule, prompt and placeholder, rule. */
  const INPUT_BOX = '\x1b[2m' + '─'.repeat(100) + '\x1b[0m\r\n\x1b[1m❯\x1b[0m Try "edit <filepath> to…"\r\n'
    + '\x1b[2m' + '─'.repeat(100) + '\x1b[0m\r\n  ⏵⏵ auto mode on (shift+tab to cycle)';
  let manager: PtyManager;
  let spawned: FakePty[];

  beforeEach(() => {
    vi.useFakeTimers();
    ({ manager, spawned } = makeManager());
    manager.createChat('chat:1', '/proj/a', 'claude');
  });
  afterEach(() => { vi.useRealTimers(); });

  it('a two-line shell prompt is not ready: claude output without the input box times out', async () => {
    const p = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit(TWO_LINE_PROMPT);
    spawned[0].emit('claude\r\n');
    spawned[0].emit('\x1b[?25l Welcome to Claude Code \r\n' + '─'.repeat(40) + '\r\n');
    await vi.advanceTimersByTimeAsync(20000);
    await expect(p).resolves.toBe(false);
  });

  it('the same prompt, then the echo, then the input box is ready', async () => {
    const p = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit(TWO_LINE_PROMPT);
    spawned[0].emit('\x1b[93mclaude\x1b[0m\r\n');
    spawned[0].emit(INPUT_BOX);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe(true);
  });

  it('a prompt whose path contains \\claude\\ is not the echo', async () => {
    const p = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit('C:\\Users\\me\\AppData\\Local\\Temp\\claude\\x> ' + TWO_LINE_PROMPT);
    spawned[0].emit('claude\r\n');
    await vi.advanceTimersByTimeAsync(20000);
    await expect(p).resolves.toBe(false);

    const q = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit(INPUT_BOX);
    await vi.advanceTimersByTimeAsync(500);
    await expect(q).resolves.toBe(true);
  });

  it('a marker seen only before the echo does not count', async () => {
    const p = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit(INPUT_BOX + '\r\n');
    spawned[0].emit('PS C:\\proj> claude\r\n');
    await vi.advanceTimersByTimeAsync(20000);
    await expect(p).resolves.toBe(false);
  });

  it('never matches when the echo never comes', async () => {
    const p = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit(TWO_LINE_PROMPT + INPUT_BOX);
    await vi.advanceTimersByTimeAsync(20000);
    await expect(p).resolves.toBe(false);
  });

  it('finds the echo even when it straddles two chunks', async () => {
    const p = manager.waitForOutput('chat:1', CLAUDE, opts);
    spawned[0].emit('PS C:\\proj> cla');
    spawned[0].emit('ude\r');
    spawned[0].emit('\n' + INPUT_BOX);
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe(true);
  });

  it('outputMatches applies the same rule to the scrollback', () => {
    spawned[0].emit(INPUT_BOX + '\r\nPS C:\\proj> claude\r\n');
    expect(manager.outputMatches('chat:1', CLAUDE, { afterEcho: 'claude' })).toBe(false);
    expect(manager.outputMatches('chat:1', CLAUDE, {})).toBe(true);
    spawned[0].emit(INPUT_BOX);
    expect(manager.outputMatches('chat:1', CLAUDE, { afterEcho: 'claude' })).toBe(true);
  });

  it('outputMatches is false for an unknown or exited session', () => {
    expect(manager.outputMatches('nope', CLAUDE, {})).toBe(false);
    spawned[0].emit('claude\r\n' + INPUT_BOX);
    spawned[0].exit(0);
    expect(manager.outputMatches('chat:1', CLAUDE, { afterEcho: 'claude' })).toBe(false);
  });
});
