import { describe, it, expect } from 'vitest';
import type { SessionState } from '@grid-agent/shared';

describe('shared types', () => {
  it('exposes the documented session states', () => {
    const states: SessionState[] = [
      'starting',
      'running',
      'awaiting_permission',
      'awaiting_input',
      'stopping',
      'done',
      'error',
    ];
    expect(states).toHaveLength(7);
  });
});
