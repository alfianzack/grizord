import { PushQueue } from '../src/push-queue.ts';
import type { QueryFn, QueryHandle } from '../src/sdk.ts';

export class FakeQuery implements QueryHandle {
  readonly options: Record<string, unknown>;
  readonly sentMessages: unknown[] = [];
  /**
   * Ordered log of actions this fake performed, so tests can assert
   * sequencing (e.g. that a parked permission was settled before
   * interrupt() ran) rather than only final state.
   */
  readonly actions: string[] = [];
  interrupted = false;
  /**
   * stop() relies on interrupt() ending the query. In streaming-input mode the
   * real SDK only stops the current turn and keeps reading input; tests of the
   * turn-only interrupt set this to false to model that.
   */
  endOnInterrupt = true;
  #out = new PushQueue<unknown>();
  #error: Error | null = null;

  constructor(prompt: AsyncIterable<unknown>, options: Record<string, unknown>) {
    this.options = options;
    void (async () => {
      for await (const m of prompt) this.sentMessages.push(m);
    })();
  }

  /** Simulate the SDK emitting a message to the consumer loop. */
  emit(msg: unknown): void {
    this.#out.push(msg);
  }

  /** Simulate the SDK's stream ending. */
  end(): void {
    this.#out.close();
  }

  /**
   * Simulate the SDK stream erroring mid-session. PushQueue has no error
   * channel, so we close it as usual and have the iterator we hand out
   * throw once the buffered messages (if any) are drained.
   */
  fail(err: Error): void {
    this.#error = err;
    this.#out.close();
  }

  async interrupt(): Promise<void> {
    // A real interrupt() round-trips to the SDK/process, so it never settles
    // synchronously. Keeping a microtask hop here matters for tests: it lets
    // an already-scheduled settle (e.g. a parked permission being denied)
    // land in `actions` before this call's own entry does, so ordering bugs
    // in the caller are actually observable instead of masked by a
    // same-tick race.
    await Promise.resolve();
    this.actions.push('interrupt');
    this.interrupted = true;
    // stop() closes the input right after interrupting, which ends the real
    // query; mirror that so consume loops in tests don't hang.
    if (this.endOnInterrupt) this.end();
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    const inner = this.#out[Symbol.asyncIterator]();
    return {
      next: async (): Promise<IteratorResult<unknown>> => {
        const result = await inner.next();
        if (result.done && this.#error) {
          throw this.#error;
        }
        return result;
      },
    };
  }
}

export function makeFakeQueryFn(): { queryFn: QueryFn; instances: FakeQuery[] } {
  const instances: FakeQuery[] = [];
  const queryFn: QueryFn = ({ prompt, options }) => {
    const q = new FakeQuery(prompt, options);
    instances.push(q);
    return q;
  };
  return { queryFn, instances };
}
