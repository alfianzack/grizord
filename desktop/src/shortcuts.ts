/**
 * Maps a key event to an app action.
 *
 * This runs in main, via `before-input-event`, because xterm attaches a hidden
 * textarea and swallows keydown — a renderer-side listener would work
 * everywhere EXCEPT inside a terminal, which is exactly where you are when you
 * want a new tab. Intercepting in main fires before the page sees the key.
 *
 * Deliberately not `globalShortcut`: that is system-wide and would steal Ctrl+N
 * from every other application on the machine.
 */
export type ShortcutAction = 'new-terminal' | 'new-tab';

export interface KeyInput {
  type: string;
  key: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

export function actionFor(input: KeyInput): ShortcutAction | null {
  if (input.type !== 'keyDown') return null;
  // Cmd on macOS, Ctrl elsewhere. Never both, and never with Alt or Shift —
  // Ctrl+Shift+N and friends belong to the shell.
  const mod = input.control !== input.meta;
  if (!mod || input.alt || input.shift) return null;

  switch (input.key.toLowerCase()) {
    case 'n': return 'new-terminal';
    case 't': return 'new-tab';
    default: return null;
  }
}
