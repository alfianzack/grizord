import * as fsp from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  EditorEntry, EditorFile, EditorSearchHit, EditorSearchOptions, EditorSearchResult, EditorWriteResult,
} from '@grid-agent/shared';

/**
 * File access for Editor tabs.
 *
 * Every function takes the ROOT main resolved from a root id, plus a path the
 * renderer sent, relative to that root. The renderer never names an absolute
 * path: a bug in the editor UI must not be able to read or overwrite a file
 * outside the folder the operator picked. `resolveInside` is that boundary, and
 * every operation goes through it.
 */

/** Monaco handles bigger files, but a 50 MB log is not something to edit here. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Quick Open walks the whole tree; a runaway monorepo must not stall main. */
export const MAX_LISTED_FILES = 20_000;

/** Folders nobody opens by hand, and the ones that make a walk slow. */
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', 'out']);

function within(base: string, target: string): boolean {
  const r = relative(base, target);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/');
}

async function exists(p: string): Promise<boolean> {
  try { await fsp.lstat(p); return true; } catch { return false; }
}

/**
 * The absolute path for `rel`, or a throw if it would leave the root — by
 * `..`, by being absolute, or through a symlink or junction inside the root that
 * points elsewhere. The target itself need not exist yet (create, rename).
 */
export async function resolveInside(root: string, rel: string): Promise<string> {
  if (typeof rel !== 'string') throw new Error('path must be a string');
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) {
    throw new Error('path must be relative to the folder');
  }
  const target = resolve(root, rel);
  if (!within(root, target)) throw new Error(`${rel} is outside the folder`);

  // Lexically inside — now make sure no link along the way leads out. Only the
  // part of the path that exists can be a link, so resolve the nearest
  // existing ancestor and re-attach the rest.
  const realRoot = await fsp.realpath(root);
  let existing = target;
  while (!(await exists(existing)) && existing !== root) existing = dirname(existing);
  const real = join(await fsp.realpath(existing), relative(existing, target));
  if (!within(realRoot, real)) throw new Error(`${rel} is outside the folder`);

  return target;
}

export async function listDir(root: string, rel: string): Promise<EditorEntry[]> {
  const dir = await resolveInside(root, rel);
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  return entries
    .map((e) => ({ path: toRel(root, join(dir, e.name)), name: e.name, isDir: e.isDirectory() }))
    .sort((a, b) => (a.isDir === b.isDir
      ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      : a.isDir ? -1 : 1));
}

export async function readFile(root: string, rel: string): Promise<EditorFile> {
  const abs = await resolveInside(root, rel);
  const st = await fsp.stat(abs);
  if (!st.isFile()) throw new Error(`${rel} is not a file`);
  if (st.size > MAX_FILE_BYTES) {
    throw new Error(`${rel} is too large to open here (${(st.size / 1024 / 1024).toFixed(1)} MB)`);
  }
  const buf = await fsp.readFile(abs);
  // The same sniff git uses: a NUL byte near the start means not text.
  if (buf.subarray(0, 8000).includes(0)) throw new Error(`${rel} is a binary file`);
  const content = buf.toString('utf8');
  return { content, mtimeMs: st.mtimeMs, eol: content.includes('\r\n') ? '\r\n' : '\n' };
}

/**
 * Writes unless the file changed on disk since it was read.
 *
 * There is no file watcher, so this is the one place an agent's edit to an open
 * file is noticed. `expectedMtimeMs` is the mtime the renderer read the file
 * at; any other mtime — or the file being gone — is reported as a conflict and
 * nothing is written. `force` is the operator's "overwrite anyway".
 */
export async function writeFile(
  root: string, rel: string, content: string, expectedMtimeMs: number | null, force: boolean,
): Promise<EditorWriteResult> {
  const abs = await resolveInside(root, rel);
  if (!force && expectedMtimeMs !== null) {
    const st = await fsp.stat(abs).catch(() => null);
    if (!st || st.mtimeMs !== expectedMtimeMs) return { conflict: true };
  }
  await fsp.mkdir(dirname(abs), { recursive: true });
  await fsp.writeFile(abs, content, 'utf8');
  return { conflict: false, mtimeMs: (await fsp.stat(abs)).mtimeMs };
}

export async function createFile(root: string, rel: string): Promise<void> {
  const abs = await resolveInside(root, rel);
  await fsp.mkdir(dirname(abs), { recursive: true });
  // 'wx' fails if the file exists: a new file must never truncate an old one.
  await fsp.writeFile(abs, '', { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'EEXIST' ? new Error(`${rel} already exists`) : e;
  });
}

export async function createDir(root: string, rel: string): Promise<void> {
  const abs = await resolveInside(root, rel);
  if (await exists(abs)) throw new Error(`${rel} already exists`);
  await fsp.mkdir(abs, { recursive: true });
}

export async function renamePath(root: string, from: string, to: string): Promise<void> {
  const src = await resolveInside(root, from);
  const dst = await resolveInside(root, to);
  if (src === root) throw new Error('cannot rename the root folder');
  // fs.rename silently replaces an existing file on most platforms.
  if (await exists(dst)) throw new Error(`${to} already exists`);
  await fsp.mkdir(dirname(dst), { recursive: true });
  await fsp.rename(src, dst);
}

