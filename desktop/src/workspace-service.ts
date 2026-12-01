import type { Database } from 'better-sqlite3';
import { getEditorRoot } from './db/editor-roots.ts';
import { CHAT_AGENTS, chatAgentProgram, chatAgentReadyMarker, findOnPath } from './chat-agents.ts';
import type { PtyManager } from './pty-manager.ts';

export interface WorkspaceDeps {
  db: Database;
  ptys: Pick<PtyManager, 'createTerminal' | 'createChat' | 'waitForOutput' | 'outputMatches' | 'paste'>;
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  exists: (p: string) => boolean;
  newId: () => string;
}

/**
 * The folder behind a project id. A project's id is its editor-root id, so the
 * path always comes from the database — the renderer never supplies one.
 */
export function projectCwd(deps: Pick<WorkspaceDeps, 'db'>, projectId: string): string {
  const root = getEditorRoot(deps.db, projectId);
  if (!root) throw new Error('this project is no longer known');
  if (!root.exists) throw new Error(`folder no longer exists: ${root.path}`);
  return root.path;
}

/**
 * Opens an agent CLI in a terminal in the project folder. Every refusal happens
 * before anything is spawned, so a failed start never leaves a stray shell.
 */
export function startChat(
  deps: WorkspaceDeps, projectId: string, agentId: string,
): { chatId: string; cwd: string } {
  const cwd = projectCwd(deps, projectId);
  const program = chatAgentProgram(agentId);
  if (!program) throw new Error(`unknown agent: ${agentId}`);
  if (!findOnPath(program, deps.env, deps.platform, deps.exists)) {
    const label = CHAT_AGENTS.find((a) => a.id === agentId)?.label ?? agentId;
    throw new Error(`${label} was not found on PATH`);
  }
  const chatId = `chat:${deps.newId()}`;
  deps.ptys.createChat(chatId, cwd, program);
  return { chatId, cwd };
}

export const READY_TIMEOUT_MS = 20_000;
export const READY_SETTLE_MS = 500;

function requireChatId(chatId: string): void {
  if (!chatId.startsWith('chat:')) throw new Error('not a chat');
}

/** An agent's ready marker and program, or a refusal for an id that is not one. */
function readinessOf(agentId: string): { marker: RegExp; program: string } {
  const marker = chatAgentReadyMarker(agentId);
  const program = chatAgentProgram(agentId);
  if (!marker || !program) throw new Error(`unknown agent: ${agentId}`);
  return { marker, program };
}

/**
 * Hands a chat's first message to the agent CLI once its input box is on
 * screen. Text is only ever pasted after a positive ready match, never typed
 * into whatever is running, so a slow start cannot leak it into a shell. The
 * match only counts output after the shell echoed the program, so the shell's
 * own prompt can never pass for the input box.
 */
export async function deliverFirstMessage(
  deps: WorkspaceDeps, chatId: string, agentId: string, text: string,
): Promise<'delivered' | 'timed-out'> {
  requireChatId(chatId);
  const { marker, program } = readinessOf(agentId);
  if (text.trim() === '') return 'delivered';
  const ready = await deps.ptys.waitForOutput(chatId, marker, {
    timeoutMs: READY_TIMEOUT_MS, settleMs: READY_SETTLE_MS, afterEcho: program,
  });
  if (!ready) return 'timed-out';
  // The shell can die between the match and here; then the task stays with the user.
  return deps.ptys.paste(chatId, text) ? 'delivered' : 'timed-out';
}

/**
 * The user's explicit "Send now" after a timeout. It passes the same readiness
 * check as the automatic delivery, against what is on screen right now: after a
 * timeout the CLI may never have started, may be showing a dialog, or may have
 * exited, and Enter must reach none of those. Nothing is written unless it says
 * 'pasted'.
 */
export function pasteIntoChat(
  deps: WorkspaceDeps, chatId: string, agentId: string, text: string,
): 'pasted' | 'not-ready' {
  requireChatId(chatId);
  const { marker, program } = readinessOf(agentId);
  if (!deps.ptys.outputMatches(chatId, marker, { afterEcho: program })) return 'not-ready';
  return deps.ptys.paste(chatId, text) ? 'pasted' : 'not-ready';
}

export function createProjectTerminal(
  deps: WorkspaceDeps, projectId: string,
): { terminalId: string; cwd: string } {
  const cwd = projectCwd(deps, projectId);
  const terminalId = `term:${deps.newId()}`;
  deps.ptys.createTerminal(terminalId, cwd);
  return { terminalId, cwd };
}
