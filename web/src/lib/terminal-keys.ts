/**
 * Maps a key event inside a terminal to a clipboard action.
 *
 * xterm has no clipboard bindings of its own: it maps every Ctrl+A–Z to a C0
 * control byte and cancels the event, so Ctrl+V became 0x16 and the shell
 * echoed `^V` instead of anything being pasted. The browser's native paste never
 * fired either, because the keydown was already cancelled. A pane feeds this to
 * `attachCustomKeyEventHandler` and handles the key itself.
 *
 * Kept as a pure function, like `shortcuts.ts` in the desktop workspace, so the
 * decision is testable without a terminal or a clipboard.
 */
export type TerminalKeyAction = 'paste' | 'copy';

export function terminalKeyAction(
  e: KeyboardEvent,
  hasSelection: boolean,
): TerminalKeyAction | null {
  if (e.type !== 'keydown') return null;

  // Cmd on macOS, Ctrl elsewhere. Never both, and never with Alt: AltGr arrives
  // as Ctrl+Alt and composes real characters on several keyboard layouts.
  const mod = e.ctrlKey !== e.metaKey;
  if (!mod || e.altKey) return null;

  switch (e.key.toLowerCase()) {
    case 'v':
      return 'paste';
    case 'c':
      // Ctrl+C is the only way to kill a runaway command, so it may only be
      // taken when there is something to copy. With no selection it falls
      // through to xterm, which sends SIGINT. Ctrl+Shift+C is never SIGINT, so
      // it can copy unconditionally.
      if (e.shiftKey) return 'copy';
      return hasSelection ? 'copy' : null;
    default:
      return null;
  }
}
