import { describe, it, expect } from 'vitest';
import { PushQueue } from '../src/push-queue.ts';

async function take<T>(it: AsyncIterable<T>, n: number): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) {
    out.push(v);
    if (out.length === n) break;
  }
  return out;
}

describe('PushQueue', () => {
  it('yields items pushed before iteration starts', async () => {
    const q = new PushQueue<number>();
    q.push(1);
    q.push(2);
    expect(await take(q, 2)).toEqual([1, 2]);
  });

  it('yields an item pushed while a consumer is waiting', async () => {
    const q = new PushQueue<number>();
    const pending = take(q, 1);
    setTimeout(() => q.push(42), 10);
    expect(await pending).toEqual([42]);
  });

  it('ends iteration when closed', async () => {
    const q = new PushQueue<number>();
    q.push(1);
    q.close();
    const seen: number[] = [];
    for await (const v of q) seen.push(v);
    expect(seen).toEqual([1]);
    expect(q.closed).toBe(true);
  });

  it('ends a waiting consumer when closed', async () => {
    const q = new PushQueue<number>();
    const seen: number[] = [];
    const run = (async () => {
      for await (const v of q) seen.push(v);
    })();
    setTimeout(() => q.close(), 10);
    await run;
    expect(seen).toEqual([]);
  });

  it('ignores pushes after close', async () => {
    const q = new PushQueue<number>();
    q.close();
    q.push(1);
    const seen: number[] = [];
    for await (const v of q) seen.push(v);
    expect(seen).toEqual([]);
  });
});
