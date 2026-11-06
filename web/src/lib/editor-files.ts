/**
 * Which files an Editor tab has open, as pure functions over immutable state.
 *
 * The text itself lives in Monaco's models (see MonacoView); this holds what
 * the chrome needs — the strip of open files, which is active, which have
 * unsaved edits — and the mtime each was read at, which is what a save checks
 * against to notice the file changed on disk.
 */

export interface OpenFile {
  path: string;
  mtimeMs: number;
  dirty: boolean;
}

export interface FilesState {
  files: OpenFile[];
  active: string | null;
}

export function emptyFiles(): FilesState {
  return { files: [], active: null };
}

/** Opening a file that is already open only activates it. */
export function openFile(s: FilesState, path: string, mtimeMs: number): FilesState {
  if (s.files.some((f) => f.path === path)) return { ...s, active: path };
  return { files: [...s.files, { path, mtimeMs, dirty: false }], active: path };
}

export function activateFile(s: FilesState, path: string): FilesState {
  return s.files.some((f) => f.path === path) ? { ...s, active: path } : s;
}

/** Like closing a tab in VS Code: focus moves right, or left at the end. */
export function closeFile(s: FilesState, path: string): FilesState {
  const index = s.files.findIndex((f) => f.path === path);
  if (index === -1) return s;
  const files = s.files.filter((f) => f.path !== path);
  const active = s.active === path
    ? (files[Math.min(index, files.length - 1)]?.path ?? null)
    : s.active;
  return { files, active };
}

function update(s: FilesState, path: string, patch: Partial<OpenFile>): FilesState {
  return { ...s, files: s.files.map((f) => (f.path === path ? { ...f, ...patch } : f)) };
}

export function setDirty(s: FilesState, path: string, dirty: boolean): FilesState {
  return update(s, path, { dirty });
}

export function markSaved(s: FilesState, path: string, mtimeMs: number): FilesState {
  return update(s, path, { dirty: false, mtimeMs });
}

export function dirtyPaths(s: FilesState): string[] {
  return s.files.filter((f) => f.dirty).map((f) => f.path);
}

/** True for `path` itself and anything inside it when it is a folder. */
export function isUnder(candidate: string, path: string): boolean {
  return candidate === path || candidate.startsWith(`${path}/`);
}

/** The new path of `candidate` after `from` became `to`, or null if unaffected. */
export function movedPath(candidate: string, from: string, to: string): string | null {
  return isUnder(candidate, from) ? to + candidate.slice(from.length) : null;
}

/** After a rename in the explorer — of the file itself or a folder above it. */
export function renamePaths(s: FilesState, from: string, to: string): FilesState {
  const move = (p: string) => movedPath(p, from, to) ?? p;
  return {
    files: s.files.map((f) => ({ ...f, path: move(f.path) })),
    active: s.active === null ? null : move(s.active),
  };
}

/** After a delete in the explorer. */
export function removePaths(s: FilesState, path: string): FilesState {
  let next = s;
  for (const f of s.files) if (isUnder(f.path, path)) next = closeFile(next, f.path);
  return next;
}
