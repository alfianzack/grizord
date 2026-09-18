import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * xterm ships a stylesheet that is not optional, and forgetting it throws no
 * error at any point — the widget mounts, accepts input and prints output. What
 * breaks is only visual, and it breaks in ways that look like anything but a
 * missing stylesheet:
 *
 *  - `.xterm-viewport` stops being absolutely positioned, so it takes real
 *    height and opens a growing blank gap above the output
 *  - `.xterm-screen` loses `position: relative`, so mouse coordinates map to
 *    rows further down than the one clicked and selections land near the bottom
 *  - `.xterm-accessibility` renders a second visible copy of every row
 *  - the four `.xterm-char-measure-element` spans become visible, each holding
 *    one character repeated 32 times (that is how xterm measures glyph width),
 *    which shows up as runs of `^^^^^^`, `>>>>>>`, `222222` at the top of a tile
 *
 * Every one of those was chased as a separate bug. This is here so the next
 * person gets a failing test instead.
 */
describe('xterm stylesheet', () => {
  const pane = readFileSync(
    join(process.cwd(), 'src/components/TerminalPane.tsx'),
    'utf8',
  );

  it('is imported by the component that creates a terminal', () => {
    expect(pane).toMatch(/import\s+['"]@xterm\/xterm\/css\/xterm\.css['"]/);
  });

  it('still ships the rules the terminal depends on', () => {
    const css = readFileSync(
      join(process.cwd(), '../node_modules/@xterm/xterm/css/xterm.css'),
      'utf8',
    );
    // If a future xterm drops or renames these, the import alone is not enough.
    expect(css).toContain('.xterm-char-measure-element');
    expect(css).toMatch(/\.xterm \.xterm-viewport\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.xterm \.xterm-screen\s*\{[^}]*position:\s*relative/);
  });
});
