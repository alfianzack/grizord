import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, symlinkSync,
  utimesSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveInside, listDir, readFile, writeFile, createFile, createDir,
  renamePath, removePath, listAllFiles, MAX_FILE_BYTES, searchText, pathMatcher, statFiles, replaceInFiles,
} from '../src/fs-service.ts';

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'grid-agent-fs-'));
  outside = mkdtempSync(join(tmpdir(), 'grid-agent-out-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('resolveInside', () => {
  it('resolves a path inside the root', async () => {
    writeFileSync(join(root, 'a.txt'), 'x');
    expect(await resolveInside(root, 'a.txt')).toBe(join(root, 'a.txt'));
  });

  it('accepts the root itself for an empty path', async () => {
    expect(await resolveInside(root, '')).toBe(root);
  });

  it('refuses .. escapes', async () => {
    await expect(resolveInside(root, '../x')).rejects.toThrow(/outside the folder/);
    await expect(resolveInside(root, 'a/../../x')).rejects.toThrow(/outside the folder/);
  });

  it('refuses absolute paths, even ones inside the root', async () => {
    await expect(resolveInside(root, join(root, 'a.txt'))).rejects.toThrow(/relative/);
    await expect(resolveInside(root, '/etc/passwd')).rejects.toThrow(/relative/);
  });

  it('refuses a symlink that leads outside the root', async (ctx) => {
    try {
      symlinkSync(outside, join(root, 'link'), 'junction');
    } catch {
      ctx.skip(); // no symlink rights on this machine
    }
    await expect(resolveInside(root, 'link/secret.txt')).rejects.toThrow(/outside the folder/);
  });

  it('allows a path whose parent does not exist yet', async () => {
    expect(await resolveInside(root, 'new/dir/file.ts')).toBe(join(root, 'new', 'dir', 'file.ts'));
  });
});

describe('listDir', () => {
  it('lists folders first, then files, each alphabetically, with root-relative paths', async () => {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'Docs'));
    writeFileSync(join(root, 'b.txt'), '');
    writeFileSync(join(root, 'A.md'), '');
    writeFileSync(join(root, 'src', 'main.ts'), '');

    expect((await listDir(root, '')).map((e) => e.name)).toEqual(['Docs', 'src', 'A.md', 'b.txt']);
    expect(await listDir(root, 'src')).toEqual([{ path: 'src/main.ts', name: 'main.ts', isDir: false }]);
  });
});

describe('readFile', () => {
  it('returns the content, its mtime and its line ending', async () => {
    writeFileSync(join(root, 'lf.txt'), 'a\nb\n');
    writeFileSync(join(root, 'crlf.txt'), 'a\r\nb\r\n');

    const lf = await readFile(root, 'lf.txt');
    expect(lf.content).toBe('a\nb\n');
    expect(lf.eol).toBe('\n');
    expect(lf.mtimeMs).toBe(statSync(join(root, 'lf.txt')).mtimeMs);
    expect((await readFile(root, 'crlf.txt')).eol).toBe('\r\n');
  });

  it('refuses a binary file', async () => {
    writeFileSync(join(root, 'img.png'), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    await expect(readFile(root, 'img.png')).rejects.toThrow(/binary/);
  });

  it('refuses a file over the size limit', async () => {
    writeFileSync(join(root, 'big.log'), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));
    await expect(readFile(root, 'big.log')).rejects.toThrow(/too large/);
  });
});

