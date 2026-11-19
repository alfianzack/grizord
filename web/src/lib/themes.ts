'use client';

/**
 * Grid Agent's own colour, independent of the terminal colour schemes.
 *
 * Each theme carries its own ON-PAGE text colours. The page background can be
 * dark or bright depending on the theme, so a single hardcoded ink colour was
 * never going to work — Ember needs dark text where Navy needs light.
 */

export interface Theme {
  id: string;
  name: string;
  bg: string;
  /** Sidebar surface; falls back to bg. */
  sidebar?: string;
  panel: string;
  border: string;
  text: string;
  muted: string;
  /** Text sitting directly on the page background, not on a panel. */
  onBg: string;
  onBgMuted: string;
  accent: string;
  run: string;
  wait: string;
  err: string;
  /** A bright panel: Monaco switches to its light base so syntax colours stay readable. */
  light?: boolean;
}

export const THEMES: Theme[] = [
  {
    id: 'claude', name: 'Claude',
    bg: '#262624', sidebar: '#1f1e1d', panel: '#30302e', border: '#3a3936',
    text: '#e8e6dc', muted: '#a3a198',
    onBg: '#e8e6dc', onBgMuted: '#a3a198',
    accent: '#d97757', run: '#7fb069', wait: '#e0b44c', err: '#e5645a',
  },
  {
    id: 'navy', name: 'Navy',
    bg: '#16233d', panel: '#1e2f4f', border: '#2d4269',
    text: '#e8edf6', muted: '#9fb0cb',
    onBg: '#e8edf6', onBgMuted: '#9fb0cb',
    accent: '#5b9dff', run: '#4ade80', wait: '#fbbf24', err: '#ff6b6b',
  },
  {
    id: 'charcoal', name: 'Charcoal',
    bg: '#0b0b0c', panel: '#141210', border: '#2a231c',
    text: '#ece6df', muted: '#a99b8c',
    onBg: '#ece6df', onBgMuted: '#a99b8c',
    accent: '#8ab4f8', run: '#4ade80', wait: '#fbbf24', err: '#ff6b6b',
  },
  {
    id: 'ember', name: 'Ember',
    bg: '#ff8c1a', panel: '#0e0c0b', border: '#3a2a18',
    text: '#f2ece5', muted: '#a99b8c',
    // The only bright page, so its on-page text is dark ink.
    onBg: '#2a1a06', onBgMuted: '#5c3a0d',
    accent: '#ff8c1a', run: '#ffb454', wait: '#ffd27a', err: '#ff6b6b',
  },
  {
    id: 'forest', name: 'Forest',
    bg: '#0f2018', panel: '#163023', border: '#25493a',
    text: '#e4f0e8', muted: '#94b3a2',
    onBg: '#e4f0e8', onBgMuted: '#94b3a2',
    accent: '#4ade80', run: '#4ade80', wait: '#fbbf24', err: '#ff6b6b',
  },
  {
    id: 'plum', name: 'Plum',
    bg: '#1e1430', panel: '#2a1d44', border: '#40305f',
    text: '#ece5f6', muted: '#ab9bc6',
    onBg: '#ece5f6', onBgMuted: '#ab9bc6',
    accent: '#c084fc', run: '#4ade80', wait: '#fbbf24', err: '#ff6b6b',
  },
  {
    id: 'light', name: 'Light',
    bg: '#f3f4f6', panel: '#ffffff', border: '#d4d7dd',
    text: '#111111', muted: '#5b6270',
    onBg: '#111111', onBgMuted: '#5b6270',
    accent: '#2563eb', run: '#16a34a', wait: '#b45309', err: '#dc2626',
    light: true,
  },
];

export const THEME_KEY = 'grid-agent.theme.v1';
export const DEFAULT_THEME_ID = 'claude';

export function themeById(id: string): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** Wraps at the end, so the button can be pressed forever. */
export function nextThemeId(id: string): string {
  const i = THEMES.findIndex((t) => t.id === id);
  return THEMES[(i === -1 ? 0 : i + 1) % THEMES.length].id;
}

export function loadThemeId(): string {
  try {
    const id = localStorage.getItem(THEME_KEY);
    return id && THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME_ID;
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function saveThemeId(id: string): void {
  try {
    localStorage.setItem(THEME_KEY, id);
  } catch {
    // Losing the preference is survivable; taking the window down is not.
  }
}

/** Writes the theme onto :root so every `var(--color-*)` follows at once. */
export function applyTheme(theme: Theme, root?: HTMLElement): void {
  const el = root ?? (typeof document === 'undefined' ? null : document.documentElement);
  if (!el) return;
  el.style.setProperty('--color-bg', theme.bg);
  el.style.setProperty('--color-sidebar', theme.sidebar ?? theme.bg);
  el.style.setProperty('--color-panel', theme.panel);
  el.style.setProperty('--color-border', theme.border);
  el.style.setProperty('--color-text', theme.text);
  el.style.setProperty('--color-muted', theme.muted);
  el.style.setProperty('--color-on-bg', theme.onBg);
  el.style.setProperty('--color-on-bg-muted', theme.onBgMuted);
  el.style.setProperty('--color-accent', theme.accent);
  el.style.setProperty('--color-run', theme.run);
  el.style.setProperty('--color-wait', theme.wait);
  el.style.setProperty('--color-err', theme.err);
  // Read by Monaco, which picks its light or dark base from it.
  el.style.setProperty('--color-scheme', theme.light ? 'light' : 'dark');
}
