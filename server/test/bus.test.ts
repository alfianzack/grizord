import { describe, it, expect, vi } from 'vitest';
import { Bus } from '../src/bus.ts';
import type { GridAgentEvent, SessionSummary } from '@grid-agent/shared';

const event: GridAgentEvent = { seq: 1, ts: 0, type: 'assistant_text', payload: { text: 'hi' } };

describe('Bus', () => {
  it('delivers events only to subscribers of that session', () => {
    const bus = new Bus();
    const a = vi.fn();
    const b = vi.fn();
    bus.onEvent('s1', a);
    bus.onEvent('s2', b);
    bus.publishEvent('s1', event);
    expect(a).toHaveBeenCalledWith(event);
    expect(b).not.toHaveBeenCalled();
  });

  it('stops delivering after unsubscribe', () => {
    const bus = new Bus();
    const fn = vi.fn();
    const off = bus.onEvent('s1', fn);
    off();
    bus.publishEvent('s1', event);
    expect(fn).not.toHaveBeenCalled();
  });

  it('broadcasts summaries to every subscriber', () => {
    const bus = new Bus();
    const a = vi.fn();
    const b = vi.fn();
    bus.onSummary(a);
    bus.onSummary(b);
    const summary = { id: 's1' } as SessionSummary;
    bus.publishSummary(summary);
    expect(a).toHaveBeenCalledWith(summary);
    expect(b).toHaveBeenCalledWith(summary);
  });

  it('does not throw when a subscriber throws', () => {
    const bus = new Bus();
    bus.onEvent('s1', () => { throw new Error('boom'); });
    const ok = vi.fn();
    bus.onEvent('s1', ok);
    expect(() => bus.publishEvent('s1', event)).not.toThrow();
    expect(ok).toHaveBeenCalled();
  });
});
