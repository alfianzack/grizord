import { describe, it, expect } from 'vitest';
import type { ChatSegment, GridAgentEvent, Session } from '@grid-agent/shared';
import { buildChatItems } from '@/lib/chat-items';

let seq = 0;
const ev = (type: GridAgentEvent['type'], payload: Record<string, unknown>, s?: number): GridAgentEvent =>
  ({ seq: s ?? ++seq, ts: 0, type, payload });
const session = (id: string, startedAt: number): Session => ({
  id, sdkSessionId: null, agentId: 'grid-agent-chat', prompt: '', cwd: '/p', state: 'done',
  currentActivity: null, turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, startedAt,
  endedAt: null, errorText: null, parentSessionId: null, origin: 'new',
});
const seg = (id: string, startedAt: number, events: GridAgentEvent[]): ChatSegment =>
  ({ session: session(id, startedAt), events, resumedFromSdk: null, resumedUpTo: null });

describe('buildChatItems', () => {
  it('orders earlier history, then segments, with a from pill and dividers', () => {
    seq = 0;
    const items = buildChatItems({
      earlier: [ev('user_message', { text: 'old q' }), ev('assistant_text', { text: 'old a' })],
      earlierSource: 'terminal', earlierAt: 5,
      segments: [
        seg('a', 100, [ev('user_message', { text: 'q1' }, 1)]),
        seg('b', 200, [ev('user_message', { text: 'q2' }, 1), ev('assistant_text', { text: 'a2' }, 2)]),
      ],
      liveEvents: [],
    });
    expect(items.map((i) => i.kind)).toEqual(['from', 'user', 'assistant', 'divider', 'user', 'divider', 'user', 'assistant']);
    expect(items[0]).toMatchObject({ source: 'terminal', at: 5 });
    expect(items[3]).toMatchObject({ at: 100 });
    expect(items[5]).toMatchObject({ at: 200 });
  });

  it('puts no divider before the first segment when there is no earlier history', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null,
      segments: [seg('a', 1, [ev('user_message', { text: 'hi' }, 1)])], liveEvents: [],
    });
    expect(items.map((i) => i.kind)).toEqual(['user']);
  });

  it('merges live events into the last segment without duplicates', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null,
      segments: [seg('a', 1, [ev('user_message', { text: 'hi' }, 1)])],
      liveEvents: [ev('user_message', { text: 'hi' }, 1), ev('assistant_text', { text: 'yo' }, 2)],
    });
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant']);
  });

  it('starts a new divided section when the live session is newer than the stored ones', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null,
      segments: [seg('a', 1, [ev('user_message', { text: 'old' }, 1)])],
      liveSessionId: 'b', liveStartedAt: 50,
      liveEvents: [ev('user_message', { text: 'new' }, 1)],
    });
    expect(items.map((i) => i.kind)).toEqual(['user', 'divider', 'user']);
    expect(items[1]).toMatchObject({ at: 50 });
    expect((items[2] as { text: string }).text).toBe('new');
  });

  it('divides a just-resumed earlier chat from its new live turns', () => {
    const items = buildChatItems({
      earlier: [ev('user_message', { text: 'old' }, 1)], earlierSource: null, earlierAt: null,
      segments: [], liveSessionId: 'n', liveStartedAt: 9,
      liveEvents: [ev('user_message', { text: 'new' }, 1)],
    });
    expect(items.map((i) => i.kind)).toEqual(['from', 'user', 'divider', 'user']);
  });

  it('shows live events alone when there are no stored segments yet', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null, segments: [],
      liveEvents: [ev('user_message', { text: 'hi' }, 1)],
    });
    expect(items.map((i) => i.kind)).toEqual(['user']);
  });

  it('pairs a tool result with its tool use', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null,
      segments: [seg('a', 1, [
        ev('tool_use', { toolUseId: 't1', toolName: 'Read', input: { file_path: 'x' } }, 1),
        ev('tool_use', { toolUseId: 't2', toolName: 'Bash', input: { command: 'ls' } }, 2),
        ev('tool_result', { toolUseId: 't1', isError: false, content: 'body' }, 3),
      ])],
      liveEvents: [],
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'tool', toolName: 'Read', result: { isError: false, content: 'body' } });
    expect(items[1]).toMatchObject({ kind: 'tool', toolName: 'Bash', result: null });
  });

  it('describes resolved permissions, including allow always and deny reasons', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null,
      segments: [seg('a', 1, [
        ev('permission_resolved', { toolName: 'Bash', decision: 'allow', always: false }, 1),
        ev('permission_resolved', { toolName: 'Edit', decision: 'allow', always: true }, 2),
        ev('permission_resolved', { toolName: 'Bash', decision: 'deny', message: 'no' }, 3),
      ])],
      liveEvents: [],
    });
    expect(items.map((i) => (i as { text: string }).text)).toEqual([
      'Allowed Bash', 'Allowed Edit always', 'Denied Bash — no',
    ]);
  });

  it('ignores turn results, stream events, requests and plain state events; shows errors', () => {
    const items = buildChatItems({
      earlier: null, earlierSource: null, earlierAt: null,
      segments: [seg('a', 1, [
        ev('state', { subtype: 'init' }, 1),
        ev('permission_request', { requestId: 'r' }, 2),
        ev('turn_result', { subtype: 'success' }, 3),
        ev('error', { reason: 'boom' }, 4),
        ev('state', { state: 'error', errorText: 'died' }, 5),
      ])],
      liveEvents: [],
    });
    expect(items.map((i) => [i.kind, (i as { text?: string }).text])).toEqual([['error', 'boom'], ['error', 'died']]);
  });
});