/** `trash` is Electron's `shell.trashItem`: a delete from here is recoverable. */
export async function removePath(
  root: string, rel: string, trash: (abs: string) => Promise<void>,
): Promise<void> {
  const abs = await resolveInside(root, rel);
  if (abs === root) throw new Error('cannot delete the root folder');
  await trash(abs);
}

/**
 * Every file under the root, for Quick Open. Breadth-first so a cap cuts off
 * the deep corners rather than whole top-level folders. Symlinked folders are
 * not followed — `Dirent.isDirectory()` is false for a link — so a loop cannot
 * run forever.
 */
export async function listAllFiles(root: string, cap = MAX_LISTED_FILES): Promise<string[]> {
  const out: string[] = [];
  const queue = [root];
  while (queue.length && out.length < cap) {
    const dir = queue.shift()!;
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name)) queue.push(join(dir, e.name));
      } else if (e.isFile()) {
        out.push(toRel(root, join(dir, e.name)));
        if (out.length >= cap) break;
      }
    }
  }
  return out;
}

/** A search across a big tree must come back with something, not everything. */
export const MAX_SEARCH_HITS = 2_000;
const MAX_PREVIEW_CHARS = 200;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One path pattern. A pattern with `*` or `?` is a glob — `*` stays inside a
 * folder, `**` crosses them, and a pattern without a slash matches the file
 * name anywhere (`*.ts`). Anything else is text the path must contain.
 */
export function pathMatcher(pattern: string): (path: string) => boolean {
  const p = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!/[*?]/.test(p)) {
    const needle = p.toLowerCase();
    return (path) => path.toLowerCase().includes(needle);
  }
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      re += '.*';
      i++;
      if (p[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += escapeRegex(c);
  }
  const rx = new RegExp(p.includes('/') ? `^${re}$` : `(^|/)${re}$`, 'i');
  return (path) => rx.test(path);
}

function anyOf(list: string | undefined): ((path: string) => boolean) | null {
  const parts = (list ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const tests = parts.map(pathMatcher);
  return (path) => tests.some((t) => t(path));
}

/** The query as a global regex. Throws on an invalid regex, with its message. */
export function searchRegex(query: string, opts: EditorSearchOptions = {}): RegExp {
  let source = opts.regex ? query : escapeRegex(query);
  if (opts.wholeWord) source = `\\b(?:${source})\\b`;
  return new RegExp(source, opts.matchCase ? 'g' : 'gi');
}

/**
 * Global text search, for the editor's search panel. Walks the same files as
 * Quick Open, skips binaries and files too large to open, and stops at
 * `cap` hits so a one-letter query cannot flood the renderer.
 */
export async function searchText(
  root: string, query: string, opts: EditorSearchOptions = {}, cap = MAX_SEARCH_HITS,
): Promise<EditorSearchResult> {
  if (!query) return { files: [], truncated: false };
  const rx = searchRegex(query, opts);
  const include = anyOf(opts.include);
  const exclude = anyOf(opts.exclude);

  const files: EditorSearchResult['files'] = [];
  let total = 0;
  for (const rel of await listAllFiles(root)) {
    if (include && !include(rel)) continue;
    if (exclude && exclude(rel)) continue;
    const abs = join(root, rel);
    const st = await fsp.stat(abs).catch(() => null);
    if (!st || st.size > MAX_FILE_BYTES) continue;
    const buf = await fsp.readFile(abs).catch(() => null);
    if (!buf || buf.subarray(0, 8000).includes(0)) continue;

    const hits: EditorSearchHit[] = [];
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length && total < cap; i++) {
      const line = lines[i];
      rx.lastIndex = 0;
      for (let m = rx.exec(line); m && total < cap; m = rx.exec(line)) {
        // An empty match (a regex like `x*`) would loop forever on the same index.
        if (m[0].length === 0) { rx.lastIndex++; continue; }
        const start = Math.max(0, m.index - 40);
        hits.push({
          line: i + 1,
          column: m.index + 1,
          length: m[0].length,
          preview: (start > 0 ? '…' : '') + line.slice(start, start + MAX_PREVIEW_CHARS).trimEnd(),
        });
        total++;
      }
    }
    if (hits.length) files.push({ path: rel, hits });
    if (total >= cap) return { files, truncated: true };
  }
  return { files, truncated: false };
}

/**
 * The mtime of each path, or null when it is gone or not a file. The editor
 * polls this for its open files, which is how a change made behind it — by an
 * agent, by `git checkout` — gets loaded without a file watcher.
 */
export async function statFiles(root: string, rels: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  for (const rel of rels.slice(0, 500)) {
    try {
      const st = await fsp.stat(await resolveInside(root, rel));
      out[rel] = st.isFile() ? st.mtimeMs : null;
    } catch {
      out[rel] = null;
    }
  }
  return out;
}
