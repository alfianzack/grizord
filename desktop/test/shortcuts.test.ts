import { describe, it, expect } from 'vitest';
import { actionFor, type KeyInput } from '../src/shortcuts.ts';

const key = (over: Partial<KeyInput>): KeyInput => ({
  type: 'keyDown', key: 'n', control: false, meta: false, alt: false, shift: false, ...over,
});

describe('actionFor', () => {
  it('maps Ctrl+N to a new terminal', () => {
    expect(actionFor(key({ key: 'n', control: true }))).toBe('new-terminal');
  });

  it('maps Ctrl+T to a new tab', () => {
    expect(actionFor(key({ key: 't', control: true }))).toBe('new-tab');
  });

  it('accepts Cmd on macOS', () => {
    expect(actionFor(key({ key: 't', meta: true }))).toBe('new-tab');
  });

  it('ignores key-up, so an action never fires twice per press', () => {
    expect(actionFor(key({ type: 'keyUp', key: 'n', control: true }))).toBeNull();
  });

  it('ignores an unmodified keystroke — plain n belongs to the shell', () => {
    expect(actionFor(key({ key: 'n' }))).toBeNull();
  });

  it('ignores Ctrl+Shift+N, which the shell may bind itself', () => {
    expect(actionFor(key({ key: 'n', control: true, shift: true }))).toBeNull();
  });

  it('ignores Ctrl+Alt+N', () => {
    expect(actionFor(key({ key: 'n', control: true, alt: true }))).toBeNull();
  });

  it('ignores Ctrl+Cmd+N rather than treating two modifiers as one', () => {
    expect(actionFor(key({ key: 'n', control: true, meta: true }))).toBeNull();
  });

  it('ignores other Ctrl combinations, including Ctrl+C', () => {
    for (const k of ['c', 'd', 'l', 'v', 'w']) {
      expect(actionFor(key({ key: k, control: true }))).toBeNull();
    }
  });

  it('is case-insensitive', () => {
    expect(actionFor(key({ key: 'N', control: true }))).toBe('new-terminal');
  });
});
