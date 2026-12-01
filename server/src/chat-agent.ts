import type { Database } from 'better-sqlite3';
import type { Agent } from '@grid-agent/shared';
import { getAgent } from './db/agents.ts';

/**
 * The agent behind every chat-view chat. It is a real row, because a session
 * row must reference an agent, but it is never listed or edited as one of the
 * operator's saved agents.
 *
 * Unlike saved agents it follows the project's own Claude Code settings
 * (CLAUDE.md, permissions.allow): the owner chose chat view to behave like the
 * terminal (spec 2026-12-01, option c). See LiveSession's settingSources.
 */
export const CHAT_AGENT_ID = 'grid-agent-chat';

export function isChatAgent(agent: Pick<Agent, 'id'>): boolean {
  return agent.id === CHAT_AGENT_ID;
}

/** Inserts the built-in row if it is missing; safe to call on every start. */
export function ensureChatAgent(db: Database): Agent {
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO agent (id, name, description, cwd, system_prompt, model,
       disallowed_tools, permission_mode, max_turns, created_at, updated_at)
     VALUES (?, 'Claude (chat)', 'Chats started in chat view', '', NULL, '', '[]', 'default', NULL, ?, ?)`,
  ).run(CHAT_AGENT_ID, now, now);
  return getAgent(db, CHAT_AGENT_ID)!;
}
