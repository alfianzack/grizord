import type { GridAgentEvent, SessionSummary } from '@grid-agent/shared';

type EventFn = (e: GridAgentEvent) => void;
type SummaryFn = (s: SessionSummary) => void;

export class Bus {
  #events = new Map<string, Set<EventFn>>();
  #summaries = new Set<SummaryFn>();

  onEvent(sessionId: string, fn: EventFn): () => void {
    let set = this.#events.get(sessionId);
    if (!set) {
      set = new Set();
      this.#events.set(sessionId, set);
    }
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.#events.delete(sessionId);
    };
  }

  onSummary(fn: SummaryFn): () => void {
    this.#summaries.add(fn);
    return () => { this.#summaries.delete(fn); };
  }

  publishEvent(sessionId: string, event: GridAgentEvent): void {
    for (const fn of this.#events.get(sessionId) ?? []) {
      try { fn(event); } catch { /* a bad subscriber must not break the session */ }
    }
  }

  publishSummary(summary: SessionSummary): void {
    for (const fn of this.#summaries) {
      try { fn(summary); } catch { /* as above */ }
    }
  }
}
