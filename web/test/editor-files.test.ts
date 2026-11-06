import { describe, it, expect } from 'vitest';
import {
  emptyFiles, openFile, activateFile, closeFile, setDirty, markSaved,
  renamePaths, removePaths, dirtyPaths,
} from '@/lib/editor-files';

const opened = () => openFile(openFile(openFile(emptyFiles(), 'a.ts', 1), 'b.ts', 2), 'c.ts', 3);

describe('editor files', () => {
  it('opens a file and makes it active; reopening only activates it', () => {
    const s = opened();
    expect(s.files.map((f) => f.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(s.active).toBe('c.ts');
    const again = openFile(s, 'a.ts', 99);
    expect(again.files).toHaveLength(3);
    expect(again.active).toBe('a.ts');
    expect(again.files[0].mtimeMs).toBe(1);
  });

  it('closing the active file activates its right-hand neighbour, else the left', () => {
    const s = activateFile(opened(), 'b.ts');
    expect(closeFile(s, 'b.ts').active).toBe('c.ts');
    expect(closeFile(opened(), 'c.ts').active).toBe('b.ts');
    expect(closeFile(emptyFiles(), 'x').active).toBeNull();
    expect(closeFile(openFile(emptyFiles(), 'a', 1), 'a').active).toBeNull();
  });

  it('closing an inactive file keeps the active one', () => {
    expect(closeFile(opened(), 'a.ts').active).toBe('c.ts');
  });

  it('tracks dirty files and clears them on save with the new mtime', () => {
    let s = setDirty(opened(), 'b.ts', true);
    expect(dirtyPaths(s)).toEqual(['b.ts']);
    s = markSaved(s, 'b.ts', 50);
    expect(dirtyPaths(s)).toEqual([]);
    expect(s.files[1].mtimeMs).toBe(50);
  });

  it('renames a file, and every open file under a renamed folder', () => {
    let s = openFile(openFile(emptyFiles(), 'src/a.ts', 1), 'src/lib/b.ts', 2);
    s = openFile(s, 'srcx.ts', 3);
    s = renamePaths(s, 'src', 'app');
    expect(s.files.map((f) => f.path)).toEqual(['app/a.ts', 'app/lib/b.ts', 'srcx.ts']);
    expect(renamePaths(s, 'srcx.ts', 'y.ts').active).toBe('y.ts');
  });

  it('drops a removed file, and every open file under a removed folder', () => {
    let s = openFile(openFile(emptyFiles(), 'src/a.ts', 1), 'src/b.ts', 2);
    s = openFile(s, 'README.md', 3);
    s = activateFile(s, 'src/b.ts');
    s = removePaths(s, 'src');
    expect(s.files.map((f) => f.path)).toEqual(['README.md']);
    expect(s.active).toBe('README.md');
  });
});
