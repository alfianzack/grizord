import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import { getSession, listSessionSummaries } from '../db/sessions.ts';
import { listEvents } from '../db/events.ts';
import type { Supervisor, StartInput } from '../supervisor.ts';

export function sessionRoutes(db: Database, supervisor: Supervisor): Hono {
  const app = new Hono();

  app.get('/', (c) => c.json(listSessionSummaries(db)));

  app.post('/', async (c) => {
    const body = (await c.req.json()) as StartInput;
    if (!body?.agentId) return c.text('agentId is required', 400);
    if (!body?.prompt) return c.text('prompt is required', 400);
    try {
      return c.json(supervisor.start(body), 201);
    } catch (err) {
      return c.text(err instanceof Error ? err.message : 'failed to start', 400);
    }
  });

  app.get('/:id', (c) => {
    const id = c.req.param('id');
    const session = getSession(db, id);
    if (!session) return c.text('not found', 404);
    return c.json({ session, events: listEvents(db, id, 0) });
  });

  app.post('/:id/say', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    const { text } = (await c.req.json()) as { text: string };
    if (!text) return c.text('text is required', 400);
    live.say(text);
    return c.body(null, 204);
  });

  app.post('/:id/stop', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    await live.stop();
    return c.body(null, 204);
  });

  // requestId is mandatory: several tool calls can be parked at once, and
  // resolving "whatever is parked" would approve the wrong one.
  app.post('/:id/permission', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    const { requestId, decision, message } = (await c.req.json()) as {
      requestId?: string; decision: 'allow' | 'deny'; message?: string;
    };
    if (!requestId) return c.text('requestId is required', 400);
    if (decision !== 'allow' && decision !== 'deny') {
      return c.text('decision must be allow or deny', 400);
    }
    if (!live.resolvePermission(requestId, decision, message)) {
      return c.text(`no permission request ${requestId} is parked on this session`, 409);
    }
    return c.body(null, 204);
  });

  app.post('/:id/question', async (c) => {
    const live = supervisor.get(c.req.param('id'));
    if (!live) return c.text('session is not live', 404);
    const { requestId, answers } = (await c.req.json()) as {
      requestId?: string; answers: Record<string, string>;
    };
    if (!requestId) return c.text('requestId is required', 400);
    if (!answers) return c.text('answers is required', 400);
    if (!live.resolveQuestion(requestId, answers)) {
      return c.text(`no question ${requestId} is parked on this session`, 409);
    }
    return c.body(null, 204);
  });

  return app;
}
