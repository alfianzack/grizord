import { describe, it, expect } from 'vitest';
import { normalize } from '../src/normalize.ts';

describe('normalize', () => {
  it('captures the sdk session id from the init system message', () => {
    const out = normalize({ type: 'system', subtype: 'init', session_id: 'sdk-123' });
    expect(out[0].patch?.sdkSessionId).toBe('sdk-123');
  });

  it('extracts assistant text', () => {
    const out = normalize({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Running the suite.' }] },
    });
    expect(out).toHaveLength(1);
    expect(out[0].type).toBe('assistant_text');
    expect(out[0].payload.text).toBe('Running the suite.');
  });

  it('extracts a tool_use block and describes the activity', () => {
    const out = normalize({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'npm test' } },
        ],
      },
    });
    expect(out[0].type).toBe('tool_use');
    expect(out[0].payload).toMatchObject({ toolUseId: 'tu_1', toolName: 'Bash' });
    expect(out[0].activity).toBe('Bash: npm test');
  });

  it('emits one event per content block', () => {
    const out = normalize({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'ok' },
          { type: 'tool_use', id: 'tu_2', name: 'Read', input: { file_path: '/a/b.ts' } },
        ],
      },
    });
    expect(out.map((e) => e.type)).toEqual(['assistant_text', 'tool_use']);
    expect(out[1].activity).toBe('Read: /a/b.ts');
  });

  it('extracts tool results from a user message', () => {
    const out = normalize({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu_1', content: 'FAIL', is_error: true },
        ],
      },
    });
    expect(out[0].type).toBe('tool_result');
    expect(out[0].payload).toMatchObject({ toolUseId: 'tu_1', isError: true });
  });

  it('records usage and cost from a result message', () => {
    const out = normalize({
      type: 'result',
      subtype: 'success',
      num_turns: 4,
      total_cost_usd: 0.42,
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    expect(out[0].type).toBe('turn_result');
    expect(out[0].patch).toMatchObject({
      turns: 4, costUsd: 0.42, inputTokens: 100, outputTokens: 50,
    });
  });

  it('marks partial message events ephemeral: streamed live, never persisted', () => {
    const out = normalize({ type: 'stream_event', event: { type: 'content_block_delta' } });
    expect(out).toHaveLength(1);
    expect(out[0].type).toBe('stream_event');
    expect(out[0].ephemeral).toBe(true);
    expect(out[0].payload.event).toEqual({ type: 'content_block_delta' });
    expect(out[0].patch).toBeUndefined();
  });

  it('ignores unknown message types rather than throwing', () => {
    expect(normalize({ type: 'something_new_in_a_future_sdk' })).toEqual([]);
  });
});
