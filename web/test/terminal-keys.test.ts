import { describe, it, expect } from 'vitest';
import { terminalKeyAction } from '@/lib/terminal-keys';

/** The fields `terminalKeyAction` reads, with terminal-ish defaults. */
function key(over: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    type: 'keydown', key: 'v',
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    ...over,
  } as KeyboardEvent;
}

const NO_SELECTION = false;
const SELECTION = true;

describe('terminalKeyAction — paste', () => {
  it('claims Ctrl+V, the binding that was reaching the shell as ^V', () => {
    expect(terminalKeyAction(key({ ctrlKey: true }), NO_SELECTION)).toBe('paste');
  });

  it('claims Ctrl+Shift+V, the terminal convention', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, shiftKey: true }), NO_SELECTION)).toBe('paste');
  });

  it('claims Cmd+V for macOS', () => {
    expect(terminalKeyAction(key({ metaKey: true }), NO_SELECTION)).toBe('paste');
  });

  it('pastes whether or not something is selected', () => {
    expect(terminalKeyAction(key({ ctrlKey: true }), SELECTION)).toBe('paste');
  });
});

describe('terminalKeyAction — copy', () => {
  it('copies Ctrl+C when there is a selection', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, key: 'c' }), SELECTION)).toBe('copy');
  });

  /**
   * The one that must never regress. Ctrl+C is the only way to kill a runaway
   * command, so with nothing selected it has to stay SIGINT — null hands the key
   * back to xterm, which sends 0x03.
   */
  it('sends Ctrl+C to the shell as SIGINT when nothing is selected', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, key: 'c' }), NO_SELECTION)).toBeNull();
  });

  it('copies Ctrl+Shift+C even with no selection — it is never SIGINT', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, shiftKey: true, key: 'c' }), NO_SELECTION))
      .toBe('copy');
  });

  it('claims Cmd+C for macOS when there is a selection', () => {
    expect(terminalKeyAction(key({ metaKey: true, key: 'c' }), SELECTION)).toBe('copy');
  });
});

describe('terminalKeyAction — what it must not touch', () => {
  it('ignores a bare v or c, which is just typing', () => {
    expect(terminalKeyAction(key({}), SELECTION)).toBeNull();
    expect(terminalKeyAction(key({ key: 'c' }), SELECTION)).toBeNull();
  });

  it('ignores every other letter', () => {
    for (const k of ['n', 'b', 'a', 'd', 'z']) {
      expect(terminalKeyAction(key({ ctrlKey: true, key: k }), SELECTION)).toBeNull();
    }
  });

  it('ignores Ctrl+Alt — AltGr composes real characters on some layouts', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, altKey: true }), SELECTION)).toBeNull();
    expect(terminalKeyAction(key({ ctrlKey: true, altKey: true, key: 'c' }), SELECTION)).toBeNull();
  });

  it('ignores Ctrl+Cmd rather than guessing which one was meant', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, metaKey: true }), SELECTION)).toBeNull();
  });

  it('fires once per press — on keydown, never keyup or keypress', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, type: 'keyup' }), SELECTION)).toBeNull();
    expect(terminalKeyAction(key({ ctrlKey: true, type: 'keypress' }), SELECTION)).toBeNull();
  });

  it('accepts the uppercase key Shift reports', () => {
    expect(terminalKeyAction(key({ ctrlKey: true, shiftKey: true, key: 'V' }), NO_SELECTION))
      .toBe('paste');
    expect(terminalKeyAction(key({ ctrlKey: true, shiftKey: true, key: 'C' }), NO_SELECTION))
      .toBe('copy');
  });
});
