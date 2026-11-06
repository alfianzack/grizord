'use client';

/**
 * Terminal colour schemes, in the shape Windows Terminal uses: sixteen ANSI
 * colours plus background, foreground and cursor.
 *
 * Deliberately separate from the Grid Agent theme — changing the app's colour never
 * touches what a shell looks like, and vice versa.
 */

export interface TerminalScheme {
  id: string;
  name: string;
  background: string;
  foreground: string;
  cursor: string;
  /** black, red, green, yellow, blue, magenta, cyan, white, then the 8 bright. */
  ansi: [
    string, string, string, string, string, string, string, string,
    string, string, string, string, string, string, string, string,
  ];
}

export const SCHEMES: TerminalScheme[] = [
  {
    id: 'campbell', name: 'Campbell',
    background: '#0C0C0C', foreground: '#CCCCCC', cursor: '#FFFFFF',
    ansi: [
      '#0C0C0C', '#C50F1F', '#13A10E', '#C19C00', '#0037DA', '#881798', '#3A96DD', '#CCCCCC',
      '#767676', '#E74856', '#16C60C', '#F9F1A5', '#3B78FF', '#B4009E', '#61D6D6', '#F2F2F2',
    ],
  },
  {
    id: 'campbell-powershell', name: 'Campbell Powershell',
    background: '#012456', foreground: '#CCCCCC', cursor: '#FFFFFF',
    ansi: [
      '#0C0C0C', '#C50F1F', '#13A10E', '#C19C00', '#0037DA', '#881798', '#3A96DD', '#CCCCCC',
      '#767676', '#E74856', '#16C60C', '#F9F1A5', '#3B78FF', '#B4009E', '#61D6D6', '#F2F2F2',
    ],
  },
  {
    id: 'one-half-dark', name: 'One Half Dark',
    background: '#282C34', foreground: '#DCDFE4', cursor: '#DCDFE4',
    ansi: [
      '#282C34', '#E06C75', '#98C379', '#E5C07B', '#61AFEF', '#C678DD', '#56B6C2', '#DCDFE4',
      '#5A6374', '#E06C75', '#98C379', '#E5C07B', '#61AFEF', '#C678DD', '#56B6C2', '#DCDFE4',
    ],
  },
  {
    id: 'solarized-dark', name: 'Solarized Dark',
    background: '#002B36', foreground: '#839496', cursor: '#93A1A1',
    ansi: [
      '#073642', '#DC322F', '#859900', '#B58900', '#268BD2', '#D33682', '#2AA198', '#EEE8D5',
      '#002B36', '#CB4B16', '#586E75', '#657B83', '#839496', '#6C71C4', '#93A1A1', '#FDF6E3',
    ],
  },
  {
    id: 'dark-plus', name: 'Dark+',
    background: '#1E1E1E', foreground: '#CCCCCC', cursor: '#FFFFFF',
    ansi: [
      '#000000', '#CD3131', '#0DBC79', '#E5E510', '#2472C8', '#BC3FBC', '#11A8CD', '#E5E5E5',
      '#666666', '#F14C4C', '#23D18B', '#F5F543', '#3B8EEA', '#D670D6', '#29B8DB', '#E5E5E5',
    ],
  },
  {
    id: 'tango-dark', name: 'Tango Dark',
    background: '#000000', foreground: '#D3D7CF', cursor: '#FFFFFF',
    ansi: [
      '#000000', '#CC0000', '#4E9A06', '#C4A000', '#3465A4', '#75507B', '#06989A', '#D3D7CF',
      '#555753', '#EF2929', '#8AE234', '#FCE94F', '#729FCF', '#AD7FA8', '#34E2E2', '#EEEEEC',
    ],
  },
  {
    id: 'vintage', name: 'Vintage',
    background: '#000000', foreground: '#C0C0C0', cursor: '#C0C0C0',
    ansi: [
      '#000000', '#800000', '#008000', '#808000', '#000080', '#800080', '#008080', '#C0C0C0',
      '#808080', '#FF0000', '#00FF00', '#FFFF00', '#0000FF', '#FF00FF', '#00FFFF', '#FFFFFF',
    ],
  },
  {
    // White page, black ink. The ANSI colours are One Half Light's, darkened
    // where needed so coloured output stays readable on white.
    id: 'light', name: 'Light',
    background: '#FFFFFF', foreground: '#000000', cursor: '#000000',
    ansi: [
      '#000000', '#C91B00', '#00A600', '#9A6700', '#0451A5', '#A626A4', '#0184BC', '#6E6E6E',
      '#4F525D', '#E45649', '#2E8B2E', '#B07A00', '#2563EB', '#C33AC3', '#0997B3', '#3C3C3C',
    ],
  },
];

export const SCHEME_KEY = 'grid-agent.terminalScheme.v1';
export const DEFAULT_SCHEME_ID = 'campbell';

export function schemeById(id: string): TerminalScheme {
  return SCHEMES.find((s) => s.id === id) ?? SCHEMES[0];
}

export function loadSchemeId(): string {
  try {
    const id = localStorage.getItem(SCHEME_KEY);
    return id && SCHEMES.some((s) => s.id === id) ? id : DEFAULT_SCHEME_ID;
  } catch {
    return DEFAULT_SCHEME_ID;
  }
}

export function saveSchemeId(id: string): void {
  try {
    localStorage.setItem(SCHEME_KEY, id);
  } catch { /* preference only */ }
}

/** The xterm theme object for a scheme. */
export function xtermTheme(scheme: TerminalScheme): Record<string, string> {
  const [
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow,
    brightBlue, brightMagenta, brightCyan, brightWhite,
  ] = scheme.ansi;
  return {
    background: scheme.background,
    foreground: scheme.foreground,
    cursor: scheme.cursor,
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow,
    brightBlue, brightMagenta, brightCyan, brightWhite,
  };
}

/**
 * Publishes the scheme background as a CSS token.
 *
 * The frame a pane sits in is drawn by CSS, not xterm. Pinning it to black
 * would put a black gutter around a Solarized pane, so it follows the scheme.
 */
export function applyScheme(scheme: TerminalScheme, root?: HTMLElement): void {
  const el = root ?? document.documentElement;
  el.style.setProperty('--terminal-bg', scheme.background);
}

// ---------------------------------------------------------------- live updates

type Listener = (id: string) => void;
const listeners = new Set<Listener>();

/**
 * Terminals already on screen must restyle when the scheme changes. Without
 * this the picker would appear to do nothing until you opened a new shell.
 */
export function subscribeScheme(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function setSchemeId(id: string): void {
  saveSchemeId(id);
  applyScheme(schemeById(id));
  for (const cb of listeners) {
    try { cb(id); } catch { /* a bad subscriber must not break the picker */ }
  }
}
