import { describe, it, expect, vi } from 'vitest';
import { Launcher } from '../src/launcher.ts';
import type { ChildHandle, SpawnChildArgs } from '../src/launcher.ts';

class FakeChild implements ChildHandle {
  killed = false;
  stderr = '';
  #exit: ((code: number | null) => void)[] = [];
  constructor(readonly args: SpawnChildArgs) {}
  kill() { this.killed = true; for (const cb of this.#exit) cb(0); }
  onExit(cb: (code: number | null) => void) { this.#exit.push(cb); }
  crash(code = 1, stderr = '') { this.stderr += stderr; for (const cb of this.#exit) cb(code); }
}

function makeLauncher(opts: { readyAfter?: Record<string, number> } = {}) {
  const spawned: FakeChild[] = [];
  const probeCounts: Record<string, number> = {};
  const readyAfter = opts.readyAfter ?? {};

  const launcher = new Launcher({
    spawnChild: (args) => { const c = new FakeChild(args); spawned.push(c); return c; },
    probe: async (url) => {
      probeCounts[url] = (probeCounts[url] ?? 0) + 1;
      return probeCounts[url] > (readyAfter[url] ?? 0);
    },
    sleep: async () => {},
    attempts: 5,
  });

  return { launcher, spawned, probeCounts };
}

const config = {
  serverDir: '/app/server',
  webDir: '/app/web',
  apiPort: 9001,
  webPort: 9002,
  dbPath: '/data/rowan.db',
  nodeExec: 'node',
};

describe('Launcher.start', () => {
  it('starts the backend before the web server', async () => {
    const { launcher, spawned } = makeLauncher();
    await launcher.start(config);
    expect(spawned).toHaveLength(2);
    expect(spawned[0].args.cwd).toBe('/app/server');
    expect(spawned[1].args.cwd).toBe('/app/web');
  });

  it('passes the discovered ports and db path to the children', async () => {
    const { launcher, spawned } = makeLauncher();
    await launcher.start(config);
    expect(spawned[0].args.env.PORT).toBe('9001');
    expect(spawned[0].args.env.ROWAN_DB).toBe('/data/rowan.db');
    expect(spawned[1].args.env.PORT).toBe('9002');
    // The renderer learns the backend URL from the environment, never a constant.
    expect(spawned[1].args.env.NEXT_PUBLIC_ROWAN_API).toBe('http://localhost:9001');
  });

  it('does not spawn the web server until the backend answers', async () => {
    // Backend needs 2 failed probes before it is ready.
    const { launcher, spawned } = makeLauncher({
      readyAfter: { 'http://localhost:9001/api/agents': 2 },
    });
    const started = launcher.start(config);
    await started;
    expect(spawned).toHaveLength(2);
  });

  it('returns both urls once everything is up', async () => {
    const { launcher } = makeLauncher();
    const urls = await launcher.start(config);
    expect(urls).toEqual({
      apiUrl: 'http://localhost:9001',
      webUrl: 'http://localhost:9002',
    });
  });

  it('reports which stage failed, with that child stderr, instead of hanging', async () => {
    const { launcher, spawned } = makeLauncher({
      readyAfter: { 'http://localhost:9001/api/agents': 99 },
    });
    const started = launcher.start(config);
    await Promise.resolve();
    spawned[0].stderr = 'better-sqlite3 failed to load';
    await expect(started).rejects.toThrow(/backend.*better-sqlite3 failed to load/is);
  });

  it('kills an already-started child when a later stage fails', async () => {
    const { launcher, spawned } = makeLauncher({
      readyAfter: { 'http://localhost:9002/': 99 },
    });
    await expect(launcher.start(config)).rejects.toThrow(/web/i);
    expect(spawned[0].killed).toBe(true);
  });
});

describe('Launcher.stop', () => {
  it('kills every child', async () => {
    const { launcher, spawned } = makeLauncher();
    await launcher.start(config);
    await launcher.stop();
    expect(spawned.every((c) => c.killed)).toBe(true);
  });

  it('kills the web server before the backend', async () => {
    const { launcher, spawned } = makeLauncher();
    await launcher.start(config);
    const order: string[] = [];
    for (const c of spawned) c.onExit(() => order.push(c.args.cwd));
    await launcher.stop();
    expect(order).toEqual(['/app/web', '/app/server']);
  });

  it('is safe to call twice', async () => {
    const { launcher } = makeLauncher();
    await launcher.start(config);
    await launcher.stop();
    await expect(launcher.stop()).resolves.toBeUndefined();
  });

  it('is safe to call when nothing was started', async () => {
    const { launcher } = makeLauncher();
    await expect(launcher.stop()).resolves.toBeUndefined();
  });
});

describe('Launcher crash reporting', () => {
  it('notifies when a child dies after a successful start', async () => {
    const { launcher, spawned } = makeLauncher();
    const onCrash = vi.fn();
    launcher.onChildCrash(onCrash);
    await launcher.start(config);
    spawned[0].crash(1, 'EADDRINUSE');
    expect(onCrash).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'backend', code: 1 }),
    );
  });

  it('does not report a crash for a child killed by stop()', async () => {
    const { launcher, spawned } = makeLauncher();
    const onCrash = vi.fn();
    launcher.onChildCrash(onCrash);
    await launcher.start(config);
    await launcher.stop();
    expect(onCrash).not.toHaveBeenCalled();
    expect(spawned.every((c) => c.killed)).toBe(true);
  });
});
