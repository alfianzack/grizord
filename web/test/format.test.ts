import { describe, it, expect } from 'vitest';
import { formatElapsed, formatCost, stateLabel, stateGroup, relativeAge } from '@/lib/format';

describe('formatElapsed', () => {
  it('renders mm:ss under an hour', () => {
    expect(formatElapsed(0, 158_000)).toBe('02:38');
  });
  it('renders h:mm:ss at or past an hour', () => {
    expect(formatElapsed(0, 3_723_000)).toBe('1:02:03');
  });
  it('clamps a future start to zero rather than showing negatives', () => {
    expect(formatElapsed(5_000, 0)).toBe('00:00');
  });
});

describe('formatCost', () => {
  it('shows cents to four places for small amounts', () => {
    expect(formatCost(0.0423)).toBe('$0.0423');
  });
  it('shows two places past a dollar', () => {
    expect(formatCost(1.8712)).toBe('$1.87');
  });
  it('renders zero as a dash so idle cards stay quiet', () => {
    expect(formatCost(0)).toBe('—');
  });
});

describe('state grouping', () => {
  it('puts the states needing a human first', () => {
    expect(stateGroup('awaiting_permission')).toBe('attention');
    expect(stateGroup('running')).toBe('running');
    expect(stateGroup('awaiting_input')).toBe('idle');
    expect(stateGroup('done')).toBe('done');
    expect(stateGroup('error')).toBe('done');
    expect(stateGroup('starting')).toBe('running');
    expect(stateGroup('stopping')).toBe('running');
  });
  it('labels states for humans', () => {
    expect(stateLabel('awaiting_permission')).toBe('needs you');
    expect(stateLabel('awaiting_input')).toBe('waiting for your message');
  });
});

describe('relativeAge', () => {
  const now = 1_000_000_000_000;
  it('says now, then minutes, hours, days and weeks', () => {
    expect(relativeAge(now - 20_000, now)).toBe('now');
    expect(relativeAge(now - 5 * 60_000, now)).toBe('5m');
    expect(relativeAge(now - 3 * 3_600_000, now)).toBe('3h');
    expect(relativeAge(now - 2 * 86_400_000, now)).toBe('2d');
    expect(relativeAge(now - 15 * 86_400_000, now)).toBe('2w');
  });
});
