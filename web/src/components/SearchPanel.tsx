'use client';

import { useEffect, useRef, useState } from 'react';
import type { EditorSearchOptions, EditorSearchResult } from '@grid-agent/shared';

/** Waits for a pause in typing: every search walks and reads the whole folder. */
const DEBOUNCE_MS = 300;

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Ctrl+Shift+F: search the text of every file in the folder, VS Code style.
 * "Files to include" narrows it to particular files — `*.ts`, `src/**`, or just
 * part of a path — and "files to exclude" takes the same patterns.
 */
export function SearchPanel({
  search, onPick, focusToken,
}: {
  search: (query: string, opts: EditorSearchOptions) => Promise<EditorSearchResult>;
  onPick: (path: string, line: number, column: number, length: number) => void;
  /** Bumped by the owner to put the cursor back in the query box. */
  focusToken: number;
}) {
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [result, setResult] = useState<EditorSearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  /** Only the latest search may write its answer; a slow earlier one must not. */
  const seq = useRef(0);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusToken]);

  useEffect(() => {
    const id = ++seq.current;
    if (!query) { setResult(null); setError(null); setBusy(false); return; }
    setBusy(true);
    const timer = setTimeout(() => {
      search(query, { matchCase, wholeWord, regex, include, exclude }).then(
        (r) => { if (id === seq.current) { setResult(r); setError(null); setCollapsed(new Set()); } },
        (e: unknown) => { if (id === seq.current) { setResult(null); setError(message(e)); } },
      ).finally(() => { if (id === seq.current) setBusy(false); });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, query, matchCase, wholeWord, regex, include, exclude]);

  const hitCount = result?.files.reduce((n, f) => n + f.hits.length, 0) ?? 0;

  function toggle(path: string) {
    setCollapsed((s) => {
      const next = new Set(s);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    });
  }

  const flag = (on: boolean) =>
    `rounded px-1 font-mono text-xs ${on
      ? 'bg-[var(--color-accent)] text-[var(--color-panel)]'
      : 'text-[var(--color-muted)] hover:text-[var(--color-text)]'}`;
  const field =
    'w-full rounded bg-[var(--color-bg)] px-1.5 py-1 text-sm text-[var(--color-text)] outline-none ring-1 ring-[var(--color-border)] focus:ring-[var(--color-accent)]';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-1.5 border-b border-[var(--color-border)] p-2">
        <div className="relative">
          <input
            ref={input}
            aria-label="search text"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${field} pr-16`}
          />
          <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
            <button type="button" title="Match case" aria-label="match case" aria-pressed={matchCase}
              onClick={() => setMatchCase((v) => !v)} className={flag(matchCase)}>Aa</button>
            <button type="button" title="Match whole word" aria-label="match whole word" aria-pressed={wholeWord}
              onClick={() => setWholeWord((v) => !v)} className={flag(wholeWord)}>ab</button>
            <button type="button" title="Use regular expression" aria-label="use regular expression" aria-pressed={regex}
              onClick={() => setRegex((v) => !v)} className={flag(regex)}>.*</button>
          </div>
        </div>
        <input
          aria-label="files to include"
          placeholder="files to include (e.g. *.ts, src/**)"
          value={include}
          onChange={(e) => setInclude(e.target.value)}
          className={field}
        />
        <input
          aria-label="files to exclude"
          placeholder="files to exclude"
          value={exclude}
          onChange={(e) => setExclude(e.target.value)}
          className={field}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-1 text-sm">
        {error && <p className="px-1 py-1 text-xs text-[var(--color-err)]">{error}</p>}
        {!error && busy && <p className="px-1 py-1 text-xs text-[var(--color-muted)]">Searching…</p>}
        {!error && !busy && result && (
          <p className="px-1 py-1 text-xs text-[var(--color-muted)]">
            {hitCount === 0
              ? 'No results'
              : `${hitCount} result${hitCount === 1 ? '' : 's'} in ${result.files.length} file${result.files.length === 1 ? '' : 's'}`}
            {result.truncated && ' — stopped early, narrow the search'}
          </p>
        )}
        {result?.files.map((f) => {
          const slash = f.path.lastIndexOf('/');
          const open = !collapsed.has(f.path);
          return (
            <div key={f.path}>
              <button
                type="button"
                onClick={() => toggle(f.path)}
                title={f.path}
                className="flex w-full items-baseline gap-1.5 rounded px-1 py-0.5 text-left hover:bg-[var(--color-border)]"
              >
                <span className="w-3 shrink-0 text-xs text-[var(--color-muted)]">{open ? '▾' : '▸'}</span>
                <span className="shrink-0 text-[var(--color-text)]">{f.path.slice(slash + 1)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-[var(--color-muted)]">{f.path.slice(0, Math.max(slash, 0))}</span>
                <span className="shrink-0 rounded-full bg-[var(--color-border)] px-1.5 text-xs text-[var(--color-text)]">{f.hits.length}</span>
              </button>
              {open && (
                <ul>
                  {f.hits.map((h) => (
                    <li key={`${h.line}:${h.column}`}>
                      <button
                        type="button"
                        onClick={() => onPick(f.path, h.line, h.column, h.length)}
                        title={`${f.path}:${h.line}`}
                        className="flex w-full gap-2 rounded py-0.5 pl-5 pr-1 text-left font-mono text-xs hover:bg-[var(--color-border)]"
                      >
                        <span className="shrink-0 text-[var(--color-muted)]">{h.line}</span>
                        <span className="truncate text-[var(--color-text)]">{h.preview.trimStart()}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
