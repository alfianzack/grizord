import { describe, it, expect, vi } from 'vitest';

vi.mock('@/components/MonacoView', () => ({ MonacoView: () => null }));

describe('app/page module', () => {
  it('exports only the page, as next build requires', { timeout: 30_000 }, async () => {
    const mod = await import('@/app/page');
    expect(Object.keys(mod)).toEqual(['default']);
  });
});
