import { Hono } from 'hono';
import type { Database } from 'better-sqlite3';
import type { GridAgentEvent, SessionSummary } from '@grid-agent/shared';
import { listEvents } from '../db/events.ts';
import { getSession } from '../db/sessions.ts';
import { summariesWithPending } from '../summaries.ts';
import type { Bus } from '../bus.ts';
import type { Supervisor } from '../supervisor.ts';

const SSE_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
};

function frame(id: number | null, data: unknown): string {
  const idLine = id === null ? '' : `id: ${id}\n`;
  return `${idLine}data: ${JSON.stringify(data)}\n\n`;
}

export function streamRoutes(db: Database, bus: Bus, supervisor: Supervisor): Hono {
  const app = new Hono();

  app.get('/stream', (c) => {
    const encoder = new TextEncoder();
    // Cleanup must not hang entirely off the request signal: a consumer that
    // cancels the reader (or a runtime that tears the stream down without
    // aborting the request) would otherwise leave the bus subscription behind.
    let off: (() => void) | null = null;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // The snapshot must be enriched exactly like GET /api/sessions:
        // the dashboard renders approve/deny straight off this frame, and a
        // reconnect replaces every card with what this loop emits.
        for (const s of summariesWithPending(db, supervisor)) {
          controller.enqueue(encoder.encode(frame(null, s)));
        }
        off = bus.onSummary((s: SessionSummary) => {
          controller.enqueue(encoder.encode(frame(null, s)));
        });
        c.req.raw.signal.addEventListener('abort', () => {
          off?.();
          off = null;
          try { controller.close(); } catch { /* already closed */ }
        });
      },
      cancel() {
        off?.();
        off = null;
      },
    });
    return new Response(body, { headers: SSE_HEADERS });
  });

  app.get('/sessions/:id/stream', (c) => {
    const id = c.req.param('id');
    if (!getSession(db, id)) return c.text('not found', 404);
    let off: (() => void) | null = null;

    const lastEventId = c.req.header('last-event-id');
    const after = Number(lastEventId ?? c.req.query('after') ?? 0) || 0;

    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const e of listEvents(db, id, after)) {
          controller.enqueue(encoder.encode(frame(e.seq, e)));
        }
        off = bus.onEvent(id, (e: GridAgentEvent) => {
          // Partial messages are live-only: never persisted, so never replayed
          // and never carrying an id that a Last-Event-ID cursor could land on.
          if (e.type === 'stream_event') {
            controller.enqueue(encoder.encode(frame(null, e)));
            return;
          }
          if (e.seq <= after) return;
          controller.enqueue(encoder.encode(frame(e.seq, e)));
        });
        c.req.raw.signal.addEventListener('abort', () => {
          off?.();
          off = null;
          try { controller.close(); } catch { /* already closed */ }
        });
      },
      cancel() {
        off?.();
        off = null;
      },
    });
    return new Response(body, { headers: SSE_HEADERS });
  });

  return app;
}
