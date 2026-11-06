import type { GridAgentEventType } from '@grid-agent/shared';

export interface SessionPatch {
  sdkSessionId?: string;
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface NormalizedEvent {
  type: GridAgentEventType;
  payload: Record<string, unknown>;
  activity?: string | null;
  patch?: SessionPatch;
  /**
   * Publish to the live per-session stream but never write an event row.
   * Partial messages are ruinous for a SQLite table and valuable for watching
   * output appear, so they are live-only (spec: Event model and transport).
   */
  ephemeral?: boolean;
}

/** A one-line human description of a tool call, for the dashboard's activity column. */
export function describeTool(toolName: string, input: Record<string, unknown>): string {
  const detail =
    (typeof input.command === 'string' && input.command) ||
    (typeof input.file_path === 'string' && input.file_path) ||
    (typeof input.pattern === 'string' && input.pattern) ||
    '';
  return detail ? `${toolName}: ${detail}` : toolName;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

export function normalize(msg: unknown): NormalizedEvent[] {
  const m = asRecord(msg);

  if (m.type === 'system' && m.subtype === 'init') {
    return [{
      type: 'state',
      payload: { subtype: 'init' },
      patch: { sdkSessionId: String(m.session_id ?? '') },
    }];
  }

  if (m.type === 'assistant') {
    const content = asRecord(m.message).content;
    if (!Array.isArray(content)) return [];
    const out: NormalizedEvent[] = [];
    for (const raw of content) {
      const block = asRecord(raw);
      if (block.type === 'text') {
        out.push({ type: 'assistant_text', payload: { text: String(block.text ?? '') } });
      } else if (block.type === 'tool_use') {
        const toolName = String(block.name ?? '');
        const input = asRecord(block.input);
        out.push({
          type: 'tool_use',
          payload: { toolUseId: String(block.id ?? ''), toolName, input },
          activity: describeTool(toolName, input),
        });
      }
    }
    return out;
  }

  if (m.type === 'user') {
    const content = asRecord(m.message).content;
    if (!Array.isArray(content)) return [];
    return content
      .map(asRecord)
      .filter((b) => b.type === 'tool_result')
      .map((b) => ({
        type: 'tool_result' as const,
        payload: {
          toolUseId: String(b.tool_use_id ?? ''),
          isError: b.is_error === true,
          content: b.content ?? null,
        },
      }));
  }

  if (m.type === 'result') {
    const usage = asRecord(m.usage);
    const patch: SessionPatch = {};
    if (typeof m.num_turns === 'number') patch.turns = m.num_turns;
    if (typeof m.total_cost_usd === 'number') patch.costUsd = m.total_cost_usd;
    if (typeof usage.input_tokens === 'number') patch.inputTokens = usage.input_tokens;
    if (typeof usage.output_tokens === 'number') patch.outputTokens = usage.output_tokens;
    return [{
      type: 'turn_result',
      payload: { subtype: String(m.subtype ?? ''), result: m.result ?? null },
      activity: null,
      patch,
    }];
  }

  if (m.type === 'stream_event') {
    return [{
      type: 'stream_event',
      payload: { event: m.event ?? null, parentToolUseId: m.parent_tool_use_id ?? null },
      ephemeral: true,
    }];
  }

  // Anything the SDK adds later is ignored rather than guessed at.
  return [];
}
