'use client';

import { useEffect, useRef, useState } from 'react';
import { getBridge } from '@/lib/bridge';
import { loadSchemeId, schemeById, subscribeScheme, xtermTheme } from '@/lib/schemes';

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
        // Independent of the Grizord theme: terminal colour is its own setting.
        theme: xtermTheme(schemeById(loadSchemeId())),
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host);

      const applyFit = () => {
        try {
          fit.fit();
          bridge.pty.resize(sessionId, term.cols, term.rows);
        } catch { /* host not laid out yet */ }
      };

      try {
        await bridge.pty.create(sessionId);
      } catch (e) {
        if (!disposed) setError(e instanceof Error ? e.message : String(e));
        term.dispose();
        return;
      }
      if (disposed) { term.dispose(); return; }

      // subscribe() replays the scrollback first, so a remount is not blank.
      unsubscribe = bridge.pty.subscribe(
        sessionId,
        (chunk) => term.write(chunk),
        (code) => setExited(code),
      );
      term.onData((d) => bridge.pty.write(sessionId, d));

      applyFit();
      const ro = new ResizeObserver(applyFit);
      ro.observe(host);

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
