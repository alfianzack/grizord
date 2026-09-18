import { describe, it, expect } from 'vitest';
import { escapeChunk } from '../src/pty-trace.ts';

/**
 * The point of the trace is to show what a terminal ACTUALLY received. A dump
 * that renders the control bytes is useless — the control bytes are the
 * evidence — so every one of them has to come out readable.
 */
describe('escapeChunk', () => {
  it('leaves printable text alone', () => {
    expect(escapeChunk('fahmi@sgcloud3:~$ ls')).toBe('fahmi@sgcloud3:~$ ls');
  });

  it('writes ESC as \\e, so CSI sequences read the way they are documented', () => {
    expect(escapeChunk('\x1b[2J\x1b[H')).toBe('\\e[2J\\e[H');
  });

  it('keeps surrounding text readable around the control bytes', () => {
    expect(escapeChunk('a\rb\nc\td')).toBe('a\\rb\\nc\\td');
  });

  it('writes CR, LF, TAB and BEL distinctly', () => {
    expect(escapeChunk('\r')).toBe('\\r');
    expect(escapeChunk('\n')).toBe('\\n');
    expect(escapeChunk('\t')).toBe('\\t');
    expect(escapeChunk('\x07')).toBe('\\a');
  });

  it('writes any other C0 byte as hex', () => {
    expect(escapeChunk('\x00\x01\x16')).toBe('\\x00\\x01\\x16');
  });

  it('writes DEL and the C1 range as hex rather than invisible glyphs', () => {
    expect(escapeChunk('\x7f')).toBe('\\x7f');
    expect(escapeChunk('\x9b')).toBe('\\x9b');
  });

  /**
   * The runs this trace exists to explain — `^^^^^^2222`, `>>>>>>`, `ééééé` —
   * must survive verbatim, including any non-ASCII, so they can be matched
   * against what the shell claims to have sent.
   */
  it('keeps non-ASCII printable characters verbatim', () => {
    expect(escapeChunk('ééé ЯЯЯ ^^^222')).toBe('ééé ЯЯЯ ^^^222');
  });

  it('escapes a backslash so the dump is unambiguous', () => {
    expect(escapeChunk('C:\\Users')).toBe('C:\\\\Users');
  });

  it('handles an empty chunk', () => {
    expect(escapeChunk('')).toBe('');
  });
});
