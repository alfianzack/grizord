'use client';

import type { GridAgentEvent } from '@grid-agent/shared';
import { ToolCallCard } from './ToolCallCard';

export function Transcript({ events, liveText }: { events: GridAgentEvent[]; liveText: string }) {
  const resultFor = new Map<string, GridAgentEvent>();
  for (const e of events) {
    if (e.type === 'tool_result') resultFor.set(String(e.payload.toolUseId), e);
  }

  return (
    <div className="space-y-3">
      {events.map((e) => {
        switch (e.type) {
          case 'assistant_text':
            return (
              <p key={e.seq} className="whitespace-pre-wrap text-sm leading-relaxed">
                {String(e.payload.text)}
              </p>
            );

          case 'tool_use':
            return (
              <ToolCallCard
                key={e.seq}
                use={e}
                result={resultFor.get(String(e.payload.toolUseId))}
              />
            );

          case 'permission_request':
          case 'question_request':
            // The live card is rendered by the page from pendingRequest; once
            // resolved the *_resolved entry below is the durable record.
            return null;

          case 'permission_resolved': {
            const denied = e.payload.decision === 'deny';
            return (
              <p key={e.seq} className="text-xs text-[var(--color-muted)]">
                {String(e.payload.toolName)}{' '}
                <span style={{ color: denied ? 'var(--color-err)' : 'var(--color-run)' }}>
                  {denied ? 'denied' : 'approved'}
                </span>
                {denied && e.payload.message ? ` — ${String(e.payload.message)}` : ''}
              </p>
            );
          }

          case 'question_resolved':
            return (
              <p key={e.seq} className="text-xs text-[var(--color-muted)]">
                answered: {JSON.stringify(e.payload.answers)}
              </p>
            );

          case 'error':
            return (
              <p key={e.seq} className="text-sm text-[var(--color-err)]">
                {String(e.payload.reason ?? 'error')}
              </p>
            );

          case 'state':
            return e.payload.state === 'error' ? (
              <p key={e.seq} className="text-sm text-[var(--color-err)]">
                {String(e.payload.errorText ?? 'session failed')}
              </p>
            ) : null;

          default:
            return null;
        }
      })}

      {liveText && (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--color-muted)]">
          {liveText}
        </p>
      )}
    </div>
  );
}