describe('writeFile', () => {
  it('writes when the file is unchanged since it was read', async () => {
    writeFileSync(join(root, 'a.txt'), 'old');
    const { mtimeMs } = await readFile(root, 'a.txt');

    const r = await writeFile(root, 'a.txt', 'new', mtimeMs, false);
    expect(r.conflict).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('new');
    if (!r.conflict) expect(r.mtimeMs).toBe(statSync(join(root, 'a.txt')).mtimeMs);
  });

  it('reports a conflict, and writes nothing, when the file changed on disk', async () => {
    writeFileSync(join(root, 'a.txt'), 'old');
    const { mtimeMs } = await readFile(root, 'a.txt');
    writeFileSync(join(root, 'a.txt'), 'agent edit');
    utimesSync(join(root, 'a.txt'), new Date(), new Date(Date.now() + 5000));

    expect(await writeFile(root, 'a.txt', 'mine', mtimeMs, false)).toEqual({ conflict: true });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('agent edit');
  });

  it('reports a conflict when the file was deleted on disk', async () => {
    expect(await writeFile(root, 'gone.txt', 'mine', 123, false)).toEqual({ conflict: true });
    expect(existsSync(join(root, 'gone.txt'))).toBe(false);
  });

  it('overwrites a changed file when forced', async () => {
    writeFileSync(join(root, 'a.txt'), 'agent edit');
    const r = await writeFile(root, 'a.txt', 'mine', 1, true);
    expect(r.conflict).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('mine');
  });
});

describe('create, rename, remove', () => {
  it('creates a file and refuses to clobber an existing one', async () => {
    await createFile(root, 'src/new.ts');
    expect(readFileSync(join(root, 'src', 'new.ts'), 'utf8')).toBe('');
    await expect(createFile(root, 'src/new.ts')).rejects.toThrow(/already exists/);
  });

  it('creates a folder', async () => {
    await createDir(root, 'a/b');
    expect(statSync(join(root, 'a', 'b')).isDirectory()).toBe(true);
  });

  it('renames, and refuses to overwrite the destination', async () => {
    writeFileSync(join(root, 'a.txt'), '1');
    writeFileSync(join(root, 'b.txt'), '2');
    await expect(renamePath(root, 'a.txt', 'b.txt')).rejects.toThrow(/already exists/);
    await renamePath(root, 'a.txt', 'c.txt');
    expect(existsSync(join(root, 'c.txt'))).toBe(true);
    expect(existsSync(join(root, 'a.txt'))).toBe(false);
  });

  it('refuses to rename to a path outside the root', async () => {
    writeFileSync(join(root, 'a.txt'), '1');
    await expect(renamePath(root, 'a.txt', '../a.txt')).rejects.toThrow(/outside the folder/);
  });

  it('hands the resolved path to the trash, never the root itself', async () => {
    writeFileSync(join(root, 'a.txt'), '1');
    const trashed: string[] = [];
    const trash = async (p: string) => { trashed.push(p); };

    await removePath(root, 'a.txt', trash);
    expect(trashed).toEqual([join(root, 'a.txt')]);
    await expect(removePath(root, '', trash)).rejects.toThrow(/root/);
  });
});

describe('listAllFiles', () => {
  it('lists every file, skipping dependency and build folders', async () => {
    mkdirSync(join(root, 'src', 'lib'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, 'src', 'lib', 'a.ts'), '');
    writeFileSync(join(root, 'README.md'), '');
    writeFileSync(join(root, 'node_modules', 'x', 'index.js'), '');
    writeFileSync(join(root, '.git', 'HEAD'), '');

    expect((await listAllFiles(root)).sort()).toEqual(['README.md', 'src/lib/a.ts']);
  });

  it('stops at the cap', async () => {
    for (let i = 0; i < 5; i++) writeFileSync(join(root, `f${i}.txt`), '');
    expect(await listAllFiles(root, 3)).toHaveLength(3);
  });
});

describe('pathMatcher', () => {
  it('matches a bare glob against the file name anywhere', () => {
    const m = pathMatcher('*.ts');
    expect(m('a.ts')).toBe(true);
    expect(m('src/deep/b.ts')).toBe(true);
    expect(m('src/b.tsx')).toBe(false);
  });

  it('anchors a glob with a slash, and ** crosses folders', () => {
    expect(pathMatcher('src/*.ts')('src/a.ts')).toBe(true);
    expect(pathMatcher('src/*.ts')('src/x/a.ts')).toBe(false);
    expect(pathMatcher('src/**')('src/x/a.ts')).toBe(true);
    expect(pathMatcher('src/**/*.ts')('src/a.ts')).toBe(true);
  });

  it('treats text without wildcards as part of the path', () => {
    expect(pathMatcher('Controller')('app/UserController.php')).toBe(true);
    expect(pathMatcher('nope')('app/UserController.php')).toBe(false);
  });
});

