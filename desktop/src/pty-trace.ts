/**
 * A raw dump of what every shell sends the UI.
 *
 * Diagnostic only, and off unless `GRID_AGENT_TRACE_PTY` is set — it writes
 * everything a terminal produces to disk, including whatever you type into one
 * and anything a program prints back.
 *
 * It exists because terminal corruption cannot be reasoned about from a
 * screenshot: by the time a stray control sequence reaches the screen it has
 * already moved the cursor or erased a region, and what you see is the
 * aftermath rather than the cause. This records the bytes at the point they
 * leave the shell, before xterm interprets any of them.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Renders a chunk so every control byte is visible as text. */
export function escapeChunk(chunk: string): string {
  let out = '';
  for (const ch of chunk) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\') { out += '\\\\'; continue; }
    if (ch === '\x1b') { out += '\\e'; continue; }
    if (ch === '\r') { out += '\\r'; continue; }
    if (ch === '\n') { out += '\\n'; continue; }
    if (ch === '\t') { out += '\\t'; continue; }
    if (ch === '\x07') { out += '\\a'; continue; }
    // Everything else below space, DEL, and the C1 block: hex, because these
    // are exactly the bytes that would otherwise vanish into the file.
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      out += `\\x${code.toString(16).padStart(2, '0')}`;
      continue;
    }
    out += ch;
  }
  return out;
}

export interface PtyTrace {
  /** Bytes a shell produced. */
  write(sessionId: string, chunk: string): void;
  /**
   * An event rather than data — a renderer subscribing, a resize, a shell
   * opening. Without these the dump shows bytes with no way to tell whether
   * anything was listening when they arrived, which is half of every question
   * worth asking of it.
   */
  note(sessionId: string, text: string): void;
  readonly path: string;
}

/**
 * Opens the trace file, or returns null when tracing is switched off.
 *
 * Synchronous appends on purpose: a crash or a hang is one of the things worth
 * tracing, and a buffered writer loses the last and most interesting bytes.
 */
export function openPtyTrace(dir: string, env: NodeJS.ProcessEnv = process.env): PtyTrace | null {
  if (!env.GRID_AGENT_TRACE_PTY) return null;

  const path = join(dir, `pty-trace-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(path, `# grid-agent pty trace — opened ${new Date().toISOString()}\n`);
  } catch {
    return null; // a diagnostic must never be the reason the app fails to start
  }

  const append = (line: string) => {
    try {
      appendFileSync(path, line);
    } catch { /* disk full, file removed — keep the shell running regardless */ }
  };

  return {
    path,
    write(sessionId, chunk) {
      append(`${new Date().toISOString()} ${sessionId} ${chunk.length}B ${escapeChunk(chunk)}\n`);
    },
    note(sessionId, text) {
      append(`${new Date().toISOString()} ${sessionId} -- ${text}\n`);
    },
  };
}
