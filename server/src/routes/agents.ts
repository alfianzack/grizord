import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import type { NewAgent } from '@rowan/shared';
import { createAgent, listAgents, getAgent, updateAgent, deleteAgent } from '../db/agents.ts';

const ALLOWED_MODES = ['default', 'plan'];

function validate(body: NewAgent): string | null {
  if (!body?.name) return 'name is required';
  if (!body?.cwd) return 'cwd is required';
  if (!ALLOWED_MODES.includes(body.permissionMode)) {
    return `permissionMode must be one of ${ALLOWED_MODES.join(', ')}: ` +
      'acceptEdits and bypassPermissions auto-approve tool calls and suppress permission cards';
  }
  if (!Array.isArray(body.disallowedTools)) return 'disallowedTools must be an array';
  return null;
}

export function agentRoutes(db: Database): Hono {
  const app = new Hono();

  app.get('/', (c) => c.json(listAgents(db)));

  app.post('/', async (c) => {
    const body = (await c.req.json()) as NewAgent;
    const error = validate(body);
    if (error) return c.text(error, 400);
    return c.json(createAgent(db, body), 201);
  });

  app.put('/:id', async (c) => {
    const id = c.req.param('id');
    if (!getAgent(db, id)) return c.text('not found', 404);
    const body = (await c.req.json()) as NewAgent;
    const error = validate(body);
    if (error) return c.text(error, 400);
    return c.json(updateAgent(db, id, body));
  });

  app.delete('/:id', (c) => {
    deleteAgent(db, c.req.param('id'));
    return c.body(null, 204);
  });

  return app;
}
