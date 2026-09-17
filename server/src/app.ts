import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import { agentRoutes } from './routes/agents.ts';
import { sessionRoutes } from './routes/sessions.ts';
import { streamRoutes } from './routes/stream.ts';
import type { Bus } from './bus.ts';
import type { Supervisor } from './supervisor.ts';

export function createApp(deps: {
  db: Database;
  bus: Bus;
  supervisor: Supervisor;
}): Hono {
  const app = new Hono();
  app.route('/api/agents', agentRoutes(deps.db));
  app.route('/api/sessions', sessionRoutes(deps.db, deps.supervisor));
  app.route('/api', streamRoutes(deps.db, deps.bus));
  return app;
}
