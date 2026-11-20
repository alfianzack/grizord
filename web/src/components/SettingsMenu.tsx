'use client';

import { useEffect, useRef, useState } from 'react';
import { SchemePicker } from '@/components/SchemePicker';
import { THEMES, applyTheme, loadThemeId, saveThemeId, themeById } from '@/lib/themes';

/** ⚙ popover: Grid Agent theme, terminal colours and the Agents (SDK) page. */
export function SettingsMenu({ onOpenAgents }: { onOpenAgents: () => void }) {
  const [open, setOpen] = useState(false);
  const [themeId, setThemeId] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  // Read on mount, not during render: localStorage would differ between the
  // prerendered HTML and the client, which React treats as a hydration error.
  useEffect(() => {
    const id = loadThemeId();
    setThemeId(id);
    applyTheme(themeById(id));
  }, []);

  useEffect(() => {
    if (!open) return;
    // Every view's top bar has its own menu, so another one may have changed
    // the theme since this one last looked.
    setThemeId(loadThemeId());
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function choose(id: string) {
    setThemeId(id);
    saveThemeId(id);
    applyTheme(themeById(id));
  }

  const current = themeId ?? 'claude';

  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Settings"
        aria-label="settings"
        aria-haspopup="menu"
        aria-expanded={open}
        className="rounded px-2 py-1.5 text-sm text-[var(--color-on-bg-muted)] hover:text-[var(--color-on-bg)]"
      >
        ⚙
      </button>

      {open && (
        <div
          role="menu"
          // Opens downward and leftward: the button sits at the top bar's right end.
          className="absolute right-0 top-full z-30 mt-1 w-56 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] py-1 shadow-lg"
        >
          <p className="px-3 pb-1 pt-1.5 text-xs text-[var(--color-muted)]">Theme</p>
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitemradio"
              aria-checked={current === t.id}
              onClick={() => choose(t.id)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-[var(--color-border)]"
            >
              <span
                className="h-3 w-3 shrink-0 rounded-full border border-[var(--color-border)]"
                style={{ background: t.accent }}
                aria-hidden
              />
              <span>{t.name}</span>
              {current === t.id && (
                <span className="ml-auto text-[var(--color-accent)]" aria-hidden>✓</span>
              )}
            </button>
          ))}
          <div className="my-1 flex items-center justify-between border-t border-[var(--color-border)] px-3 pt-1 text-xs text-[var(--color-muted)]">
            <span>Terminal colours</span>
            <SchemePicker />
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => { onOpenAgents(); setOpen(false); }}
            className="block w-full border-t border-[var(--color-border)] px-3 py-1.5 text-left text-xs hover:bg-[var(--color-border)]"
          >
            Agents (SDK)
          </button>
        </div>
      )}
    </div>
  );
}
