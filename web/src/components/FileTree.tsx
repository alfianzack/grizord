'use client';

import { useCallback, useEffect, useState } from 'react';
import type { EditorEntry } from '@grid-agent/shared';

/**
 * The explorer. Folders load when expanded, not up front: a repo's full tree
 * can be tens of thousands of entries, and nobody opens most of them.
 *
 * There is no file watcher. Refresh re-reads every folder currently expanded,
 * and the owner bumps `refreshToken` after its own create / rename / delete.
 */
export function FileTree({
  list, refreshToken, activePath, selected, onSelect, onOpen, onRename, onDelete,
}: {
  list: (dir: string) => Promise<EditorEntry[]>;
  refreshToken: number;
  activePath: string | null;
  selected: EditorEntry | null;
  onSelect: (entry: EditorEntry) => void;
  onOpen: (path: string) => void;
  onRename: (entry: EditorEntry) => void;
  onDelete: (entry: EditorEntry) => void;
}) {
  const [children, setChildren] = useState<Record<string, EditorEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (dir: string) => {
    try {
      const entries = await list(dir);
      setChildren((c) => ({ ...c, [dir]: entries }));
      setError(null);
    } catch (e) {
      // A folder deleted outside Grid Agent: collapse it rather than keep failing.
      if (dir) setExpanded((x) => { const n = new Set(x); n.delete(dir); return n; });
      else setError(e instanceof Error ? e.message : String(e));
    }
  }, [list]);

  // Reads every expanded folder — on mount, and again on each refresh.
  useEffect(() => {
    for (const dir of expanded) void load(dir);
    // `expanded` is read, not watched: expanding one folder loads just that one.
  }, [load, refreshToken]);

  function toggle(entry: EditorEntry) {
    onSelect(entry);
    if (!entry.isDir) { onOpen(entry.path); return; }
    setExpanded((x) => {
      const n = new Set(x);
      if (n.has(entry.path)) n.delete(entry.path);
      else { n.add(entry.path); void load(entry.path); }
      return n;
    });
  }

  function rows(dir: string, depth: number): React.ReactNode {
    return (children[dir] ?? []).map((entry) => {
      const open = expanded.has(entry.path);
      const isSelected = selected?.path === entry.path;
      const isActive = activePath === entry.path;
      return (
        <div key={entry.path}>
          <div
            className={`group flex items-center gap-1 rounded pr-1 text-sm ${
              isSelected ? 'bg-[var(--color-border)]' : 'hover:bg-[var(--color-border)]/50'
            } ${isActive ? 'text-[var(--color-accent)]' : 'text-[var(--color-text)]'}`}
            style={{ paddingLeft: `${depth * 12 + 4}px` }}
          >
            <button
              type="button"
              onClick={() => toggle(entry)}
              className="flex min-w-0 flex-1 items-center gap-1 py-0.5 text-left"
              title={entry.path}
            >
              <span aria-hidden="true" className="w-3 shrink-0 text-xs text-[var(--color-muted)]">
                {entry.isDir ? (open ? '▾' : '▸') : ''}
              </span>
              <span className="truncate">{entry.name}</span>
            </button>
            <button
              type="button"
              onClick={() => onRename(entry)}
              aria-label={`rename ${entry.name}`}
              title="Rename"
              className="hidden text-xs text-[var(--color-muted)] hover:text-[var(--color-text)] group-hover:inline"
            >
              ✎
            </button>
            <button
              type="button"
              onClick={() => onDelete(entry)}
              aria-label={`delete ${entry.name}`}
              title="Move to Recycle Bin"
              className="hidden text-xs text-[var(--color-muted)] hover:text-[var(--color-err)] group-hover:inline"
            >
              ✕
            </button>
          </div>
          {entry.isDir && open && rows(entry.path, depth + 1)}
        </div>
      );
    });
  }

  if (error) return <p className="p-2 text-xs text-[var(--color-err)]">{error}</p>;
  return <div role="tree" aria-label="files">{rows('', 0)}</div>;
}
