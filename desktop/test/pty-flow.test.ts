import { describe, it, expect } from 'vitest';
import { PtyManager } from '../src/pty-manager.ts';
import type { PtyLike, SpawnArgs } from '../src/pty-manager.ts';

/**
 * Backpressure.
 *
 * xterm queues everything written to it and parses asynchronously. Past 50MB
 * unparsed it throws `write data discarded, use flow control to avoid losing
 * data` — and once it throws, every later write throws too, so the tile stops
 * rendering and sits black while the shell carries on. A build on a remote
 * server outruns the parser easily.
 *
 * So the shell has to be paused while the renderer is behind, and resumed once
 * it catches up. That is what these cover.
 */

class FakePty implements PtyLike {
  paused = false;
  #data: ((d: string) => void)[] = [];
  constructor(readonly args: SpawnArgs) {}
  onData(cb: (d: string) => void) { this.#data.push(cb); }
  onExit() {}
  write() {}
  resize() {}
  kill() {}
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  emit(d: string) { for (const cb of this.#data) cb(d); }
}

/** A shell with no pause/resume at all — the contract must tolerate it. */
class BarePty implements PtyLike {
  #data: ((d: string) => void)[] = [];
  constructor(readonly args: SpawnArgs) {}
  onData(cb: (d: string) => void) { this.#data.push(cb); }
  onExit() {}
  write() {}
  resize() {}
  kill() {}
  emit(d: string) { for (const cb of this.#data) cb(d); }
}

function setup(opts: { bare?: boolean; highWater?: number; lowWater?: number } = {}) {
  const spawned: (FakePty | BarePty)[] = [];
  const manager = new PtyManager({
    spawn: (args) => {
      const p = opts.bare ? new BarePty(args) : new FakePty(args);
      spawned.push(p);
      return p;
    },
    resolveCwd: () => '/proj/a',
    shell: 'fake-shell',
    highWaterBytes: opts.highWater,
    lowWaterBytes: opts.lowWater,
  });
  manager.create('s1');
  return { manager, pty: spawned[0] as FakePty };
}

describe('PtyManager flow control', () => {
  it('pauses the shell once the renderer is too far behind', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    manager.onData('s1', () => {});

    pty.emit('x'.repeat(60));
    expect(pty.paused).toBe(false);

    pty.emit('x'.repeat(60));   // 120 unacked, over the mark
    expect(pty.paused).toBe(true);
  });

  it('resumes once the renderer has acknowledged enough of it', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    manager.onData('s1', () => {});
    pty.emit('x'.repeat(120));
    expect(pty.paused).toBe(true);

    manager.ack('s1', 50);     // 70 outstanding, still above the low mark
    expect(pty.paused).toBe(true);

    manager.ack('s1', 50);     // 20 outstanding
    expect(pty.paused).toBe(false);
  });

  it('does not resume early on a partial acknowledgement', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    manager.onData('s1', () => {});
    pty.emit('x'.repeat(200));
    manager.ack('s1', 10);
    expect(pty.paused).toBe(true);
  });

  it('never lets an over-acknowledgement drive the count negative', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    manager.onData('s1', () => {});
    pty.emit('x'.repeat(50));
    manager.ack('s1', 99999);

    // A later burst must still be able to trigger a pause.
    pty.emit('x'.repeat(120));
    expect(pty.paused).toBe(true);
  });

  /**
   * Nothing is in flight when no tile is showing the shell, so counting bytes
   * against a renderer that is not there would pause a shell forever.
   */
  it('does not pause a shell nothing is subscribed to', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    pty.emit('x'.repeat(500));
    expect(pty.paused).toBe(false);
  });

  it('releases a paused shell when its last subscriber goes away', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    const off = manager.onData('s1', () => {});
    pty.emit('x'.repeat(200));
    expect(pty.paused).toBe(true);

    off();
    expect(pty.paused).toBe(false);
  });

  it('starts a fresh subscriber from a clean slate, not a stale debt', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    const off = manager.onData('s1', () => {});
    pty.emit('x'.repeat(200));
    off();

    manager.onData('s1', () => {});
    pty.emit('x'.repeat(60));    // well under the mark on its own
    expect(pty.paused).toBe(false);
  });

  it('tolerates a shell that cannot be paused at all', () => {
    const { manager, pty } = setup({ bare: true, highWater: 100, lowWater: 40 });
    manager.onData('s1', () => {});
    expect(() => (pty as unknown as { emit(d: string): void }).emit('x'.repeat(500))).not.toThrow();
  });

  /**
   * The hole flow control opened. A tile going away only removed the renderer's
   * own listener; main kept its subscription and kept counting bytes as in
   * flight, with nothing left to acknowledge them. The shell paused at the high
   * mark and stayed there — a terminal that takes keystrokes and never draws
   * again, which looks exactly like a program that will not exit.
   */
  it('never strands a shell paused once the tile that fell behind is gone', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    const off = manager.onData('s1', () => {});

    pty.emit('x'.repeat(500));          // renderer falls behind, shell pauses
    expect(pty.paused).toBe(true);

    off();                               // the tile closes without ever acking

    expect(pty.paused).toBe(false);
    // And it stays usable: more output must not re-pause against a dead debt.
    pty.emit('x'.repeat(90));
    expect(pty.paused).toBe(false);
  });

  it('ignores an acknowledgement for a shell that is gone', () => {
    const { manager } = setup();
    expect(() => manager.ack('nope', 10)).not.toThrow();
  });

  it('still delivers every byte while throttling — pausing must not drop data', () => {
    const { manager, pty } = setup({ highWater: 100, lowWater: 40 });
    const seen: string[] = [];
    manager.onData('s1', (d) => seen.push(d));

    pty.emit('aaa');
    pty.emit('b'.repeat(200));
    manager.ack('s1', 203);
    pty.emit('ccc');

    expect(seen.join('')).toBe(`aaa${'b'.repeat(200)}ccc`);
  });
});
