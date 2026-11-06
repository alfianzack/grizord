import { describe, it, expect } from 'vitest';
import { fuzzyFilter } from '@/lib/fuzzy';

const paths = [
  'src/components/TabBar.tsx',
  'src/lib/tabs.ts',
  'test/tabs.test.ts',
  'README.md',
  'src/app/page.tsx',
];

describe('fuzzyFilter', () => {
  it('returns the first paths unchanged for an empty query', () => {
    expect(fuzzyFilter(paths, '', 2)).toEqual(paths.slice(0, 2));
  });

  it('matches characters in order, not necessarily adjacent, ignoring case', () => {
    expect(fuzzyFilter(paths, 'rdme')).toEqual(['README.md']);
    expect(fuzzyFilter(paths, 'zzz')).toEqual([]);
  });

  it('ranks a match in the file name above one spread across folders', () => {
    expect(fuzzyFilter(paths, 'tabs')[0]).toBe('src/lib/tabs.ts');
  });

  it('ranks a contiguous match above a scattered one', () => {
    expect(fuzzyFilter(['a/p_a_g_e.ts', 'b/page.ts'], 'page')[0]).toBe('b/page.ts');
  });

  it('caps the result count', () => {
    expect(fuzzyFilter(paths, 's', 3)).toHaveLength(3);
  });
});
