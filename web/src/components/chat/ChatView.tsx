'use client';

import { useEffect, useRef } from 'react';
import type { SessionSummary } from '@grid-agent/shared';
import type { Chat } from '@/lib/workspace';
import { useChatSession } from '@/lib/useChatSession';
import { ChatTranscript } from './ChatTranscript';
import { ChatComposer } from './ChatComposer';

/** How close to the bottom still counts as "following along". */
const STICK_PX = 80;

/** A chat-view chat: the conversation, and the prompt box docked under it. */
export function ChatView({ projectId, chat, summary, inTerminal, onSession, onGoToTerminal }: {
  projectId: string;
  chat: Chat;
  summary: SessionSummary | null;
  /** The earlier session this chat would resume may still be open in a terminal tile. */
  inTerminal: boolean;
  onSession: (sessionId: string) => void;
  onGoToTerminal: () => void;
}) {
  const c = useChatSession({ projectId, chat, summary, onSession });
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Follow new content while the reader is at the bottom; leave them be once
  // they have scrolled up to read.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [c.items, c.liveText, c.pending]);

  const empty = c.items.length === 0 && !c.liveText && !c.pending;

  return (
    <div className="flex h-full flex-col">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
        }}
        className="min-h-0 flex-1 overflow-y-auto py-5"
      >
        {c.historyMissing && (
          <p className="mx-auto mb-3 max-w-[640px] px-5 text-sm text-[var(--color-muted)]">
            This chat&apos;s history could not be found.
          </p>
        )}
        {empty && !c.historyMissing ? (
          <p className="mt-[20vh] text-center text-2xl text-[var(--color-text)]" style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}>
            <span className="text-[var(--color-accent)]">✻</span> What should we work on?
          </p>
        ) : (
          <ChatTranscript
            items={c.items}
            liveText={c.liveText}
            pending={c.pending}
            busy={c.busy}
            onDecide={c.decide}
            onAnswer={c.answer}
          />
        )}
      </div>
      <div className="shrink-0 space-y-2 pb-3 pt-2">
        {c.error && (
          <p className="mx-auto max-w-[600px] text-sm text-[var(--color-err)]">{c.error}</p>
        )}
        <ChatComposer
          busy={c.sending}
          working={c.working}
          disabledReason={inTerminal ? (
            <div className="flex items-center justify-between gap-3">
              <span>This chat is open in a terminal.</span>
              <button
                type="button"
                onClick={onGoToTerminal}
                className="rounded-lg bg-[var(--color-accent)] px-3 py-1 text-xs font-semibold text-black"
              >
                Go to terminal
              </button>
            </div>
          ) : undefined}
          onSend={c.send}
          onStop={c.stop}
        />
      </div>
    </div>
  );
}
