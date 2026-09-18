import { describe, it, expect, vi } from 'vitest';
import { createFitter, type FitTarget } from '@/lib/terminal-fit';

function fake(over: {
  width?: number; height?: number;
  viewportY?: number; baseY?: number;
  cols?: number; rows?: number;
} = {}) {
  const calls: string[] = [];
  const host = { clientWidth: over.width ?? 800, clientHeight: over.height ?? 400 };
  const term: FitTarget = {
    cols: over.cols ?? 120,
    rows: over.rows ?? 30,
    buffer: { active: { viewportY: over.viewportY ?? 0, baseY: over.baseY ?? 0 } },
    scrollToBottom: () => { calls.push('scrollToBottom'); },
    refresh: () => { calls.push('refresh'); },
  };
  const fit = { fit: () => { calls.push('fit'); } };
  const onResize = vi.fn();
  return { host, term, fit, onResize, calls };
}

describe('createFitter', () => {
  /**
   * The one that must never regress. FitAddon does not decline to measure a
   * host with no layout, it clamps — Math.max(2, …) by Math.max(1, …) — so a
   * hidden tile proposes a 2x1 terminal. Handing that to the PTY tells a
   * full-screen TUI to redraw itself into two columns, which it does not
   * recover from.
   */
  it('does nothing at all for a host with no box', () => {
    const f = fake({ width: 0, height: 0 });
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.calls).toEqual([]);
    expect(f.onResize).not.toHaveBeenCalled();
  });

  it('does nothing for a host with width but no height', () => {
    const f = fake({ width: 800, height: 0 });
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.onResize).not.toHaveBeenCalled();
  });

  it('fits, then reports the size the terminal settled on', () => {
    const f = fake({ cols: 96, rows: 24 });
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.onResize).toHaveBeenCalledWith(96, 24);
    expect(f.calls[0]).toBe('fit');
  });

  /**
   * Shrinking a tile from big mode to small reflows the buffer, and the viewport
   * was being left where it was — at the top of the scrollback, with the prompt
   * somewhere below the fold. A terminal you cannot see the prompt of is a
   * terminal you cannot type into.
   */
  it('keeps the prompt in view when the terminal was already at the bottom', () => {
    const f = fake({ viewportY: 500, baseY: 500 });
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.calls).toContain('scrollToBottom');
  });

  it('leaves a view the operator scrolled back alone', () => {
    // Reading history 200 rows up: a resize must not yank them to the bottom.
    const f = fake({ viewportY: 300, baseY: 500 });
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.calls).not.toContain('scrollToBottom');
  });

  it('treats a buffer with no scrollback as being at the bottom', () => {
    const f = fake({ viewportY: 0, baseY: 0 });
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.calls).toContain('scrollToBottom');
  });

  it('decides where the view was BEFORE fitting, not after', () => {
    const f = fake({ viewportY: 500, baseY: 500 });
    // fit() moving the buffer must not change the answer.
    const movingFit = {
      fit: () => {
        f.calls.push('fit');
        f.term.buffer.active.baseY = 900;
      },
    };
    createFitter(f.host, f.term, movingFit, f.onResize)();
    expect(f.calls).toEqual(['fit', 'scrollToBottom', 'refresh']);
  });

  it('repaints last, so a tile revealed from display:none draws its buffer', () => {
    const f = fake();
    createFitter(f.host, f.term, f.fit, f.onResize)();
    expect(f.calls[f.calls.length - 1]).toBe('refresh');
  });

  /**
   * ResizeObserver fires on every layout tick, and mounting fires it again on
   * top of the explicit first call. Every notify is a SIGWINCH, and a shell at a
   * readline prompt reprints that prompt each time it gets one — which is how
   * repeated big/small switches walked the content further down the tile each
   * cycle.
   */
  it('tells the shell about a size change once, however often it is asked', () => {
    const f = fake({ cols: 96, rows: 24 });
    const apply = createFitter(f.host, f.term, f.fit, f.onResize);

    apply();
    apply();
    apply();

    expect(f.onResize).toHaveBeenCalledTimes(1);
    expect(f.onResize).toHaveBeenCalledWith(96, 24);
  });

  it('notifies again when the size genuinely changes, and not before', () => {
    const f = fake({ cols: 120, rows: 40 });
    const apply = createFitter(f.host, f.term, f.fit, f.onResize);

    apply();                                   // big mode
    apply();                                   // a second layout tick, same size
    f.term.cols = 60; f.term.rows = 18;        // switched to small mode
    apply();
    apply();                                   // settling tick, same size again
    f.term.cols = 120; f.term.rows = 40;       // back to big
    apply();

    expect(f.onResize.mock.calls).toEqual([[120, 40], [60, 18], [120, 40]]);
  });

  it('still fits and repaints on a tick that changed nothing', () => {
    const f = fake();
    const apply = createFitter(f.host, f.term, f.fit, f.onResize);
    apply();
    f.calls.length = 0;
    apply();
    // The shell hears nothing, but the tile is still measured and drawn.
    expect(f.calls).toEqual(['fit', 'scrollToBottom', 'refresh']);
    expect(f.onResize).toHaveBeenCalledTimes(1);
  });

  it('survives a terminal torn down mid-fit', () => {
    const f = fake();
    const throwing = { fit: () => { throw new Error('disposed'); } };
    expect(() => createFitter(f.host, f.term, throwing, f.onResize)()).not.toThrow();
    expect(f.onResize).not.toHaveBeenCalled();
  });
});
