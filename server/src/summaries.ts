import type { Database } from 'better-sqlite3';
import type { SessionSummary } from '@grid-agent/shared';
import { listSessionSummaries } from './db/sessions.ts';
import type { Supervisor } from './supervisor.ts';

/**
 * The one way to build the summaries the dashboard consumes.
 *
 * listSessionSummaries reads SQLite, and SQLite knows nothing about parked
 * requests: a PendingRequest lives in memory on the LiveSession, so the row
 * always comes back with pendingRequest: null. Every surface that emits a
 * summary MUST join it back here.
 *
 * This exists as a shared helper because the two surfaces drifted once:
 * GET /api/sessions enriched, the GET /api/stream snapshot did not, so the
 * dashboard — which sources everything from the stream — rendered
 * "Needs you" cards with no approve/deny buttons on every page load and
 * wiped a correct card on every reconnect.
 */
export function summariesWithPending(db: Database, supervisor: Supervisor): SessionSummary[] {
  return listSessionSummaries(db).map((s) => ({
    ...s,
    pendingRequest: supervisor.pendingRequestOf(s.id),
  }));
}
