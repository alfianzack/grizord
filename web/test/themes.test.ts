import { describe, it, expect, beforeEach } from 'vitest';
import {
  THEMES, THEME_KEY, DEFAULT_THEME_ID,
  themeById, nextThemeId, loadThemeId, saveThemeId, applyTheme,
} from '@/lib/themes';
import {
  SCHEMES, SCHEME_KEY, DEFAULT_SCHEME_ID,
  schemeById, loadSchemeId, setSchemeId, subscribeScheme, xtermTheme, applyScheme,
} from '@/lib/schemes';

beforeEach(() => { localStorage.clear(); });

describe('Grid Agent themes', () => {
  it('ships seven, one of them light', () => {
    expect(THEMES).toHaveLength(7);
    expect(themeById('light').panel).toBe('#ffffff');
    expect(themeById('light').text).toBe('#111111');
  });

  it('defaults to the claude theme', () => {
    expect(DEFAULT_THEME_ID).toBe('claude');
    expect(loadThemeId()).toBe('claude');
    expect(themeById('claude').bg).toBe('#262624');
    expect(themeById('navy').bg).toBe('#16233d');
  });

  it('keeps a saved navy choice', () => {
    saveThemeId('navy');
    expect(loadThemeId()).toBe('navy');
  });

  it('writes --color-sidebar, falling back to bg', () => {
    const a = document.createElement('div');
    applyTheme(themeById('claude'), a);
    expect(a.style.getPropertyValue('--color-sidebar')).toBe('#1f1e1d');
    const b = document.createElement('div');
    applyTheme(themeById('navy'), b);
    expect(b.style.getPropertyValue('--color-sidebar')).toBe('#16233d');
  });

  it('gives every theme its own on-page text colour', () => {
    // A single hardcoded ink colour cannot serve both a dark page and a bright
    // one — this is what stops Ember's dark text landing on Navy.
    for (const t of THEMES) {
      expect(t.onBg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(t.onBgMuted).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(themeById('ember').onBg).not.toBe(themeById('navy').onBg);
  });

  it('cycles through every theme and wraps', () => {
    const seen: string[] = [];
    let id = DEFAULT_THEME_ID;
    for (let i = 0; i < THEMES.length; i++) {
      seen.push(id);
      id = nextThemeId(id);
    }
    expect(new Set(seen).size).toBe(THEMES.length);
    expect(id).toBe(DEFAULT_THEME_ID); // wrapped back round
  });

  it('falls back to the first theme for an unknown id', () => {
    expect(themeById('nope').id).toBe(THEMES[0].id);
    expect(nextThemeId('nope')).toBe(THEMES[0].id);
  });

  it('round-trips the choice', () => {
    saveThemeId('plum');
    expect(loadThemeId()).toBe('plum');
  });

  it('ignores a stored theme that no longer exists', () => {
    localStorage.setItem(THEME_KEY, 'retired-theme');
    expect(loadThemeId()).toBe(DEFAULT_THEME_ID);
  });

  it('writes every token onto the element, so one assignment restyles the app', () => {
    const el = document.createElement('div');
    applyTheme(themeById('forest'), el);
    expect(el.style.getPropertyValue('--color-bg')).toBe('#0f2018');
    expect(el.style.getPropertyValue('--color-on-bg')).toBe('#e4f0e8');
    expect(el.style.getPropertyValue('--color-accent')).toBe('#4ade80');
  });
});

describe('terminal colour schemes', () => {
  it('ships a set in the Windows Terminal shape', () => {
    expect(SCHEMES.length).toBeGreaterThanOrEqual(6);
    for (const s of SCHEMES) {
      expect(s.ansi).toHaveLength(16);
      expect(s.background).toMatch(/^#[0-9a-f]{6}$/i);
      expect(s.foreground).toMatch(/^#[0-9a-f]{6}$/i);
      expect(s.cursor).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('maps a scheme onto the keys xterm expects', () => {
    const t = xtermTheme(schemeById('campbell'));
    expect(t.background).toBe('#0C0C0C');
    expect(t.red).toBe('#C50F1F');
    expect(t.brightWhite).toBe('#F2F2F2');
    expect(Object.keys(t)).toHaveLength(19); // bg, fg, cursor + 16 ansi
  });

  it('round-trips the choice', () => {
    setSchemeId('solarized-dark');
    expect(loadSchemeId()).toBe('solarized-dark');
  });

  it('ignores a stored scheme that no longer exists', () => {
    localStorage.setItem(SCHEME_KEY, 'gone');
    expect(loadSchemeId()).toBe(DEFAULT_SCHEME_ID);
  });

  it('notifies open terminals so they restyle without being reopened', () => {
    const seen: string[] = [];
    const off = subscribeScheme((id) => seen.push(id));
    setSchemeId('tango-dark');
    expect(seen).toEqual(['tango-dark']);
    off();
    setSchemeId('vintage');
    expect(seen).toEqual(['tango-dark']);
  });

  it('keeps notifying the other subscribers when one throws', () => {
    const off1 = subscribeScheme(() => { throw new Error('bad'); });
    const seen: string[] = [];
    const off2 = subscribeScheme((id) => seen.push(id));
    expect(() => setSchemeId('dark-plus')).not.toThrow();
    expect(seen).toEqual(['dark-plus']);
    off1(); off2();
  });

  it('publishes the scheme background so the pane frame matches the shell', () => {
    const root = document.createElement('div');
    applyScheme(schemeById('solarized-dark'), root);
    expect(root.style.getPropertyValue('--terminal-bg'))
      .toBe(schemeById('solarized-dark').background);
  });

  it('republishes the background when the scheme changes', () => {
    setSchemeId('campbell-powershell');
    expect(document.documentElement.style.getPropertyValue('--terminal-bg'))
      .toBe(schemeById('campbell-powershell').background);
  });
});
