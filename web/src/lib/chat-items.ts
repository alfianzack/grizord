import type { ChatSegment, EarlierSource, GridAgentEvent } from '@grid-agent/shared';

/** One thing the chat view draws, in order. */
export type ChatItem =
  | { kind: 'from'; key: string; source: EarlierSource; at: number | null }
  | { kind: 'divider'; key: string; at: number }
  | { kind: 'user'; key: string; text: string }
  | { kind: 'assistant'; key: string; text: string }
  | {
    kind: 'tool'; key: string; toolName: string; input: Record<string, unknown>;
    result: { isError: boolean; content: unknown } | null;
  }
  | { kind: 'resolved'; key: string; text: string }
  | { kind: 'error'; key: string; text: string };

function itemsOf(events: GridAgentEvent[], prefix: string): ChatItem[] {
  const out: ChatItem[] = [];
  const toolIndex = new Map<string, number>();
  for (const e of events) {
    const key = `${prefix}:${e.seq}`;
    const p = e.payload;
    switch (e.type) {
      case 'user_message':
        out.push({ kind: 'user', key, text: String(p.text ?? '') });
        break;
      case 'assistant_text':
        out.push({ kind: 'assistant', key, text: String(p.text ?? '') });
        break;
      case 'tool_use':
        toolIndex.set(String(p.toolUseId), out.length);
        out.push({
          kind: 'tool', key, toolName: String(p.toolName ?? ''),
          input: (p.input ?? {}) as Record<string, unknown>, result: null,
        });
        break;
      case 'tool_result': {
        const at = toolIndex.get(String(p.toolUseId));
        const item = at === undefined ? undefined : out[at];
        if (item?.kind === 'tool') {
          out[at!] = { ...item, result: { isError: p.isError === true, content: p.content ?? null } };
        }
        break;
      }
      case 'permission_resolved': {
        const tool = String(p.toolName ?? 'tool');
        const text = p.decision === 'deny'
          ? `Denied ${tool}${p.message ? ` — ${String(p.message)}` : ''}`
          : `Allowed ${tool}${p.always === true ? ' always' : ''}`;
        out.push({ kind: 'resolved', key, text });
        break;
      }
      case 'error':
        out.push({ kind: 'error', key, text: String(p.reason ?? 'error') });
        break;
      case 'state':
        if (p.state === 'error') {
          out.push({ kind: 'error', key, text: String(p.errorText ?? 'session failed') });
        }
        break;
      default:
        break;
    }
  }
  return out;
}

/** Stored events plus whatever the live stream has added since, by seq. */
function merged(stored: GridAgentEvent[], live: GridAgentEvent[]): GridAgentEvent[] {
  const bySeq = new Map<number, GridAgentEvent>();
  for (const e of stored) bySeq.set(e.seq, e);
  for (const e of live) if (e.seq > 0 && !bySeq.has(e.seq)) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * The chat view's model: an earlier Claude Code session's history (if this chat
 * continues one), then each session row of the chat, with a "resumed" divider
 * wherever the conversation was picked back up.
 */
export function buildChatItems(args: {
  earlier: GridAgentEvent[] | null;
  earlierSource: EarlierSource;
  earlierAt: number | null;
  segments: ChatSegment[];
  liveEvents: GridAgentEvent[];
  /**
   * The session the live events belong to. When it is not the last stored
   * segment (the chat was just continued and its history not yet reloaded),
   * the live events get a section of their own instead of joining the old one.
   */
  liveSessionId?: string | null;
  liveStartedAt?: number;
}): ChatItem[] {
  const { earlier, earlierSource, earlierAt, segments, liveEvents, liveSessionId, liveStartedAt } = args;
  const out: ChatItem[] = [];
  const hasEarlier = !!earlier && earlier.length > 0;
  if (hasEarlier) {
    out.push({ kind: 'from', key: 'from', source: earlierSource, at: earlierAt });
    out.push(...itemsOf(earlier!, 'earlier'));
  }
  if (segments.length === 0) {
    if (hasEarlier && liveEvents.length > 0) {
      out.push({ kind: 'divider', key: `divider:${liveSessionId ?? 'live'}`, at: liveStartedAt ?? Date.now() });
    }
    out.push(...itemsOf(liveEvents, liveSessionId ?? 'live'));
    return out;
  }
  const lastId = segments[segments.length - 1].session.id;
  const separateLive = !!liveSessionId && liveSessionId !== lastId;
  segments.forEach((seg, i) => {
    if (i > 0 || hasEarlier) {
      out.push({ kind: 'divider', key: `divider:${seg.session.id}`, at: seg.session.startedAt });
    }
    const last = i === segments.length - 1 && !separateLive;
    out.push(...itemsOf(last ? merged(seg.events, liveEvents) : seg.events, seg.session.id));
  });
  if (separateLive && liveEvents.length > 0) {
    out.push({ kind: 'divider', key: `divider:${liveSessionId}`, at: liveStartedAt ?? Date.now() });
    out.push(...itemsOf(liveEvents, liveSessionId!));
  }
  return out;
}
