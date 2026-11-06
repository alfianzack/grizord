'use client';

import { useEffect, useState } from 'react';
import type { SessionSummary } from '@grid-agent/shared';
import { API_BASE, api } from './api';
import { getBridge } from './bridge';

export function applySummary(
  prev: Map<string, SessionSummary>, s: SessionSummary,
): Map<string, SessionSummary> {
  const next = new Map(prev);
  next.set(s.id, s);
  return next;
}

/**
 * Fills in only the sessions the stream has not spoken about yet. The stream
 * is the live source of truth, so a seed that lands after a pushed update
 * must never overwrite it.
 */
export function seedSummaries(
  prev: Map<string, SessionSummary>, list: SessionSummary[],
): Map<string, SessionSummary> {
  const next = new Map(prev);
  for (const s of list) if (!next.has(s.id)) next.set(s.id, s);
  return next;
}

/**
 * The backend pushes a SessionSummary whenever a session changes. It never
 * pushes on a timer, so elapsed time is computed client-side from startedAt.
 */
export function useDashboardStream(): {
  summaries: SessionSummary[];
  connected: boolean;
} {
  const [byId, setById] = useState<Map<string, SessionSummary>>(new Map());
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const bridge = getBridge();
    if (bridge) {
      // Desktop: the supervisor is in this process. main sends a snapshot first,
      // then live updates — the same contract the SSE endpoint had.
      setConnected(true);
      return bridge.data.onSummary((s: unknown) => {
        setById((prev) => applySummary(prev, s as SessionSummary));
      });
    }

    const es = new EventSource(`${API_BASE}/api/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const s = JSON.parse(e.data) as SessionSummary;
      setById((prev) => applySummary(prev, s));
    };
    return () => es.close();
  }, []);

  // Defence in depth for the parked-on-load case: GET /api/sessions serves the
  // same enriched summaries as the stream snapshot, so if the snapshot ever
  // regressed to bare SQLite rows the dashboard would still get its buttons.
  useEffect(() => {
    let cancelled = false;
    api.listSessions()
      .then((list) => { if (!cancelled) setById((prev) => seedSummaries(prev, list)); })
      .catch(() => { /* the stream is the primary source; a failed seed is not fatal */ });
    return () => { cancelled = true; };
  }, []);

  return { summaries: [...byId.values()], connected };
}
