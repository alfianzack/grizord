import type { Database } from 'better-sqlite3';
import { ulid } from 'ulid';
import type { Agent, NewAgent } from '@grid-agent/shared';

interface Row {
  id: string;
  name: string;
  description: string | null;
  cwd: string;
  system_prompt: string | null;
  model: string;
  disallowed_tools: string;
  permission_mode: string;
  max_turns: number | null;
  created_at: number;
  updated_at: number;
}

function toAgent(r: Row): Agent {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    cwd: r.cwd,
    systemPrompt: r.system_prompt,
    model: r.model,
    disallowedTools: JSON.parse(r.disallowed_tools) as string[],
    permissionMode: r.permission_mode as Agent['permissionMode'],
    maxTurns: r.max_turns,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createAgent(db: Database, input: NewAgent): Agent {
  const now = Date.now();
  const id = ulid();
  db.prepare(
    `INSERT INTO agent (id, name, description, cwd, system_prompt, model,
       disallowed_tools, permission_mode, max_turns, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, input.name, input.description, input.cwd, input.systemPrompt, input.model,
    JSON.stringify(input.disallowedTools), input.permissionMode, input.maxTurns, now, now,
  );
  return getAgent(db, id)!;
}

export function getAgent(db: Database, id: string): Agent | null {
  const row = db.prepare('SELECT * FROM agent WHERE id = ?').get(id) as Row | undefined;
  return row ? toAgent(row) : null;
}

/** The operator's saved agents. The built-in chat agent (chat-agent.ts) is not one of them. */
export function listAgents(db: Database): Agent[] {
  const rows = db.prepare(
    "SELECT * FROM agent WHERE id <> 'grid-agent-chat' ORDER BY name",
  ).all() as Row[];
  return rows.map(toAgent);
}

export function updateAgent(db: Database, id: string, input: NewAgent): Agent {
  db.prepare(
    `UPDATE agent SET name = ?, description = ?, cwd = ?, system_prompt = ?, model = ?,
       disallowed_tools = ?, permission_mode = ?, max_turns = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    input.name, input.description, input.cwd, input.systemPrompt, input.model,
    JSON.stringify(input.disallowedTools), input.permissionMode, input.maxTurns, Date.now(), id,
  );
  return getAgent(db, id)!;
}

export function deleteAgent(db: Database, id: string): void {
  db.prepare('DELETE FROM agent WHERE id = ?').run(id);
}
