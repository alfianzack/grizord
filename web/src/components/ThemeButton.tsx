'use client';

import { useEffect, useState } from 'react';
import { applyTheme, loadThemeId, nextThemeId, saveThemeId, themeById } from '@/lib/themes';

/** Cycles Grid Agent's colour. Terminal colours are a separate setting. */
export function ThemeButton() {
  const [themeId, setThemeId] = useState<string | null>(null);

  // Read on mount, not during render: localStorage would differ between the
  // prerendered HTML and the client, which React treats as a hydration error.
  useEffect(() => {
    const id = loadThemeId();
    setThemeId(id);
    applyTheme(themeById(id));
  }, []);

  function cycle() {
    const id = nextThemeId(themeId ?? loadThemeId());
    setThemeId(id);
    saveThemeId(id);
    applyTheme(themeById(id));
  }

  const theme = themeById(themeId ?? 'navy');

  return (
    <button
      type="button"
      onClick={cycle}
      title={`Theme: ${theme.name} — click for the next`}
      aria-label="change theme"
      className="shrink-0 rounded px-2 py-1.5 text-sm text-[var(--color-on-bg-muted)] hover:text-[var(--color-on-bg)]"
    >
      ☀
    </button>
  );
}
