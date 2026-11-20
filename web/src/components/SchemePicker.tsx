'use client';

import { useEffect, useState } from 'react';
import { SCHEMES, applyScheme, loadSchemeId, schemeById, setSchemeId } from '@/lib/schemes';

/** Terminal colour schemes, listed with their palette like Windows Terminal. */
export function SchemePicker() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const id = loadSchemeId();
    setCurrent(id);
    applyScheme(schemeById(id));
  }, []);

  function choose(id: string) {
    setCurrent(id);
    setSchemeId(id);   // notifies open terminals so they restyle at once
    setOpen(false);
  }

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Terminal colour scheme"
        aria-label="edit terminal colours"
        className="rounded px-2 py-1.5 text-sm text-[var(--color-on-bg-muted)] hover:text-[var(--color-on-bg)]"
      >
        ✎
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="terminal colour schemes"
          // Opens down and to the left: the button sits inside the ⚙ menu, which
          // hangs from the top bar's right end, so opening up or rightward would
          // put the panel off-screen.
          className="absolute right-0 top-full z-40 mt-1 w-72 rounded border border-[var(--color-border)] bg-[var(--color-panel)] p-2 shadow-lg"
        >
          <p className="px-1 pb-2 text-xs text-[var(--color-muted)]">Terminal colour scheme</p>
          <ul className="max-h-80 space-y-1 overflow-y-auto">
            {SCHEMES.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => choose(s.id)}
                  aria-pressed={current === s.id}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${
                    current === s.id ? 'bg-white/10' : 'hover:bg-white/5'
                  }`}
                >
                  <span
                    className="flex shrink-0 rounded-sm border border-black/40 p-0.5"
                    style={{ background: s.background }}
                    aria-hidden
                  >
                    {s.ansi.slice(0, 8).map((c, i) => (
                      <span key={i} className="h-3 w-1.5" style={{ background: c }} />
                    ))}
                  </span>
                  <span className="truncate font-mono text-xs">{s.name}</span>
                  {current === s.id && (
                    <span className="ml-auto shrink-0 text-xs text-[var(--color-accent)]">✓</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
