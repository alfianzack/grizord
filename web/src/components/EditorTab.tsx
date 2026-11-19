'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EditorEntry, EditorReplaceTarget, EditorRoot, EditorSearchFile, EditorSearchOptions,
} from '@grid-agent/shared';
import type { GridAgentBridge } from '@/lib/bridge';
import {
  emptyFiles, openFile, activateFile, closeFile, setDirty, markSaved,
  renamePaths, removePaths, dirtyPaths, isUnder, movedPath, type FilesState,
} from '@/lib/editor-files';
import { FileTree } from './FileTree';
import { QuickOpen } from './QuickOpen';
import { SearchPanel } from './SearchPanel';
import { MonacoView, type MonacoViewHandle } from './MonacoView';

type Editor = NonNullable<GridAgentBridge['editor']>;

/** How often open files are checked for changes made on disk. */
const AUTO_RELOAD_MS = 2000;

/** What the name box at the top of the explorer is collecting, if anything. */
type Naming =
  | { kind: 'file' | 'dir'; parent: string }
  | { kind: 'rename'; entry: EditorEntry };

function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * One folder, VS Code style: explorer on the left, a strip of open files, and
 * Monaco below.
 *
 * A change made on disk behind the editor's back — by an agent, by `git
 * checkout` — is picked up by polling the open files' mtimes: a clean file
 * reloads itself, one with unsaved edits gets the conflict banner. Saving
 * checks the mtime too, so a change the poll has not seen yet is never
 * overwritten silently.
 */
export function EditorTab({
  scope, rootId, editor, onDirtyCount, onPickAnotherFolder,
}: {
  /** The tab id. Keeps Monaco models apart when two tabs share a folder. */
  scope: string;
  rootId: string;
  editor: Editor;
  onDirtyCount: (count: number) => void;
  /** Absent when the host has nothing to offer; the message then points at the sidebar. */
  onPickAnotherFolder?: () => void;
}) {
  const monaco = useRef<MonacoViewHandle>(null);
  const [root, setRoot] = useState<EditorRoot | null | undefined>(undefined);
  const [files, setFiles] = useState<FilesState>(emptyFiles);
  const [selected, setSelected] = useState<EditorEntry | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [sidePanel, setSidePanel] = useState<'files' | 'search'>('files');
  const [searchFocus, setSearchFocus] = useState(0);
  const [replaceFocus, setReplaceFocus] = useState(0);
  const [conflict, setConflict] = useState<string | null>(null);
  const [unopenable, setUnopenable] = useState<{ path: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A ref so the Monaco keybindings — registered once — always see current state.
  const filesRef = useRef(files);
  filesRef.current = files;

  useEffect(() => {
    editor.root(rootId).then(setRoot, () => setRoot(null));
  }, [editor, rootId]);

  const dirtyCount = dirtyPaths(files).length;
  useEffect(() => { onDirtyCount(dirtyCount); }, [dirtyCount, onDirtyCount]);

  const list = useCallback((dir: string) => editor.list(rootId, dir), [editor, rootId]);
  const listAll = useCallback(() => editor.listAll(rootId), [editor, rootId]);
  const search = useCallback(
    (query: string, opts: EditorSearchOptions, onProgress: (files: EditorSearchFile[]) => void) =>
      editor.search(rootId, query, opts, onProgress),
    [editor, rootId],
  );

  /** Set by the auto-reload poll: checks the open files against disk right now. */
  const checkNow = useRef<() => void>(() => {});

  /**
   * Replace writes to disk. A file open with unsaved edits is left alone — its
   * edits would otherwise collide with the replace — and the rest reload at
   * once, through the same path an agent's edit takes.
   */
  const replace = useCallback(async (
    query: string, opts: EditorSearchOptions, text: string, preserveCase: boolean,
    targets: EditorReplaceTarget[],
  ) => {
    const dirty = new Set(filesRef.current.files.filter((f) => f.dirty).map((f) => f.path));
    const skipped = targets.filter((t) => dirty.has(t.path))
      .map((t) => ({ path: t.path, reason: 'it has unsaved changes, save it first' }));
    const r = await editor.replace(
      rootId, query, opts, text, preserveCase, targets.filter((t) => !dirty.has(t.path)),
    );
    if (r.files > 0) checkNow.current();
    return { ...r, skipped: [...skipped, ...r.skipped] };
  }, [editor, rootId]);

  const showSearch = useCallback(() => {
    setSidePanel('search');
    setSearchFocus((n) => n + 1);
  }, []);

  const showReplace = useCallback(() => {
    setSidePanel('search');
    setReplaceFocus((n) => n + 1);
  }, []);

  /** Resolves true once the file is showing in Monaco. */
  const open = useCallback(async (path: string): Promise<boolean> => {
    setError(null);
    setQuickOpen(false);
    if (filesRef.current.files.some((f) => f.path === path)) {
      setUnopenable(null);
      setFiles((s) => activateFile(s, path));
      monaco.current?.open(path, '', '\n');
      return true;
    }
    try {
      const file = await editor.read(rootId, path);
      setUnopenable(null);
      setFiles((s) => openFile(s, path, file.mtimeMs));
      monaco.current?.open(path, file.content, file.eol);
      return true;
    } catch (e) {
      // Binary or too large: say so, and offer the program the OS would use.
      setUnopenable({ path, message: message(e) });
      return false;
    }
  }, [editor, rootId]);

  const openAt = useCallback(async (path: string, line: number, column: number, length: number) => {
    if (await open(path)) monaco.current?.reveal(line, column, length);
  }, [open]);

  function activate(path: string) {
    setUnopenable(null);
    setFiles((s) => activateFile(s, path));
    monaco.current?.open(path, '', '\n');
  }

  function close(path: string) {
    const file = files.files.find((f) => f.path === path);
    if (file?.dirty && !window.confirm(`Discard unsaved changes to ${baseName(path)}?`)) return;
    const next = closeFile(files, path);
    monaco.current?.close(path);
    if (next.active) monaco.current?.open(next.active, '', '\n');
    if (conflict === path) setConflict(null);
    setFiles(next);
  }

  /** Writes in flight. The auto-reload poll stands aside meanwhile: it would see our own new mtime. */
  const saving = useRef(0);

  const save = useCallback(async (force = false) => {
    const path = filesRef.current.active;
    const file = filesRef.current.files.find((f) => f.path === path);
    const content = path ? monaco.current?.getValue(path) : null;
    if (!path || !file || content == null) return;
    setError(null);
    saving.current++;
    try {
      const r = await editor.write(rootId, path, content, file.mtimeMs, force);
      if (r.conflict) { setConflict(path); return; }
      if (force) monaco.current?.focus();
      setConflict(null);
      // Typing while the write was in flight made edits that are not on disk.
      const unchanged = monaco.current?.getValue(path) === content;
      if (unchanged) monaco.current?.markSaved(path);
      setFiles((s) => setDirty(markSaved(s, path, r.mtimeMs), path, !unchanged));
    } catch (e) {
      setError(`Could not save ${path}: ${message(e)}`);
    } finally {
      // Released after the state update above has been queued, so the next
      // poll compares against the mtime this save produced.
      setTimeout(() => { saving.current--; }, 0);
    }
  }, [editor, rootId]);

  // Auto-reload. Open files are checked every couple of seconds, and at once
  // when the window regains focus. A file with no unsaved edits simply takes
  // the new text; one with unsaved edits is never touched — it gets the
  // conflict banner instead, so the operator chooses which version wins.
  const conflictRef = useRef(conflict);
  conflictRef.current = conflict;
  useEffect(() => {
    let stopped = false;
    let running = false;
    async function check() {
      const el = frame.current;
      if (running || saving.current > 0 || !el || el.closest('[hidden]')) return;
      const open = filesRef.current.files;
      if (open.length === 0) return;
      running = true;
      try {
        const mtimes = await editor.stat(rootId, open.map((f) => f.path));
        for (const f of open) {
          const now = mtimes[f.path];
          // Gone from disk: keep the text, a save will recreate the file.
          if (stopped || saving.current > 0 || now == null) continue;
          const current = filesRef.current.files.find((x) => x.path === f.path);
          if (!current || now === current.mtimeMs) continue;
          if (current.dirty) {
            if (conflictRef.current !== f.path) setConflict(f.path);
            continue;
          }
          const file = await editor.read(rootId, f.path).catch(() => null);
          const latest = filesRef.current.files.find((x) => x.path === f.path);
          // Typed into while the read was in flight: that edit wins, flag it instead.
          if (stopped || !file || !latest || saving.current > 0) continue;
          if (latest.dirty) { setConflict(f.path); continue; }
          monaco.current?.replace(f.path, file.content, file.eol);
          setFiles((s) => markSaved(s, f.path, file.mtimeMs));
          if (conflictRef.current === f.path) setConflict(null);
        }
      } catch {
        // A failed poll is retried on the next tick; nothing to tell the operator.
      } finally {
        running = false;
      }
    }
    checkNow.current = () => void check();
    const timer = setInterval(() => void check(), AUTO_RELOAD_MS);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [editor, rootId]);

  async function reload(path: string) {
    try {
      const file = await editor.read(rootId, path);
      monaco.current?.replace(path, file.content, file.eol);
      setFiles((s) => markSaved(s, path, file.mtimeMs));
      setConflict(null);
      monaco.current?.focus();
    } catch (e) {
      setError(`Could not reload ${path}: ${message(e)}`);
    }
  }

  // ---- explorer actions ------------------------------------------------------

  /** New files and folders go inside the selected folder, or next to the selected file. */
  function newTarget(): string {
    if (!selected) return '';
    return selected.isDir ? selected.path : parentOf(selected.path);
  }

  async function submitName(name: string) {
    const current = naming;
    setNaming(null);
    const trimmed = name.trim().replace(/\\/g, '/');
    if (!current || !trimmed) return;
    setError(null);
    try {
      if (current.kind === 'rename') {
        const from = current.entry.path;
        const to = parentOf(from) ? `${parentOf(from)}/${trimmed}` : trimmed;
        if (to === from) return;
        await editor.rename(rootId, from, to);
        for (const f of files.files) {
          const moved = movedPath(f.path, from, to);
          if (moved) monaco.current?.rename(f.path, moved);
        }
        setFiles((s) => renamePaths(s, from, to));
        if (conflict) setConflict(movedPath(conflict, from, to) ?? conflict);
        setSelected({ ...current.entry, path: to, name: baseName(to) });
      } else {
        const path = current.parent ? `${current.parent}/${trimmed}` : trimmed;
        if (current.kind === 'dir') await editor.createDir(rootId, path);
        else await editor.createFile(rootId, path);
        if (current.kind === 'file') void open(path);
      }
      setRefreshToken((n) => n + 1);
    } catch (e) {
      setError(message(e));
    }
  }

  async function remove(entry: EditorEntry) {
    const affected = files.files.filter((f) => isUnder(f.path, entry.path));
    const unsaved = affected.some((f) => f.dirty) ? ' Unsaved changes in open files will be lost.' : '';
    if (!window.confirm(`Move ${entry.name} to the Recycle Bin?${unsaved}`)) return;
    setError(null);
    try {
      await editor.remove(rootId, entry.path);
      for (const f of affected) monaco.current?.close(f.path);
      const next = removePaths(files, entry.path);
      if (next.active && next.active !== files.active) monaco.current?.open(next.active, '', '\n');
      setFiles(next);
      if (selected && isUnder(selected.path, entry.path)) setSelected(null);
      setRefreshToken((n) => n + 1);
    } catch (e) {
      setError(message(e));
    }
  }

  // Ctrl+S and Ctrl+P anywhere but Monaco — the explorer, the file strip, or
  // nowhere at all: clicking a button that then unmounts (the conflict banner's)
  // leaves focus on <body>. Inside Monaco its own keybindings handle them and
  // stop the event before it gets here. Only the visible Editor tab answers;
  // hidden ones stay mounted and would otherwise all save at once.
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const el = frame.current;
      // page.tsx hides inactive tabs with the `hidden` attribute.
      if (!el || el.closest('[hidden]')) return;
      const target = e.target as Node | null;
      if (target && target !== document.body && !el.contains(target)) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey) {
        if (key === 'f') { e.preventDefault(); showSearch(); }
        if (key === 'h') { e.preventDefault(); showReplace(); }
        return;
      }
      if (key === 's') { e.preventDefault(); void save(); }
      if (key === 'p') { e.preventDefault(); setQuickOpen(true); }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [save, showSearch, showReplace]);

  // ---- render ----------------------------------------------------------------

  if (root === undefined) {
    return <p className="text-sm text-[var(--color-on-bg-muted)]">Opening folder…</p>;
  }
  if (root === null || !root.exists) {
    return (
      <div className="space-y-2 rounded bg-[var(--color-panel)] px-3 py-2 text-sm">
        <p className="text-[var(--color-err)]">
          {root ? `This folder no longer exists: ${root.path}` : 'This folder is no longer known.'}
        </p>
        {onPickAnotherFolder ? (
          <button
            type="button"
            onClick={onPickAnotherFolder}
            className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-xs font-medium text-black"
          >
            Choose another folder
          </button>
        ) : (
          // A button that does nothing is worse than none: the project itself
          // is what has to go, and that lives in the sidebar.
          <p className="text-xs text-[var(--color-on-bg-muted)]">
            The folder is gone. Remove it from the sidebar: right-click the project, then Remove from sidebar.
          </p>
        )}
      </div>
    );
  }

  const activeFile = files.files.find((f) => f.path === files.active) ?? null;
  const showEditor = activeFile !== null && !unopenable;

  return (
    <div
      ref={frame}
      className="relative flex h-[calc(100vh-7.5rem)] min-h-[20rem] overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)]"
    >
      {/* ---- explorer ---- */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--color-border)]">
        <div role="tablist" aria-label="side panel" className="flex shrink-0 border-b border-[var(--color-border)] text-xs">
          {(['files', 'search'] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={sidePanel === p}
              title={p === 'files' ? 'Explorer' : 'Search in files (Ctrl+Shift+F)'}
              onClick={() => (p === 'search' ? showSearch() : setSidePanel('files'))}
              className={`flex-1 px-2 py-1.5 font-medium uppercase tracking-wide ${
                sidePanel === p
                  ? 'border-b-2 border-[var(--color-accent)] text-[var(--color-text)]'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'
              }`}
            >
              {p === 'files' ? 'Files' : 'Search'}
            </button>
          ))}
        </div>

        {/* Kept mounted while hidden, so a search's results survive a look at the tree. */}
        <div className={sidePanel === 'search' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <SearchPanel
            search={search}
            replace={replace}
            focusToken={searchFocus}
            replaceToken={replaceFocus}
            onPick={(p, l, c, n) => void openAt(p, l, c, n)}
          />
        </div>

        <div className={sidePanel === 'files' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <div className="flex items-center gap-1 border-b border-[var(--color-border)] px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]" title={root.path}>
            {baseName(root.path.replace(/\\/g, '/').replace(/\/+$/, '')) || root.path}
          </span>
          <button type="button" title="New file" aria-label="new file"
            onClick={() => setNaming({ kind: 'file', parent: newTarget() })}
            className="rounded px-1 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">＋</button>
          <button type="button" title="New folder" aria-label="new folder"
            onClick={() => setNaming({ kind: 'dir', parent: newTarget() })}
            className="rounded px-1 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">▣</button>
          <button type="button" title="Refresh" aria-label="refresh"
            onClick={() => setRefreshToken((n) => n + 1)}
            className="rounded px-1 text-sm text-[var(--color-muted)] hover:text-[var(--color-text)]">⟳</button>
        </div>

        {naming && (
          <div className="border-b border-[var(--color-border)] p-2">
            <p className="mb-1 text-xs text-[var(--color-muted)]">
              {naming.kind === 'rename'
                ? `Rename ${naming.entry.name}`
                : `New ${naming.kind === 'dir' ? 'folder' : 'file'} in ${naming.parent || '/'}`}
            </p>
            <input
              autoFocus
              aria-label="name"
              defaultValue={naming.kind === 'rename' ? naming.entry.name : ''}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitName((e.target as HTMLInputElement).value);
                if (e.key === 'Escape') setNaming(null);
              }}
              onBlur={() => setNaming(null)}
              className="w-full rounded bg-[var(--color-bg)] px-1.5 py-1 text-sm text-[var(--color-text)] outline-none ring-1 ring-[var(--color-accent)]"
            />
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto p-1">
          <FileTree
            list={list}
            refreshToken={refreshToken}
            activePath={files.active}
            selected={selected}
            onSelect={setSelected}
            onOpen={(p) => void open(p)}
            onRename={(entry) => setNaming({ kind: 'rename', entry })}
            onDelete={(entry) => void remove(entry)}
          />
        </div>
        </div>
      </aside>

      {/* ---- open files + editor ---- */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div role="tablist" aria-label="open files" className="flex shrink-0 overflow-x-auto border-b border-[var(--color-border)]">
          {files.files.map((f) => {
            const isActive = f.path === files.active && !unopenable;
            return (
              <div
                key={f.path}
                className={`flex shrink-0 items-center gap-1.5 border-r border-[var(--color-border)] px-3 py-1 text-sm ${
                  isActive ? 'bg-[var(--color-bg)] text-[var(--color-text)]' : 'text-[var(--color-muted)]'
                }`}
              >
                <button type="button" role="tab" aria-selected={isActive} title={f.path} onClick={() => activate(f.path)}>
                  {baseName(f.path)}
                </button>
                <button
                  type="button"
                  onClick={() => close(f.path)}
                  aria-label={`close ${baseName(f.path)}`}
                  title={f.dirty ? 'Unsaved changes' : 'Close'}
                  className="w-3 text-xs hover:text-[var(--color-text)]"
                >
                  {f.dirty ? '●' : '✕'}
                </button>
              </div>
            );
          })}
        </div>

        {error && (
          <p className="border-b border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-err)]">{error}</p>
        )}

        {conflict && conflict === files.active && (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-wait)]/15 px-3 py-1.5 text-xs text-[var(--color-text)]">
            <span className="flex-1">
              <strong>{baseName(conflict)}</strong> changed on disk since you opened it.
            </span>
            <button type="button" onClick={() => void reload(conflict)}
              className="rounded px-2 py-0.5 ring-1 ring-[var(--color-border)] hover:bg-[var(--color-border)]">
              Reload from disk
            </button>
            <button type="button" onClick={() => void save(true)}
              className="rounded bg-[var(--color-wait)] px-2 py-0.5 font-medium text-black">
              Overwrite
            </button>
            <button type="button" onClick={() => setConflict(null)}
              className="px-1 text-[var(--color-muted)] hover:text-[var(--color-text)]" aria-label="dismiss">
              ✕
            </button>
          </div>
        )}

        <div className="relative min-h-0 flex-1">
          {/* Always mounted: unmounting Monaco would throw away every open model. */}
          <div className={showEditor ? 'h-full' : 'hidden'}>
            <MonacoView
              ref={monaco}
              scope={scope}
              onDirtyChange={(path, dirty) => setFiles((s) => setDirty(s, path, dirty))}
              onSave={() => void save()}
              onQuickOpen={() => setQuickOpen(true)}
              onSearch={showSearch}
              onReplace={showReplace}
            />
          </div>
          {unopenable && (
            <div className="space-y-2 p-4 text-sm">
              <p className="text-[var(--color-muted)]">{unopenable.message}</p>
              <button
                type="button"
                onClick={() => void editor.openInOS(rootId, unopenable.path).catch((e) => setError(message(e)))}
                className="rounded px-3 py-1.5 text-xs ring-1 ring-[var(--color-border)] hover:bg-[var(--color-border)]"
              >
                Open with the system app
              </button>
            </div>
          )}
          {!activeFile && !unopenable && (
            <p className="p-4 text-sm text-[var(--color-muted)]">
              Pick a file on the left, press <kbd>Ctrl</kbd>+<kbd>P</kbd> to find one, or{' '}
              <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> to search inside files.
            </p>
          )}
        </div>
      </section>

      {quickOpen && (
        <QuickOpen listAll={listAll} onPick={(p) => void open(p)} onClose={() => { setQuickOpen(false); monaco.current?.focus(); }} />
      )}
    </div>
  );
}
