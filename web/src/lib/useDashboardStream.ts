'use client';

import { useEffect, useState } from 'react';
import type { SessionSummary } from '@rowan/shared';
import { API_BASE } from './api';

export function applySummary(
  prev: Map<string, SessionSummary>, s: SessionSummary,
): Map<string, SessionSummary> {
  const next = new Map(prev);
  next.set(s.id, s);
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
    const es = new EventSource(`${API_BASE}/api/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const s = JSON.parse(e.data) as SessionSummary;
      setById((prev) => applySummary(prev, s));
    };
    return () => es.close();
  }, []);

  return { summaries: [...byId.values()], connected };
}
