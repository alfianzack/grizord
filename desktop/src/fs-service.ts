import * as fsp from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  EditorEntry, EditorFile, EditorReplaceResult, EditorReplaceTarget, EditorSearchFile, EditorSearchHit,
  EditorSearchOptions, EditorSearchResult, EditorWriteResult,
} from '@grid-agent/shared';
import { escapeRegex, replacementFor, searchRegex } from '@grid-agent/shared/src/search';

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
const SKIPPED_DIRS = new Set([
  '.git', 'node_modules', 'dist', '.next', 'out',
  // Third-party code (Composer, Go modules) and tool caches: often tens of
  // thousands of files, and a search through them buries the project's own.
  'vendor', '.venv', '__pycache__', '.idea', 'coverage',
]);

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
/** Characters of the line shown before the match in a result row. */
const PREVIEW_LEAD = 40;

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

export { searchRegex };

/** Files read at once. One at a time made a big tree take minutes. */
const SEARCH_CONCURRENCY = 32;

/** A search still running after this answers with what it has, marked truncated. */
export const SEARCH_TIME_BUDGET_MS = 15_000;

/**
 * Extensions that are never text. The NUL sniff would reject them anyway, but
 * only after reading them whole — and a folder of jars and executables is
 * hundreds of megabytes the search has no business touching.
 */
const BINARY_EXTS = new Set([
  'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'lib', 'obj', 'class', 'jar', 'war', 'ear', 'pyc', 'wasm',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar',
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'tif', 'tiff', 'psd',
  'ttf', 'otf', 'woff', 'woff2', 'eot',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'mp3', 'mp4', 'wav', 'ogg', 'avi', 'mov', 'webm',
  'jasper', 'db', 'sqlite', 'mdb',
]);

export function isBinaryName(path: string): boolean {
  const dot = path.lastIndexOf('.');
  return dot > path.lastIndexOf('/') && BINARY_EXTS.has(path.slice(dot + 1).toLowerCase());
}

/** The text of a searchable file, or null for a missing, huge or binary one. */
async function readSearchable(abs: string): Promise<string | null> {
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || st.size > MAX_FILE_BYTES) return null;
  const buf = await fsp.readFile(abs).catch(() => null);
  if (!buf || buf.subarray(0, 8000).includes(0)) return null;
  return buf.toString('utf8');
}

export interface SearchLimits {
  /** Stop after this many hits. */
  cap?: number;
  /** Lets a newer search abandon this one. */
  signal?: AbortSignal;
  /** Answer with what was found, marked truncated, after this long. */
  budgetMs?: number;
  /** Called with each batch of files that had hits, as they are found. */
  onFiles?: (files: EditorSearchFile[]) => void;
}

/**
 * Global text search, for the editor's search panel. Walks the same files as
 * Quick Open, skips binaries and files too large to open, and stops at
 * `cap` hits so a one-letter query cannot flood the renderer.
 *
 * Files are read in parallel batches but matched in walk order, so the hits a
 * cap keeps are always the first ones, and `onFiles` streams them in that
 * order. `signal` lets a newer search abandon this one — the panel searches as
 * the operator types, and a stale walk must not keep the disk busy — and
 * `budgetMs` bounds how long the operator waits.
 */
export async function searchText(
  root: string, query: string, opts: EditorSearchOptions = {},
  { cap = MAX_SEARCH_HITS, signal, budgetMs = SEARCH_TIME_BUDGET_MS, onFiles }: SearchLimits = {},
): Promise<EditorSearchResult> {
  if (!query) return { files: [], truncated: false };
  const rx = searchRegex(query, opts);
  const include = anyOf(opts.include);
  const exclude = anyOf(opts.exclude);
  const deadline = Date.now() + budgetMs;

  const candidates = (await listAllFiles(root))
    .filter((rel) => !isBinaryName(rel) && (!include || include(rel)) && !(exclude && exclude(rel)));

  const files: EditorSearchFile[] = [];
  let total = 0;
  for (let b = 0; b < candidates.length; b += SEARCH_CONCURRENCY) {
    if (signal?.aborted) throw new Error('search cancelled');
    if (Date.now() > deadline) return { files, truncated: true };
    const batch = candidates.slice(b, b + SEARCH_CONCURRENCY);
    const texts = await Promise.all(batch.map((rel) => readSearchable(join(root, rel))));
    if (signal?.aborted) throw new Error('search cancelled');

    const found: EditorSearchFile[] = [];
    for (let k = 0; k < batch.length && total < cap; k++) {
      const text = texts[k];
      if (text === null) continue;
      const hits: EditorSearchHit[] = [];
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && total < cap; i++) {
        const line = lines[i];
        rx.lastIndex = 0;
        for (let m = rx.exec(line); m && total < cap; m = rx.exec(line)) {
          // An empty match (a regex like `x*`) would loop forever on the same index.
          if (m[0].length === 0) { rx.lastIndex++; continue; }
          const start = Math.max(0, m.index - PREVIEW_LEAD);
          const lead = start > 0 ? '…' : '';
          hits.push({
            line: i + 1,
            column: m.index + 1,
            length: m[0].length,
            preview: lead + line.slice(start, start + MAX_PREVIEW_CHARS).trimEnd(),
            previewOffset: lead.length + m.index - start,
          });
          total++;
        }
      }
      if (hits.length) found.push({ path: batch[k], hits });
    }
    files.push(...found);
    if (found.length) onFiles?.(found);
    if (total >= cap) return { files, truncated: true };
  }
  return { files, truncated: false };
}

/**
 * Replaces the query's matches in the target files, the same matches the
 * search found: line by line, with the same regex. A target that names hits
 * replaces only a match that still starts at that line and column with that
 * length, so a file edited since the search is not changed blindly. Line
 * endings are kept as they are.
 */
export async function replaceInFiles(
  root: string, query: string, opts: EditorSearchOptions, replace: string, preserveCase: boolean,
  targets: EditorReplaceTarget[],
): Promise<EditorReplaceResult> {
  const result: EditorReplaceResult = { replaced: 0, files: 0, skipped: [] };
  if (!query) return result;
  const rx = searchRegex(query, opts);

  for (const t of targets) {
    let abs: string;
    try {
      abs = await resolveInside(root, t.path);
    } catch (e) {
      result.skipped.push({ path: t.path, reason: (e as Error).message });
      continue;
    }
    const text = await readSearchable(abs);
    if (text === null) {
      result.skipped.push({ path: t.path, reason: 'could not be read as text' });
      continue;
    }
    const wanted = t.hits ? new Set(t.hits.map((h) => `${h.line}:${h.column}:${h.length}`)) : null;
    // Odd indexes are the line endings, kept exactly as they were.
    const parts = text.split(/(\r?\n)/);
    let count = 0;
    for (let p = 0; p < parts.length; p += 2) {
      const lineNo = p / 2 + 1;
      const line = parts[p];
      let out = '';
      let last = 0;
      rx.lastIndex = 0;
      for (let m = rx.exec(line); m; m = rx.exec(line)) {
        if (m[0].length === 0) { rx.lastIndex++; continue; }
        if (wanted && !wanted.has(`${lineNo}:${m.index + 1}:${m[0].length}`)) continue;
        out += line.slice(last, m.index) + replacementFor(m, replace, !!opts.regex, preserveCase);
        last = m.index + m[0].length;
        count++;
      }
      if (last > 0) parts[p] = out + line.slice(last);
    }
    if (count === 0) continue;
    await fsp.writeFile(abs, parts.join(''), 'utf8');
    result.replaced += count;
    result.files++;
  }
  return result;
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
