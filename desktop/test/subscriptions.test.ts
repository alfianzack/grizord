import { describe, it, expect } from 'vitest';
import { SubscriptionRegistry } from '../src/subscriptions.ts';
import { PtyManager } from '../src/pty-manager.ts';
import type { PtyLike, SpawnArgs } from '../src/pty-manager.ts';

/** A fake PTY, driven by hand — the same shape pty-manager.test.ts uses. */
class FakePty implements PtyLike {
  #data: ((d: string) => void)[] = [];
  constructor(readonly args: SpawnArgs) {}
  onData(cb: (d: string) => void) { this.#data.push(cb); }
  onExit() {}
  write() {}
  resize() {}
  kill() {}
  emit(d: string) { for (const cb of this.#data) cb(d); }
}

/** A source that hands out unsubscribes, like PtyManager.onData or Bus.onSummary. */
function source() {
  const live = new Set<string>();
  let n = 0;
  return {
    live,
    subscribe: () => {
      const tag = `sub${++n}`;
      live.add(tag);
      return () => { live.delete(tag); };
    },
  };
}

describe('SubscriptionRegistry', () => {
  it('keeps exactly one subscription per owner+topic, however often it is asked', () => {
    const reg = new SubscriptionRegistry();
    const src = source();

    for (let i = 0; i < 5; i++) reg.add(1, 'pty:s1', src.subscribe);

    expect(src.live.size).toBe(1);
    expect(reg.size).toBe(1);
  });

  it('releases the previous subscription BEFORE opening the replacement', () => {
    const reg = new SubscriptionRegistry();
    const order: string[] = [];
    const sub = (tag: string) => () => {
      order.push(`open:${tag}`);
      return () => { order.push(`close:${tag}`); };
    };

    reg.add(1, 'pty:s1', sub('a'));
    reg.add(1, 'pty:s1', sub('b'));

    // A replay-on-subscribe source must not double-deliver into the gap.
    expect(order).toEqual(['open:a', 'close:a', 'open:b']);
  });

  it('keeps different topics and different owners apart', () => {
    const reg = new SubscriptionRegistry();
    const src = source();

    reg.add(1, 'pty:s1', src.subscribe);
    reg.add(1, 'pty:s2', src.subscribe);
    reg.add(2, 'pty:s1', src.subscribe);

    expect(src.live.size).toBe(3);
    expect(reg.size).toBe(3);
  });

  it('releases one topic without touching the others', () => {
    const reg = new SubscriptionRegistry();
    const src = source();

    reg.add(1, 'pty:s1', src.subscribe);
    reg.add(1, 'pty:s2', src.subscribe);
    reg.release(1, 'pty:s1');

    expect(src.live.size).toBe(1);
    expect(reg.size).toBe(1);
  });

  it('releasing an owner drops every subscription that owner holds, and only those', () => {
    const reg = new SubscriptionRegistry();
    const src = source();

    reg.add(1, 'pty:s1', src.subscribe);
    reg.add(1, 'pty:s2', src.subscribe);
    reg.add(2, 'pty:s1', src.subscribe);

    reg.releaseOwner(1);

    expect(src.live.size).toBe(1);
    expect(reg.size).toBe(1);
  });

  it('survives a source whose unsubscribe throws', () => {
    const reg = new SubscriptionRegistry();
    reg.add(1, 'pty:s1', () => () => { throw new Error('already gone'); });

    expect(() => reg.releaseOwner(1)).not.toThrow();
    expect(reg.size).toBe(0);
  });

  it('is a no-op when releasing something never subscribed', () => {
    const reg = new SubscriptionRegistry();
    expect(() => reg.release(9, 'nope')).not.toThrow();
    expect(() => reg.releaseOwner(9)).not.toThrow();
  });
});

// --------------------------------------------------------------------------
// The bug this class was written for, end to end against the real PtyManager.
// --------------------------------------------------------------------------

/**
 * Mirrors the shipped contract on both sides:
 *  - main.ts's ptySubscribe handler, now routed through the registry
 *  - preload.ts's subscribe(), whose cleanup only drops the RENDERER listener
 */
function paneHarness() {
  const spawned: FakePty[] = [];
  const manager = new PtyManager({
    spawn: (args) => { const p = new FakePty(args); spawned.push(p); return p; },
    resolveCwd: () => '/proj/a',
    shell: 'fake-shell',
  });
  const reg = new SubscriptionRegistry();

  let rendererListener: ((chunk: string) => void) | null = null;
  const xtermWrites: string[] = [];

  /** Mount a pane: renderer swaps in its listener, main (re)subscribes. */
  const mount = (id: string) => {
    const fn = (chunk: string) => { xtermWrites.push(chunk); };
    rendererListener = fn;
    reg.add(1, `pty:${id}`, () => manager.onData(id, (c) => rendererListener?.(c)));
    return () => { if (rendererListener === fn) rendererListener = null; };
  };

  return { manager, spawned, reg, mount, xtermWrites };
}

describe('pty subscriptions under repeated pane mounts', () => {
  it('writes one shell chunk into xterm exactly once, however often the pane remounted', () => {
    const h = paneHarness();
    h.manager.create('s1');

    for (let i = 0; i < 20; i++) h.mount('s1')();  // tab switches, resizes, StrictMode
    h.mount('s1');                                  // the pane now on screen
    h.xtermWrites.length = 0;

    h.spawned[0].emit('D');

    expect(h.xtermWrites.join('')).toBe('D');
    expect(h.reg.size).toBe(1);
  });

  it('replays the scrollback once per live pane, not once per mount ever made', () => {
    const h = paneHarness();
    h.manager.create('s1');
    h.spawned[0].emit('hello world');

    let replayed = 0;
    for (let i = 0; i < 3; i++) {
      const before = h.xtermWrites.join('').length;
      h.mount('s1')();
      replayed += h.xtermWrites.join('').length - before;
    }

    expect(replayed).toBe('hello world'.length * 3);   // one per mount…
    h.xtermWrites.length = 0;
    h.mount('s1');
    expect(h.xtermWrites.join('')).toBe('hello world'); // …never compounding
  });

  it('stops delivering to a shell whose tile was closed', () => {
    const h = paneHarness();
    h.manager.create('s1');
    h.mount('s1');

    h.reg.release(1, 'pty:s1');
    h.xtermWrites.length = 0;
    h.spawned[0].emit('after close');

    expect(h.xtermWrites).toEqual([]);
    expect(h.reg.size).toBe(0);
  });
});
