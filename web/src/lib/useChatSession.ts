'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatSegment, GridAgentEvent, PendingRequest, SessionSummary } from '@grid-agent/shared';
import { api, ApiError } from './api';
import { useSessionStream } from './useSessionStream';
import { buildChatItems, type ChatItem } from './chat-items';
import type { Chat } from './workspace';

const WORKING = new Set(['starting', 'running', 'awaiting_permission']);

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Everything one chat-view chat needs: its history (the chat's own sessions,
 * plus an earlier Claude Code session it continues), the live stream, the
 * request waiting on the operator, and the controls.
 *
 * The waiting request comes from the session summary — the summaries stream is
 * the transport that carries it, and the per-session stream never does.
 */
export function useChatSession({ projectId, chat, summary, onSession }: {
  projectId: string;
  chat: Chat;
  /** The summary of chat.sessionId, from the dashboard stream; null when unknown. */
  summary: SessionSummary | null;
  /** The chat got a new session (first send, or a continuation). */
  onSession: (sessionId: string) => void;
}) {
  const sessionId = chat.sessionId ?? null;
  const [segments, setSegments] = useState<ChatSegment[]>([]);
  const [earlier, setEarlier] = useState<GridAgentEvent[] | null>(null);
  const [historyMissing, setHistoryMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const { events: liveEvents, liveText } = useSessionStream(sessionId);

  // The external session whose history comes first: one this chat is about to
  // resume, or one its first session resumed.
  const earlierId = chat.resumeSdkSessionId ?? segments[0]?.resumedFromSdk ?? null;
  /** The session whose history `segments` holds, so a stale one is never read as current. */
  const [segmentsFor, setSegmentsFor] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!sessionId) {
      setSegments([]);
      setSegmentsFor(null);
      return;
    }
    api.chatHistory(sessionId)
      .then((segs) => {
        if (cancelled) return;
        setSegments(segs);
        setSegmentsFor(sessionId);
      })
      .catch((e: unknown) => { if (!cancelled) setError(messageOf(e)); });
    return () => { cancelled = true; };
  }, [sessionId]);

  // Resuming keeps the same Claude Code session, so its file also holds this
  // chat's own turns: draw it only up to where the chat picked it up. Wait for
  // the chat's own history first, so that cut-off is known.
  const historyReady = !sessionId || segmentsFor === sessionId;
  const upTo = historyReady ? segments[0]?.resumedUpTo ?? null : null;

  useEffect(() => {
    let cancelled = false;
    if (!earlierId) {
      setEarlier(null);
      setHistoryMissing(false);
      return;
    }
    // Keep what is on screen until the right history arrives: no flicker.
    if (!historyReady) return;
    api.earlierHistory(projectId, earlierId, upTo)
      .then((evs) => {
        if (cancelled) return;
        setEarlier(evs);
        setHistoryMissing(evs.length === 0);
      })
      .catch(() => { if (!cancelled) setHistoryMissing(true); });
    return () => { cancelled = true; };
  }, [projectId, earlierId, upTo, historyReady]);

  const mine = summary && summary.id === sessionId ? summary : null;
  const live = !!mine && mine.endedAt === null;
  const pending: PendingRequest | null = mine?.pendingRequest ?? null;
  const working = live && WORKING.has(mine!.state);

  const items: ChatItem[] = useMemo(() => buildChatItems({
    earlier,
    earlierSource: chat.earlierSource ?? null,
    earlierAt: null,
    segments,
    liveEvents,
    liveSessionId: sessionId,
    liveStartedAt: mine?.startedAt,
  }), [earlier, chat.earlierSource, segments, liveEvents, sessionId, mine?.startedAt]);

  const continueChat = useCallback(async (text: string) => {
    const session = await api.startChatSession(projectId, sessionId
      ? { prompt: text, parentSessionId: sessionId }
      : chat.resumeSdkSessionId
        ? { prompt: text, resumeSdkSessionId: chat.resumeSdkSessionId }
        : { prompt: text });
    onSession(session.id);
  }, [projectId, sessionId, chat.resumeSdkSessionId, onSession]);

  /** True when the message went; false keeps the text in the box. */
  const send = useCallback(async (text: string): Promise<boolean> => {
    if (inFlight.current || !text.trim()) return false;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      if (live && sessionId) {
        try {
          await api.say(sessionId, text);
          return true;
        } catch (e) {
          // Ended between the summary and now: carry on in a new session.
          if (!(e instanceof ApiError && e.status === 409)) throw e;
        }
      }
      await continueChat(text);
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [live, sessionId, continueChat]);

  const stop = useCallback(() => {
    if (!sessionId) return;
    void api.interrupt(sessionId).catch((e: unknown) => setError(messageOf(e)));
  }, [sessionId]);

  const guard = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { setError(messageOf(e)); } finally { setBusy(false); }
  }, []);

  const decide = useCallback((
    requestId: string, decision: 'allow' | 'deny', message: string | undefined, always: boolean,
  ) => {
    if (sessionId) void guard(() => api.decidePermission(sessionId, requestId, decision, message, always));
  }, [sessionId, guard]);

  const answer = useCallback((requestId: string, answers: Record<string, string>) => {
    if (sessionId) void guard(() => api.answerQuestion(sessionId, requestId, answers));
  }, [sessionId, guard]);

  return {
    items, liveText: live ? liveText : '', pending, working, sending, busy, error, historyMissing,
    send, stop, decide, answer,
  };
}
