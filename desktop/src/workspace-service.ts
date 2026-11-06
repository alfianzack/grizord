import type { Database } from 'better-sqlite3';
import { getEditorRoot } from './db/editor-roots.ts';
import { CHAT_AGENTS, chatAgentProgram, findOnPath } from './chat-agents.ts';
import type { PtyManager } from './pty-manager.ts';

export interface WorkspaceDeps {
  db: Database;
  ptys: Pick<PtyManager, 'createTerminal' | 'createChat'>;
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  exists: (p: string) => boolean;
  newId: () => string;
}

/**
 * The folder behind a project id. A project's id is its editor-root id, so the
 * path always comes from the database — the renderer never supplies one.
 */
function projectCwd(deps: WorkspaceDeps, projectId: string): string {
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

export function createProjectTerminal(
  deps: WorkspaceDeps, projectId: string,
): { terminalId: string; cwd: string } {
  const cwd = projectCwd(deps, projectId);
  const terminalId = `term:${deps.newId()}`;
  deps.ptys.createTerminal(terminalId, cwd);
  return { terminalId, cwd };
}
