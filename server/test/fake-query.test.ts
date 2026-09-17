import { describe, it, expect } from 'vitest';
import { makeFakeQueryFn } from './fake-query.ts';
import { PushQueue } from '../src/push-queue.ts';

describe('FakeQuery', () => {
  it('records the options it was constructed with', () => {
    const { queryFn, instances } = makeFakeQueryFn();
    queryFn({ prompt: new PushQueue(), options: { model: 'claude-opus-5' } });
    expect(instances[0].options.model).toBe('claude-opus-5');
  });

  it('yields emitted messages to a consumer', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const handle = queryFn({ prompt: new PushQueue(), options: {} });
    const seen: unknown[] = [];
    const run = (async () => {
      for await (const m of handle) seen.push(m);
    })();
    instances[0].emit({ type: 'assistant' });
    instances[0].end();
    await run;
    expect(seen).toEqual([{ type: 'assistant' }]);
  });

  it('records interrupt calls', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const handle = queryFn({ prompt: new PushQueue(), options: {} });
    await handle.interrupt();
    expect(instances[0].interrupted).toBe(true);
  });

  it('records messages pushed into the prompt queue', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const prompt = new PushQueue<unknown>();
    queryFn({ prompt, options: {} });
    prompt.push({ hello: 'world' });
    await new Promise((r) => setTimeout(r, 5));
    expect(instances[0].sentMessages).toEqual([{ hello: 'world' }]);
  });

  it('throws the stored error at the consumer after fail()', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const handle = queryFn({ prompt: new PushQueue(), options: {} });
    const seen: unknown[] = [];
    const run = (async () => {
      for await (const m of handle) seen.push(m);
    })();
    instances[0].emit({ type: 'assistant' });
    instances[0].fail(new Error('stream broke'));
    await expect(run).rejects.toThrow('stream broke');
    expect(seen).toEqual([{ type: 'assistant' }]);
  });

  it('ends the output stream so a consumer loop terminates after interrupt()', async () => {
    const { queryFn, instances } = makeFakeQueryFn();
    const handle = queryFn({ prompt: new PushQueue(), options: {} });
    const seen: unknown[] = [];
    const run = (async () => {
      for await (const m of handle) seen.push(m);
    })();
    await handle.interrupt();
    await run;
    expect(instances[0].interrupted).toBe(true);
    expect(seen).toEqual([]);
  });
});
