import { describe, it, expect, vi } from 'vitest';
import { UnsavedGuard } from '../src/unsaved-guard.ts';

describe('UnsavedGuard', () => {
  it('lets the window close when nothing is unsaved', () => {
    const g = new UnsavedGuard();
    expect(g.shouldBlockClose()).toBe(false);
  });

  it('blocks a close while the renderer reports unsaved files', () => {
    const g = new UnsavedGuard();
    g.report(2);
    expect(g.shouldBlockClose()).toBe(true);
    g.report(0);
    expect(g.shouldBlockClose()).toBe(false);
  });

  it('asks once, and lets the close through after the operator confirms', async () => {
    const g = new UnsavedGuard();
    g.report(3);
    const ask = vi.fn(async () => true);
    const close = vi.fn();

    await g.confirm(ask, close);
    expect(ask).toHaveBeenCalledWith(3);
    expect(close).toHaveBeenCalled();
    expect(g.shouldBlockClose()).toBe(false);
  });

  it('keeps the window open when the operator cancels', async () => {
    const g = new UnsavedGuard();
    g.report(1);
    const close = vi.fn();
    await g.confirm(async () => false, close);
    expect(close).not.toHaveBeenCalled();
    expect(g.shouldBlockClose()).toBe(true);
  });

  it('ignores a second close while the question is still open', async () => {
    const g = new UnsavedGuard();
    g.report(1);
    let answer!: (v: boolean) => void;
    const ask = vi.fn(() => new Promise<boolean>((r) => { answer = r; }));
    const first = g.confirm(ask, vi.fn());
    await g.confirm(ask, vi.fn());
    expect(ask).toHaveBeenCalledTimes(1);
    answer(false);
    await first;
  });

  it('treats a nonsense report as nothing unsaved', () => {
    const g = new UnsavedGuard();
    g.report(-1);
    expect(g.shouldBlockClose()).toBe(false);
    g.report(Number.NaN);
    expect(g.shouldBlockClose()).toBe(false);
  });
});
