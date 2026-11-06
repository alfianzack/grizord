'use client';

import { useEffect, useRef, useState } from 'react';
import { getBridge } from '@/lib/bridge';
import { loadSchemeId, schemeById, subscribeScheme, xtermTheme } from '@/lib/schemes';
import { terminalKeyAction } from '@/lib/terminal-keys';
import { createFitter } from '@/lib/terminal-fit';

/**
 * xterm's own stylesheet. Not optional, and its absence throws no error.
 *
 * Without it the widget still runs, so this went unnoticed — but every layer
 * xterm expects to overlap absolutely instead stacks in normal flow. The
 * viewport takes up real height (a growing blank gap above the output), the
 * screen loses `position: relative` so mouse coordinates map to rows further
 * down than the one clicked (selections landing near the bottom), the
 * accessibility tree renders a second visible copy of every row, and the four
 * `.xterm-char-measure-element` spans become visible — each of which holds a
 * character repeated 32 times, because that is how xterm measures glyph width.
 * Those spans are the runs of `^^^^^^`, `>>>>>>`, `222222` and `ééééé` that
 * appeared at the top of every tile.
 */
import '@xterm/xterm/css/xterm.css';

/**
 * One xterm.js terminal bound to one session's shell.
 *
 * xterm is imported dynamically: it touches `document` at module scope, so a
 * static import breaks the Next production build during prerender.
 */
export function TerminalPane({
  sessionId, onRestart,
}: {
  sessionId: string;
  /**
   * Overrides the default "restart in place" on exit. Omitted: falls back to
   * `bridge.pty.restart`, which respawns a local shell. A function: called
   * instead, labeled "reconnect" — used for a remote shell, which
   * `PtyManager.restart` cannot respawn. `null`: no control is shown at all —
   * a dead control is worse than none.
   */
  onRestart?: (() => void) | null;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exited, setExited] = useState<number | null>(null);

  useEffect(() => {
    const bridge = getBridge();
    const host = hostRef.current;
    if (!bridge || !host) return;

    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let cleanupTerm: (() => void) | null = null;

    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
      ]);
      if (disposed) return;

      const term = new Terminal({
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: 12,
        cursorBlink: true,
        scrollback: 5000,
        // Independent of the Grid Agent theme: terminal colour is its own setting.
        theme: xtermTheme(schemeById(loadSchemeId())),
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host);

      /**
       * Clipboard keys, handled before xterm sees them.
       *
       * xterm maps every Ctrl+A–Z to a C0 control byte and cancels the keydown,
       * so Ctrl+V reached the shell as 0x16 (`^V`) and the browser's own paste
       * never fired. Returning false stops xterm handling the key at all;
       * preventDefault stops Chromium pasting into the hidden textarea as well,
       * which would otherwise paste twice.
       */
      term.attachCustomKeyEventHandler((e) => {
        const action = terminalKeyAction(e, term.hasSelection());
        if (!action) return true;   // everything else, Ctrl+C included, goes to the shell
        e.preventDefault();

        if (action === 'paste') {
          // term.paste, not pty.write: it wraps the text for bracketed-paste
          // mode when the program asked for it, which is how Claude Code tells a
          // pasted block from something typed a character at a time.
          void bridge.app.readClipboard().then((text) => { if (text) term.paste(text); });
        } else {
          void bridge.app.writeClipboard(term.getSelection());
          // Dropping the selection keeps the NEXT Ctrl+C a SIGINT. Leaving it up
          // would quietly cost you the only way to stop a runaway command.
          term.clearSelection();
        }
        return false;
      });

      // Holds the last size it reported, so a layout tick that changed nothing
      // does not send the shell a redundant SIGWINCH.
      const applyFit = createFitter(
        host, term, fit,
        (cols, rows) => bridge.pty.resize(sessionId, cols, rows),
      );

      try {
        await bridge.pty.create(sessionId);
      } catch (e) {
        if (!disposed) setError(e instanceof Error ? e.message : String(e));
        term.dispose();
        return;
      }
      if (disposed) { term.dispose(); return; }

      // Size FIRST, subscribe second, and never the other way round.
      //
      // subscribe() replays the scrollback synchronously so a remount is not
      // blank — but that replay is raw TUI output: absolute cursor moves, scroll
      // regions, erases, all written for the width the shell actually has. Into
      // a terminal still at its 80x24 default it lands in the wrong places, and
      // resizing afterwards only reflows the wreckage. That is what left a tile
      // black, or with its prompt nowhere to be found, after a tab switch.
      applyFit();
      const ro = new ResizeObserver(applyFit);
      ro.observe(host);

      // The ack is the load-bearing part, not a nicety.
      //
      // xterm queues writes and parses them asynchronously. A shell that
      // out-runs the parser — a build on a remote server will — grows that queue
      // until it passes 50MB, at which point xterm throws `write data
      // discarded, use flow control to avoid losing data` and every later write
      // throws too, so the tile stops rendering and sits black while the shell
      // carries on. The callback fires once a chunk is parsed; main counts what
      // is outstanding and pauses the shell until the terminal catches up.
      unsubscribe = bridge.pty.subscribe(
        sessionId,
        (chunk) => term.write(chunk, () => bridge.pty.ack(sessionId, chunk.length)),
        (code) => setExited(code),
      );
      term.onData((d) => bridge.pty.write(sessionId, d));

      // Restyle in place when the scheme changes — a terminal already on screen
      // must follow the picker, not wait for a new shell.
      const offScheme = subscribeScheme((id) => {
        term.options.theme = xtermTheme(schemeById(id));
      });

      cleanupTerm = () => { offScheme(); ro.disconnect(); term.dispose(); };
    })();

    return () => {
      disposed = true;
      unsubscribe?.();
      cleanupTerm?.();
    };
  }, [sessionId]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-3 text-center text-xs text-[var(--color-err)]">
        {error}
      </div>
    );
  }

  return (
    <div className="relative h-full">
      <div ref={hostRef} className="h-full" />
      {exited !== null && (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-black/70 px-2 py-1 text-xs">
          <span className="text-[var(--color-muted)]">shell exited ({exited})</span>
          {onRestart !== null && (
            <button
              type="button"
              onClick={() => {
                setExited(null);
                if (onRestart) onRestart();
                else void getBridge()?.pty.restart(sessionId);
              }}
              className="rounded border border-[var(--color-border)] px-2 py-0.5"
            >
              {onRestart ? 'reconnect' : 'restart'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
