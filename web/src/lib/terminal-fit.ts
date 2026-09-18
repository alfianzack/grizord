/**
 * Sizes one terminal to its tile and tells the shell about it.
 *
 * Pulled out of the pane so the rules are testable without a real xterm: the
 * pane only supplies the terminal, the addon and a way to reach the PTY.
 */

/** The part of the host element this needs. */
export interface FitHost {
  clientWidth: number;
  clientHeight: number;
}

/** The part of an xterm Terminal this needs. */
export interface FitTarget {
  cols: number;
  rows: number;
  buffer: { active: { viewportY: number; baseY: number } };
  scrollToBottom(): void;
  refresh(start: number, end: number): void;
}

export interface FitAddonLike {
  fit(): void;
}

/**
 * Builds the pane's fit callback.
 *
 * It is a factory rather than a plain function because it has to remember the
 * size it last told the shell about — see the dedupe below, which is the whole
 * reason this holds state.
 */
export function createFitter(
  host: FitHost,
  term: FitTarget,
  fit: FitAddonLike,
  onResize: (cols: number, rows: number) => void,
): () => void {
  let lastCols = 0;
  let lastRows = 0;

  return () => {
    // FitAddon does not decline to measure a host that has no layout — it
    // clamps, `Math.max(2, …)` by `Math.max(1, …)` — so a hidden or
    // not-yet-laid-out tile proposes a 2x1 terminal. A full-screen TUI asked to
    // redraw itself into two columns does not come back from it, so the
    // measurement never happens at all.
    if (!host.clientWidth || !host.clientHeight) return;

    // Read the scroll position first: fitting reflows the buffer and moves
    // baseY, so afterwards there is no telling where the operator had been.
    const view = term.buffer.active;
    const wasAtBottom = view.viewportY >= view.baseY;

    try {
      fit.fit();
    } catch {
      return; // mid-teardown
    }

    // Only when it actually changed.
    //
    // ResizeObserver fires on every layout tick, and mounting fires it once
    // more on top of the explicit first call — so an unconditional notify sent
    // the shell a stream of "your window is now exactly the size it already
    // was" messages. Each one is a SIGWINCH, and a shell sitting at a readline
    // prompt reprints that prompt every time it gets one.
    if (term.cols !== lastCols || term.rows !== lastRows) {
      lastCols = term.cols;
      lastRows = term.rows;
      onResize(term.cols, term.rows);
    }

    // Shrinking a tile reflows the buffer and leaves the viewport where it was,
    // which after a big-to-small switch is the top of the scrollback — prompt
    // somewhere below the fold. Only for someone who was already at the bottom:
    // yanking a reader back from the history they scrolled up to is worse.
    if (wasAtBottom) term.scrollToBottom();

    // A tile that was hidden kept its buffer but was never painted while it had
    // no box. This runs on the layout change that reveals it.
    term.refresh(0, term.rows - 1);
  };
}
