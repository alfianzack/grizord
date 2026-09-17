import { query } from '@anthropic-ai/claude-agent-sdk';

export interface QueryHandle extends AsyncIterable<unknown> {
  interrupt(): Promise<void>;
}

export type QueryFn = (args: {
  prompt: AsyncIterable<unknown>;
  options: Record<string, unknown>;
}) => QueryHandle;

export const realQuery: QueryFn = (args) =>
  query(args as Parameters<typeof query>[0]) as unknown as QueryHandle;