describe('searchText', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'src', 'a.ts'), 'const Foo = 1;\nfoo();\r\nfoobar\n');
    writeFileSync(join(root, 'src', 'b.md'), 'about foo\n');
    writeFileSync(join(root, 'node_modules', 'x.ts'), 'foo\n');
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0x66, 0x6f, 0x6f, 0, 1]));
  });

  it('finds every match, case-insensitively, with 1-based positions', async () => {
    const r = await searchText(root, 'foo');
    expect(r.truncated).toBe(false);
    expect(r.files.map((f) => f.path).sort()).toEqual(['src/a.ts', 'src/b.md']);
    const a = r.files.find((f) => f.path === 'src/a.ts')!;
    expect(a.hits.map((h) => [h.line, h.column, h.length])).toEqual([[1, 7, 3], [2, 1, 3], [3, 1, 3]]);
    expect(a.hits[1].preview).toBe('foo();');
  });

  it('honours match case and whole word', async () => {
    const cased = await searchText(root, 'Foo', { matchCase: true });
    expect(cased.files.flatMap((f) => f.hits).length).toBe(1);
    const word = await searchText(root, 'foo', { wholeWord: true, include: '*.ts' });
    expect(word.files[0].hits.map((h) => h.line)).toEqual([1, 2]);
  });

  it('limits to included files and drops excluded ones', async () => {
    expect((await searchText(root, 'foo', { include: '*.md' })).files.map((f) => f.path)).toEqual(['src/b.md']);
    expect((await searchText(root, 'foo', { exclude: '*.md' })).files.map((f) => f.path)).toEqual(['src/a.ts']);
  });

  it('takes a regex, and rejects an invalid one', async () => {
    const r = await searchText(root, 'fo+bar', { regex: true });
    expect(r.files[0].hits[0].line).toBe(3);
    await expect(searchText(root, '(', { regex: true })).rejects.toThrow();
  });

  it('stops at the cap and says so', async () => {
    const r = await searchText(root, 'o', {}, { cap: 2 });
    expect(r.truncated).toBe(true);
    expect(r.files.flatMap((f) => f.hits)).toHaveLength(2);
  });

  it('skips vendor folders', async () => {
    mkdirSync(join(root, 'vendor'));
    writeFileSync(join(root, 'vendor', 'lib.php'), 'foo\n');
    expect((await searchText(root, 'foo')).files.map((f) => f.path)).not.toContain('vendor/lib.php');
  });

  it('keeps walk order across parallel batches', async () => {
    mkdirSync(join(root, 'many'));
    for (let i = 0; i < 80; i++) writeFileSync(join(root, 'many', `f${String(i).padStart(2, '0')}.txt`), 'needle\n');
    const r = await searchText(root, 'needle', {}, { cap: 50 });
    expect(r.truncated).toBe(true);
    const paths = r.files.map((f) => f.path);
    expect(paths).toHaveLength(50);
    expect(paths).toEqual([...paths].sort());
  });

  it('gives up when aborted, and answers truncated when out of time', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(searchText(root, 'foo', {}, { signal: ctrl.signal })).rejects.toThrow('cancelled');
    const late = await searchText(root, 'foo', {}, { budgetMs: -1 });
    expect(late).toEqual({ files: [], truncated: true });
  });

  it('streams files with hits as it goes, matching the final result', async () => {
    mkdirSync(join(root, 'many'));
    for (let i = 0; i < 70; i++) writeFileSync(join(root, 'many', `f${String(i).padStart(2, '0')}.txt`), 'foo\n');
    const streamed: string[] = [];
    let batches = 0;
    const r = await searchText(root, 'foo', {}, { onFiles: (fs) => { batches++; streamed.push(...fs.map((f) => f.path)); } });
    expect(batches).toBeGreaterThan(1);
    expect(streamed).toEqual(r.files.map((f) => f.path));
  });

  it('says where the match sits in the preview', async () => {
    writeFileSync(join(root, 'long.txt'), `${'x'.repeat(100)}needle tail\n`);
    const hit = (await searchText(root, 'needle', { include: 'long.txt' })).files[0].hits[0];
    expect(hit.preview.slice(hit.previewOffset, hit.previewOffset + hit.length)).toBe('needle');
    expect(hit.preview.startsWith('…')).toBe(true);
  });
});

