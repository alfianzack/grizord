import type { ChatAgent } from '@grid-agent/shared';

/**
 * The agent CLIs a chat can launch. Fixed on purpose: the renderer sends only
 * an id, and `chatAgentProgram` maps it back, so no renderer-supplied string
 * ever reaches a shell.
 */
export const CHAT_AGENTS: ReadonlyArray<{
  id: string; label: string; program: string; readyMarker: RegExp;
}> = [
  // Matched against whitespace-stripped text, and only past the shell's echo of the program. The
  // first alternative is the whole input box: its top rule of ─ characters, the ❯ prompt, then its
  // bottom rule, with no other box-drawing between. The bottom rule is what tells it from a
  // two-line shell prompt (powerlevel10k "solid", starship $fill), whose rule-then-❯ alone would
  // read the same; a box border (╭╮╰╯│) in between means a different panel, not the input box.
  // The second alternative is the older "? for shortcuts" hint ("?forshortcuts"), kept for CLI
  // versions that still print it. The folder-trust dialog also shows "❯ No, exit", but it is
  // preceded by text rather than a rule, so it does not match.
  // No g/y flag: the regex is reused with .test().
  {
    id: 'claude', label: 'Claude', program: 'claude',
    readyMarker: /─{10,}❯[^─╭╮╰╯│]*─{10,}|\?forshortcuts/i,
  },
];

/**
 * Looks for `program` on PATH. Env, platform and `exists` are injected so
 * tests never depend on the machine they run on.
 */
export function findOnPath(
  program: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
): string | null {
  const win = platform === 'win32';
  // Windows env keys are case-insensitive, but a plain object is not: accept `Path`.
  const rawPath = win ? (env.PATH ?? env.Path) : env.PATH;
  if (!rawPath) return null;
  const sep = win ? '\\' : '/';
  const dirs = rawPath.split(win ? ';' : ':').filter((d) => d.length > 0);
  // A Windows program is only runnable with one of the PATHEXT extensions;
  // the bare name is tried too for extensionless shims.
  const exts = win
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e.length > 0)
    : [];
  const names = [...exts.map((e) => program + e), program];
  for (const dir of dirs) {
    const base = dir.endsWith(sep) ? dir : dir + sep;
    for (const name of names) {
      const candidate = base + name;
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

export function listChatAgents(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
): ChatAgent[] {
  return CHAT_AGENTS.map((a) => ({
    id: a.id,
    label: a.label,
    installed: findOnPath(a.program, env, platform, exists) !== null,
  }));
}

export function chatAgentReadyMarker(id: string): RegExp | null {
  return CHAT_AGENTS.find((a) => a.id === id)?.readyMarker ?? null;
}

export function chatAgentProgram(id: string): string | null {
  return CHAT_AGENTS.find((a) => a.id === id)?.program ?? null;
}
