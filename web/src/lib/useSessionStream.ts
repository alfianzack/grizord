'use client';

import { useEffect, useRef, useState } from 'react';
import type { GridAgentEvent } from '@grid-agent/shared';
import { API_BASE } from './api';
import { getBridge } from './bridge';

/** Pull the text out of an Anthropic content_block_delta, if that is what this is. */
function deltaText(payload: Record<string, unknown>): string {
  if (!payload) return '';
  const event = payload.event as Record<string, unknown> | null | undefined;
  if (!event || event.type !== 'content_block_delta') return '';
  const delta = event.delta as Record<string, unknown> | undefined;
  if (!delta || delta.type !== 'text_delta') return '';
  return typeof delta.text === 'string' ? delta.text : '';
}

/**
 * Durable events arrive with a monotonic seq and are replayed on reconnect.
 * stream_event carries token deltas, is live-only, and its seq is meaningless —
 * so it is accumulated into liveText and never pushed into events.
 */
export function useSessionStream(sessionId: string | null): {
  events: GridAgentEvent[];
  liveText: string;
  connected: boolean;
} {
  const [events, setEvents] = useState<GridAgentEvent[]>([]);
  const [liveText, setLiveText] = useState('');
  const [connected, setConnected] = useState(false);
  const seen = useRef<Set<number>>(new Set());

  useEffect(() => {
    seen.current = new Set();
    setEvents([]);
    setLiveText('');
    // A chat-view chat before its first message has no session to follow.
    if (!sessionId) {
      setConnected(false);
      return;
    }

    const bridge = getBridge();
    if (bridge) {
      setConnected(true);
      return bridge.data.onSessionEvent(sessionId, (raw) => {
        const ev = raw as GridAgentEvent;
        if (ev.type === 'stream_event') {
          const text = deltaText(ev.payload);
          if (text) setLiveText((prev) => prev + text);
          return;
        }
        if (seen.current.has(ev.seq)) return;
        seen.current.add(ev.seq);
        setLiveText('');
        setEvents((prev) => [...prev, ev].sort((a, b) => a.seq - b.seq));
      });
    }

    const es = new EventSource(`${API_BASE}/api/sessions/${sessionId}/stream`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      let ev: GridAgentEvent;
      try {
        ev = JSON.parse(e.data) as GridAgentEvent;
      } catch {
        console.warn('grid-agent: dropping malformed SSE frame', e.data);
        return;
      }

      if (ev.type === 'stream_event') {
        const text = deltaText(ev.payload);
        if (text) setLiveText((prev) => prev + text);
        return;
      }

      if (seen.current.has(ev.seq)) return;
      seen.current.add(ev.seq);
      // The durable message supersedes whatever was being typed.
      setLiveText('');
      setEvents((prev) => [...prev, ev].sort((a, b) => a.seq - b.seq));
    };
    return () => es.close();
  }, [sessionId]);

  return { events, liveText, connected };
}