describe('replaceInFiles', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.ts'), 'const Foo = foo;\r\nfoo();\r\n');
    writeFileSync(join(root, 'src', 'b.md'), 'about foo\n');
  });

  it('replaces every match in each target and keeps line endings', async () => {
    const r = await replaceInFiles(root, 'foo', {}, 'bar', false, [{ path: 'src/a.ts' }, { path: 'src/b.md' }]);
    expect(r).toEqual({ replaced: 4, files: 2, skipped: [] });
    expect(readFileSync(join(root, 'src', 'a.ts'), 'utf8')).toBe('const bar = bar;\r\nbar();\r\n');
    expect(readFileSync(join(root, 'src', 'b.md'), 'utf8')).toBe('about bar\n');
  });

  it('replaces only the named hits, and none that moved since the search', async () => {
    const r = await replaceInFiles(root, 'foo', {}, 'bar', false, [
      { path: 'src/a.ts', hits: [{ line: 1, column: 13, length: 3 }, { line: 2, column: 5, length: 3 }] },
    ]);
    expect(r.replaced).toBe(1);
    expect(readFileSync(join(root, 'src', 'a.ts'), 'utf8')).toBe('const Foo = bar;\r\nfoo();\r\n');
  });

  it('expands regex groups and preserves case', async () => {
    await replaceInFiles(root, '(f)(oo)', { regex: true }, '$2$1-\\t', false, [{ path: 'src/b.md' }]);
    expect(readFileSync(join(root, 'src', 'b.md'), 'utf8')).toBe('about oof-\t\n');
    await replaceInFiles(root, 'foo', {}, 'bar', true, [{ path: 'src/a.ts' }]);
    expect(readFileSync(join(root, 'src', 'a.ts'), 'utf8')).toBe('const Bar = bar;\r\nbar();\r\n');
  });

  it('treats the replacement literally without regex mode', async () => {
    await replaceInFiles(root, 'foo', {}, '$1$&', false, [{ path: 'src/b.md' }]);
    expect(readFileSync(join(root, 'src', 'b.md'), 'utf8')).toBe('about $1$&\n');
  });

  it('skips a path outside the folder or one that is gone, and touches nothing else', async () => {
    const r = await replaceInFiles(root, 'foo', {}, 'bar', false, [{ path: '../x' }, { path: 'gone.txt' }]);
    expect(r.replaced).toBe(0);
    expect(r.skipped.map((s) => s.path)).toEqual(['../x', 'gone.txt']);
  });
});

describe('statFiles', () => {
  it('reports mtimes, null for a missing file or a folder, and refuses escapes quietly', async () => {
    writeFileSync(join(root, 'a.txt'), 'x');
    mkdirSync(join(root, 'dir'));
    const r = await statFiles(root, ['a.txt', 'gone.txt', 'dir', '../x']);
    expect(r['a.txt']).toBe(statSync(join(root, 'a.txt')).mtimeMs);
    expect(r['gone.txt']).toBeNull();
    expect(r.dir).toBeNull();
    expect(r['../x']).toBeNull();
  });
});
