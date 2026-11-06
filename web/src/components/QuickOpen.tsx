'use client';

import { useEffect, useMemo, useState } from 'react';
import { fuzzyFilter } from '@/lib/fuzzy';

/** Ctrl+P: type part of a path, Enter opens it. Esc or a click outside closes. */
export function QuickOpen({
  listAll, onPick, onClose,
}: {
  listAll: () => Promise<string[]>;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  // Read fresh each time it opens — with no watcher, a cached list goes stale.
  useEffect(() => {
    listAll().then(setPaths, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [listAll]);

  const matches = useMemo(() => fuzzyFilter(paths ?? [], query), [paths, query]);
  useEffect(() => { setIndex(0); }, [query]);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, matches.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
    if (e.key === 'Enter' && matches[index]) { e.preventDefault(); onPick(matches[index]); }
  }

  return (
    <div className="absolute inset-0 z-20 flex justify-center bg-black/30 pt-12" onMouseDown={onClose}>
      <div
        className="h-fit w-[36rem] max-w-[90%] rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-2 shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <input
          autoFocus
          aria-label="go to file"
          placeholder="Go to file…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          className="w-full rounded bg-[var(--color-bg)] px-2 py-1.5 text-sm text-[var(--color-text)] outline-none ring-1 ring-[var(--color-accent)]"
        />
        <ul role="listbox" className="mt-1 max-h-80 overflow-y-auto">
          {error && <li className="px-2 py-1 text-xs text-[var(--color-err)]">{error}</li>}
          {!error && paths === null && <li className="px-2 py-1 text-xs text-[var(--color-muted)]">Loading…</li>}
          {!error && paths !== null && matches.length === 0 && (
            <li className="px-2 py-1 text-xs text-[var(--color-muted)]">No matching files</li>
          )}
          {matches.map((path, i) => {
            const slash = path.lastIndexOf('/');
            return (
              <li key={path} role="option" aria-selected={i === index}>
                <button
                  type="button"
                  onClick={() => onPick(path)}
                  onMouseEnter={() => setIndex(i)}
                  className={`flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-sm ${
                    i === index ? 'bg-[var(--color-border)]' : ''
                  }`}
                >
                  <span className="text-[var(--color-text)]">{path.slice(slash + 1)}</span>
                  <span className="truncate text-xs text-[var(--color-muted)]">{path.slice(0, Math.max(slash, 0))}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
