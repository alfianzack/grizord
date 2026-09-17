import { Hono } from 'hono';
import { cors } from 'hono/cors';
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
  // The Next dev server runs on :3000 and the API on :8787. Local single-user
  // tool: allow the loopback dev origins, nothing else.
  app.use('/api/*', cors({
    origin: ['http://localhost:3000', 'http://127.0.0.1:3000'],
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['content-type', 'last-event-id'],
  }));
  app.route('/api/agents', agentRoutes(deps.db));
  app.route('/api/sessions', sessionRoutes(deps.db, deps.supervisor));
  app.route('/api', streamRoutes(deps.db, deps.bus, deps.supervisor));
  return app;
}
