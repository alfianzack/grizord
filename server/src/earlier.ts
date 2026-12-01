import { openSync, readSync, closeSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { listSessions, getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import type { EarlierChat, EarlierSource, GridAgentEvent } from '@grid-agent/shared';
import { normalize } from './normalize.ts';

/**
 * Earlier Claude Code sessions for a folder — from the terminal CLI, VS Code or
 * chat view — read through the Agent SDK, which keeps them all in one store.
 */
export interface EarlierDeps {
  listSessions: typeof listSessions;
  getSessionMessages: typeof getSessionMessages;
  /** The first bytes of the session's JSONL file, or null when unreadable. */
  readHead: (sdkSessionId: string, cwd: string) => string | null;
}

/** Claude Code names a project's folder by replacing every non-alphanumeric character with '-'. */
export function projectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

const HEAD_BYTES = 64 * 1024;

function readHead(sdkSessionId: string, cwd: string): string | null {
  if (!/^[A-Za-z0-9-]+$/.test(sdkSessionId)) return null;
  const file = join(homedir(), '.claude', 'projects', projectDirName(cwd), `${sdkSessionId}.jsonl`);
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export const realEarlierDeps: EarlierDeps = { listSessions, getSessionMessages, readHead };

function sourceOf(head: string | null): EarlierSource {
  const m = head ? /"entrypoint"\s*:\s*"([^"]+)"/.exec(head) : null;
  if (m?.[1] === 'cli') return 'terminal';
  if (m?.[1] === 'claude-vscode') return 'vscode';
  return null;
}

export async function listEarlierChats(
  db: Database, deps: EarlierDeps, cwd: string,
): Promise<EarlierChat[]> {
  const infos = await deps.listSessions({ dir: cwd });
  const gridIdOf = db.prepare(
    // Only chat-view sessions: a saved agent's run is never taken over by chat view.
    "SELECT id FROM session WHERE sdk_session_id = ? AND agent_id = 'grid-agent-chat' ORDER BY started_at DESC LIMIT 1",
  );
  return [...infos]
    .sort((a, b) => b.lastModified - a.lastModified)
    .map((info) => ({
      sdkSessionId: info.sessionId,
      title: info.customTitle || info.summary || 'Untitled chat',
      lastModified: info.lastModified,
      createdAt: info.createdAt ?? null,
      source: sourceOf(deps.readHead(info.sessionId, cwd)),
      gridSessionId: (gridIdOf.get(info.sessionId) as { id: string } | undefined)?.id ?? null,
    }));
}

function userText(message: unknown): string | null {
  const content = (message as { content?: unknown } | null)?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const texts = content
    .filter((b): b is { type: 'text'; text: string } =>
      !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'text')
    .map((b) => String(b.text ?? ''));
  return texts.length ? texts.join('\n') : null;
}

/** An earlier session's messages as Grid Agent events, so one transcript component draws both. */
export async function earlierHistory(
  deps: EarlierDeps, sdkSessionId: string, cwd: string, upToUuid?: string | null,
): Promise<GridAgentEvent[]> {
  const all = await deps.getSessionMessages(sdkSessionId, { dir: cwd });
  // Turns after the resume point belong to the chat that resumed it.
  const cut = upToUuid ? all.findIndex((m) => m.uuid === upToUuid) : -1;
  const messages = cut >= 0 ? all.slice(0, cut + 1) : all;
  const out: GridAgentEvent[] = [];
  const push = (type: GridAgentEvent['type'], payload: Record<string, unknown>) => {
    out.push({ seq: out.length + 1, ts: 0, type, payload });
  };
  for (const m of messages) {
    if (m.type === 'user') {
      const text = userText(m.message);
      if (text !== null) {
        push('user_message', { text });
        continue;
      }
    }
    for (const ev of normalize({ type: m.type, message: m.message })) {
      if (!ev.ephemeral) push(ev.type, ev.payload);
    }
  }
  return out;
}

/** The id of a session's last message, recorded when a chat resumes it. */
export async function lastMessageUuid(
  deps: EarlierDeps, sdkSessionId: string, cwd: string,
): Promise<string | null> {
  const messages = await deps.getSessionMessages(sdkSessionId, { dir: cwd });
  return messages.at(-1)?.uuid ?? null;
}

/**
 * Whether Claude Code's workspace-trust question was accepted for a folder, as
 * recorded in ~/.claude.json (keys use forward slashes). Unreadable means no.
 */
export function readProjectTrusted(cwd: string, configPath = join(homedir(), '.claude.json')): boolean {
  try {
    const projects = (JSON.parse(readFileSync(configPath, 'utf8')) as {
      projects?: Record<string, { hasTrustDialogAccepted?: boolean }>;
    }).projects ?? {};
    const want = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return Object.entries(projects).some(([path, p]) =>
      path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === want && p.hasTrustDialogAccepted === true);
  } catch {
    return false;
  }
}
