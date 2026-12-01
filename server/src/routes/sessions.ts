import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import type { LiveSession } from '../live-session.ts';
import { getSession } from '../db/sessions.ts';
import { listEvents } from '../db/events.ts';
import { summariesWithPending } from '../summaries.ts';
import type { Supervisor, StartInput } from '../supervisor.ts';

type Found = { live: LiveSession } | { error: string; status: 404 | 409 };

export function sessionRoutes(db: Database, supervisor: Supervisor): Hono {
  const app = new Hono();

  /**
   * A control action on a session that has already ended is a conflict, not a
   * missing resource, and never a silent success: the Supervisor drops finished
   * sessions, so a hit on the session table with no live entry means "ended".
   */
  function findLive(id: string): Found {
    const live = supervisor.get(id);
    if (live && !live.ended) return { live };
    return getSession(db, id)
      ? { error: 'session has already ended', status: 409 }
      : { error: 'not found', status: 404 };
  }

  app.get('/', (c) => c.json(summariesWithPending(db, supervisor)));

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
    const found = findLive(c.req.param('id'));
    if ('error' in found) return c.text(found.error, found.status);
    const { text } = (await c.req.json()) as { text: string };
    if (!text) return c.text('text is required', 400);
    if (!found.live.say(text)) return c.text('session has already ended', 409);
    return c.body(null, 204);
  });

  app.post('/:id/stop', async (c) => {
    const found = findLive(c.req.param('id'));
    if ('error' in found) return c.text(found.error, found.status);
    await found.live.stop();
    return c.body(null, 204);
  });

  // requestId is mandatory: several tool calls can be parked at once, and
  // resolving "whatever is parked" would approve the wrong one.
  app.post('/:id/permission', async (c) => {
    const found = findLive(c.req.param('id'));
    if ('error' in found) return c.text(found.error, found.status);
    const { requestId, decision, message, always } = (await c.req.json()) as {
      requestId?: string; decision: 'allow' | 'deny'; message?: string; always?: boolean;
    };
    if (!requestId) return c.text('requestId is required', 400);
    if (decision !== 'allow' && decision !== 'deny') {
      return c.text('decision must be allow or deny', 400);
    }
    if (!found.live.resolvePermission(requestId, decision, message, always === true)) {
      return c.text(`no permission request ${requestId} is parked on this session`, 409);
    }
    return c.body(null, 204);
  });

  app.post('/:id/interrupt', async (c) => {
    const found = findLive(c.req.param('id'));
    if ('error' in found) return c.text(found.error, found.status);
    if (!(await found.live.interrupt())) return c.text('session has already ended', 409);
    return c.body(null, 204);
  });

  app.post('/:id/question', async (c) => {
    const found = findLive(c.req.param('id'));
    if ('error' in found) return c.text(found.error, found.status);
    const { requestId, answers } = (await c.req.json()) as {
      requestId?: string; answers: Record<string, string>;
    };
    if (!requestId) return c.text('requestId is required', 400);
    if (!answers) return c.text('answers is required', 400);
    if (!found.live.resolveQuestion(requestId, answers)) {
      return c.text(`no question ${requestId} is parked on this session`, 409);
    }
    return c.body(null, 204);
  });

  return app;
}
