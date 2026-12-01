import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useSessionStream } from '@/lib/useSessionStream';

class FakeEventSource {
  static last: FakeEventSource | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeEventSource.last = this; }
  close() { this.closed = true; }
  emit(data: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
  }
}

beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); });
afterEach(() => { vi.unstubAllGlobals(); FakeEventSource.last = null; });

describe('useSessionStream', () => {
  it('subscribes to nothing for a chat with no session yet', () => {
    const { result } = renderHook(() => useSessionStream(null));
    expect(FakeEventSource.last).toBeNull();
    expect(result.current.events).toEqual([]);
  });

  it('subscribes to the per-session stream', () => {
    renderHook(() => useSessionStream('s1'));
    expect(FakeEventSource.last!.url).toContain('/api/sessions/s1/stream');
  });

  it('keeps durable events in seq order', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({ seq: 2, ts: 0, type: 'assistant_text', payload: { text: 'b' } });
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'a' } });
    });
    await waitFor(() => {
      expect(result.current.events.map((e) => e.seq)).toEqual([1, 2]);
    });
  });

  it('ignores a duplicate seq so a reconnect cannot double-render', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'a' } });
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'a' } });
    });
    await waitFor(() => expect(result.current.events).toHaveLength(1));
  });

  it('accumulates stream_event deltas into liveText without adding an event', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({
        seq: 0, ts: 0, type: 'stream_event',
        payload: { event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } },
      });
      FakeEventSource.last!.emit({
        seq: 0, ts: 0, type: 'stream_event',
        payload: { event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } },
      });
    });
    await waitFor(() => {
      expect(result.current.liveText).toBe('Hello');
      expect(result.current.events).toHaveLength(0);
    });
  });

  it('clears liveText when the durable assistant message lands', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    act(() => {
      FakeEventSource.last!.emit({
        seq: 0, ts: 0, type: 'stream_event',
        payload: { event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } },
      });
      FakeEventSource.last!.emit({ seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'Hi' } });
    });
    await waitFor(() => expect(result.current.liveText).toBe(''));
  });

  it('ignores a stream_event with no payload instead of throwing', async () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    expect(() => {
      act(() => {
        FakeEventSource.last!.emit({ seq: 0, ts: 0, type: 'stream_event', payload: null });
      });
    }).not.toThrow();
    expect(result.current.liveText).toBe('');
  });

  it('drops a non-JSON frame instead of throwing', () => {
    const { result } = renderHook(() => useSessionStream('s1'));
    expect(() => {
      act(() => {
        FakeEventSource.last!.onmessage?.(new MessageEvent('message', { data: 'not json' }));
      });
    }).not.toThrow();
    expect(result.current.events).toHaveLength(0);
  });

  it('closes the stream on unmount', () => {
    const { unmount } = renderHook(() => useSessionStream('s1'));
    const es = FakeEventSource.last!;
    unmount();
    expect(es.closed).toBe(true);
  });
});
