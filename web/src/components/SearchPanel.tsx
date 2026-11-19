'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  EditorReplaceResult, EditorReplaceTarget, EditorSearchFile, EditorSearchHit, EditorSearchOptions,
  EditorSearchResult,
} from '@grid-agent/shared';
import { replacementFor, searchRegex } from '@grid-agent/shared/src/search';

/** Waits for a pause in typing: every search walks and reads the whole folder. */
const DEBOUNCE_MS = 300;

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export type SearchFn = (
  query: string, opts: EditorSearchOptions, onProgress: (files: EditorSearchFile[]) => void,
) => Promise<EditorSearchResult>;

export type ReplaceFn = (
  query: string, opts: EditorSearchOptions, replace: string, preserveCase: boolean,
  targets: EditorReplaceTarget[],
) => Promise<EditorReplaceResult>;

/**
 * Ctrl+Shift+F: search the text of every file in the folder, VS Code style.
 * Results stream in while the walk is still going. "Files to include" narrows
 * it to particular files — `*.ts`, `src/**`, or just part of a path — and
 * "files to exclude" takes the same patterns.
 *
 * Ctrl+Shift+H (or the chevron) opens Replace: each hit previews what it would
 * become, and can be replaced on its own, per file, or all at once.
 */
export function SearchPanel({
  search, replace, onPick, focusToken, replaceToken,
}: {
  search: SearchFn;
  replace: ReplaceFn;
  onPick: (path: string, line: number, column: number, length: number) => void;
  /** Bumped by the owner to put the cursor back in the query box. */
  focusToken: number;
  /** Bumped by the owner to open Replace and put the cursor in it. */
  replaceToken: number;
}) {
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [replaceText, setReplaceText] = useState('');
  const [preserveCase, setPreserveCase] = useState(false);
  const [result, setResult] = useState<EditorSearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  /** Bumped after a replace, so the results show what is left. */
  const [rerun, setRerun] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  /** Only the latest search may write its answer; a slow earlier one must not. */
  const seq = useRef(0);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusToken]);

  useEffect(() => {
    if (replaceToken === 0) return;
    setShowReplace(true);
    // After the render that shows the box.
    setTimeout(() => { replaceInput.current?.focus(); replaceInput.current?.select(); }, 0);
  }, [replaceToken]);

  const opts = useMemo<EditorSearchOptions>(
    () => ({ matchCase, wholeWord, regex, include, exclude }),
    [matchCase, wholeWord, regex, include, exclude],
  );

  useEffect(() => {
    const id = ++seq.current;
    if (!query) { setResult(null); setError(null); setBusy(false); return; }
    setBusy(true);
    const timer = setTimeout(() => {
      setResult({ files: [], truncated: false });
      setCollapsed(new Set());
      setError(null);
      search(query, opts, (files) => {
        if (id === seq.current) setResult((r) => ({ files: [...(r?.files ?? []), ...files], truncated: false }));
      }).then(
        (r) => { if (id === seq.current) setResult(r); },
        (e: unknown) => { if (id === seq.current) { setResult(null); setError(message(e)); } },
      ).finally(() => { if (id === seq.current) setBusy(false); });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, query, opts, rerun]);

  // A notice is about the last replace; a new query makes it stale.
  useEffect(() => { setNotice(null); }, [query, opts]);

  /** The query's regex, for previewing what a hit becomes. Null when invalid. */
  const previewRx = useMemo(() => {
    if (!query) return null;
    try { return searchRegex(query, opts); } catch { return null; }
  }, [query, opts]);

  function previewReplacement(h: EditorSearchHit): string {
    if (!previewRx) return replaceText;
    previewRx.lastIndex = h.previewOffset;
    const m = previewRx.exec(h.preview);
    return m && m.index === h.previewOffset
      ? replacementFor(m, replaceText, regex, preserveCase)
      : replaceText;
  }

  const files = result?.files ?? [];
  const hitCount = files.reduce((n, f) => n + f.hits.length, 0);
  const canReplace = showReplace && !busy && !replacing && hitCount > 0;

  async function runReplace(targets: EditorReplaceTarget[], confirmText?: string) {
    if (!query || targets.length === 0) return;
    if (confirmText && !window.confirm(confirmText)) return;
    setReplacing(true);
    setNotice(null);
    try {
      const r = await replace(query, opts, replaceText, preserveCase, targets);
      const parts = [`Replaced ${plural(r.replaced, 'occurrence')} across ${plural(r.files, 'file')}.`];
      for (const s of r.skipped) parts.push(`Skipped ${s.path}: ${s.reason}.`);
      setNotice(parts.join(' '));
    } catch (e) {
      setNotice(`Replace failed: ${message(e)}`);
    } finally {
      setReplacing(false);
      setRerun((n) => n + 1);
    }
  }

  function replaceAll() {
    if (!canReplace) return;
    const shown = `${plural(hitCount, 'occurrence')} across ${plural(files.length, 'file')}`;
    const more = result?.truncated ? ' Only the results shown are replaced; the search stopped early.' : '';
    void runReplace(
      files.map((f) => ({ path: f.path })),
      `Replace ${shown} with "${replaceText}"?${more}`,
    );
  }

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
  const rowAction =
    'shrink-0 rounded px-1 text-xs text-[var(--color-muted)] opacity-0 hover:text-[var(--color-text)] focus:opacity-100 group-hover:opacity-100 disabled:hidden';

  let status: string | null = null;
  if (!error && (busy || result)) {
    const counts = hitCount === 0 ? null : `${plural(hitCount, 'result')} in ${plural(files.length, 'file')}`;
    if (busy) status = counts ? `Searching… ${counts}` : 'Searching…';
    else status = (counts ?? 'No results') + (result?.truncated ? ' — stopped early, narrow the search' : '');
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-1 border-b border-[var(--color-border)] p-2">
        <button
          type="button"
          title="Toggle Replace (Ctrl+Shift+H)"
          aria-label="toggle replace"
          aria-expanded={showReplace}
          onClick={() => setShowReplace((v) => !v)}
          className="w-4 shrink-0 rounded text-xs text-[var(--color-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)]"
        >
          {showReplace ? '⌄' : '›'}
        </button>
        <div className="min-w-0 flex-1 space-y-1.5">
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
          {showReplace && (
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <input
                  ref={replaceInput}
                  aria-label="replace text"
                  placeholder="Replace"
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.ctrlKey && e.altKey) { e.preventDefault(); replaceAll(); }
                  }}
                  className={`${field} pr-8`}
                />
                <div className="absolute inset-y-0 right-1 flex items-center">
                  <button type="button" title="Preserve case" aria-label="preserve case" aria-pressed={preserveCase}
                    onClick={() => setPreserveCase((v) => !v)} className={flag(preserveCase)}>AB</button>
                </div>
              </div>
              <button
                type="button"
                title="Replace All (Ctrl+Alt+Enter)"
                aria-label="replace all"
                disabled={!canReplace}
                onClick={replaceAll}
                className="shrink-0 rounded px-1 text-sm text-[var(--color-muted)] hover:bg-[var(--color-border)] hover:text-[var(--color-text)] disabled:opacity-40 disabled:hover:bg-transparent"
              >
                ⇄
              </button>
            </div>
          )}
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
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-1 text-sm">
        {error && <p className="px-1 py-1 text-xs text-[var(--color-err)]">{error}</p>}
        {status && <p className="px-1 py-1 text-xs text-[var(--color-muted)]">{status}</p>}
        {notice && <p role="status" className="px-1 py-1 text-xs text-[var(--color-text)]">{notice}</p>}
        {files.map((f) => {
          const slash = f.path.lastIndexOf('/');
          const open = !collapsed.has(f.path);
          return (
            <div key={f.path}>
              <div className="group flex items-center rounded hover:bg-[var(--color-border)]">
                <button
                  type="button"
                  onClick={() => toggle(f.path)}
                  title={f.path}
                  className="flex min-w-0 flex-1 items-baseline gap-1.5 px-1 py-0.5 text-left"
                >
                  <span className="w-3 shrink-0 text-xs text-[var(--color-muted)]">{open ? '▾' : '▸'}</span>
                  <span className="shrink-0 text-[var(--color-text)]">{f.path.slice(slash + 1)}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-[var(--color-muted)]">{f.path.slice(0, Math.max(slash, 0))}</span>
                </button>
                {showReplace && (
                  <button
                    type="button"
                    title="Replace All in file"
                    aria-label={`replace all in ${f.path}`}
                    disabled={!canReplace}
                    onClick={() => void runReplace([{ path: f.path }])}
                    className={rowAction}
                  >
                    ⇄
                  </button>
                )}
                <span className="mr-1 shrink-0 rounded-full bg-[var(--color-border)] px-1.5 text-xs text-[var(--color-text)]">{f.hits.length}</span>
              </div>
              {open && (
                <ul>
                  {f.hits.map((h) => {
                    const before = h.preview.slice(0, h.previewOffset).trimStart();
                    const match = h.preview.slice(h.previewOffset, h.previewOffset + h.length);
                    const after = h.preview.slice(h.previewOffset + h.length);
                    return (
                      <li key={`${h.line}:${h.column}`} className="group flex items-center rounded hover:bg-[var(--color-border)]">
                        <button
                          type="button"
                          onClick={() => onPick(f.path, h.line, h.column, h.length)}
                          title={`${f.path}:${h.line}`}
                          className="flex min-w-0 flex-1 gap-2 py-0.5 pl-5 pr-1 text-left font-mono text-xs"
                        >
                          <span className="shrink-0 text-[var(--color-muted)]">{h.line}</span>
                          <span className="truncate text-[var(--color-text)]">
                            {before}
                            {showReplace ? (
                              <>
                                <del className="bg-[var(--color-err)]/20 text-[var(--color-err)]">{match}</del>
                                <ins className="bg-[var(--color-accent)]/20 no-underline">{previewReplacement(h)}</ins>
                              </>
                            ) : (
                              <mark className="rounded-sm bg-[var(--color-accent)]/30 text-inherit">{match}</mark>
                            )}
                            {after}
                          </span>
                        </button>
                        {showReplace && (
                          <button
                            type="button"
                            title="Replace"
                            aria-label={`replace ${f.path}:${h.line}:${h.column}`}
                            disabled={!canReplace}
                            onClick={() => void runReplace([{
                              path: f.path, hits: [{ line: h.line, column: h.column, length: h.length }],
                            }])}
                            className={rowAction}
                          >
                            ⇄
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
