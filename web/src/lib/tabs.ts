'use client';

/**
 * Tab state for the desktop window.
 *
 * Pure functions over an immutable state object, persisted to localStorage.
 * Tab layout is per-machine UI state, so it lives here rather than in SQLite —
 * but note that when the SSH tab arrives, its host and key configuration does
 * NOT belong in here. That is configuration to edit and back up, and it wants a
 * real table with the tab referencing it by id.
 */

export type TabKind = 'terminals' | 'agents' | 'connections';

export interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  /** Terminals tabs only; always present so the shape is uniform. */
  terminalIds: string[];
  /**
   * Whether opening a terminal here asks for a folder. Only the first tab does:
   * that is the one you point at a project. Later tabs are for connections and
   * odd jobs, and open straight into your home directory.
   */
  promptForCwd: boolean;
}

export interface TabState {
  tabs: Tab[];
  activeId: string;
}

export const TABS_KEY = 'grizord.tabs.v2';
/** The previous key. Read once to migrate, then left in place. */
export const TABS_KEY_V1 = 'grizord.tabs.v1';

const FIRST_TITLE = 'Agent';
const CONNECTIONS_TITLE = 'Connection';
const DEFAULT_TITLE: Record<TabKind, string> = {
  terminals: 'Terminal',
  agents: 'Agents',
  connections: CONNECTIONS_TITLE,
};

/** Keeps added tabs distinguishable without forcing a rename. */
function uniqueTitle(tabs: Tab[], base: string): string {
  if (!tabs.some((t) => t.title === base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!tabs.some((t) => t.title === candidate)) return candidate;
  }
}

function makeId(): string {
  return `tab-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
}

function makeTab(kind: TabKind, title: string, promptForCwd: boolean): Tab {
  return { id: makeId(), kind, title, terminalIds: [], promptForCwd };
}

/**
 * Agent, Connection, Terminal.
 *
 * The first is the one you point at a project, so it asks for a folder. The
 * second holds saved SSH connections. The third is a scratch shell in your home
 * directory — and it is what `+` adds more of.
 */
export function initialState(): TabState {
  const agent = makeTab('terminals', FIRST_TITLE, true);
  const connection = makeTab('connections', CONNECTIONS_TITLE, false);
  const terminal = makeTab('terminals', DEFAULT_TITLE.terminals, false);
  return { tabs: [agent, connection, terminal], activeId: agent.id };
}

export function addTab(state: TabState, kind: TabKind): TabState {
  const tab = makeTab(kind, uniqueTitle(state.tabs, DEFAULT_TITLE[kind]), false);
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * Closing the last tab is refused: an empty window has no way back, and the
 * new-tab control lives in the tab bar itself.
 */
export function closeTab(state: TabState, id: string): TabState {
  if (state.tabs.length <= 1) return state;
  const index = state.tabs.findIndex((t) => t.id === id);
  if (index === -1) return state;

  const tabs = state.tabs.filter((t) => t.id !== id);
  const activeId = state.activeId === id
    ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? tabs[0].id)
    : state.activeId;
  return { tabs, activeId };
}

export function activateTab(state: TabState, id: string): TabState {
  return state.tabs.some((t) => t.id === id) ? { ...state, activeId: id } : state;
}

export function renameTab(state: TabState, id: string, title: string): TabState {
  const trimmed = title.trim();
  if (!trimmed) return state;
  return {
    ...state,
    tabs: state.tabs.map((t) => (t.id === id ? { ...t, title: trimmed } : t)),
  };
}

/** No-op unless the active tab is a terminals tab. */
export function addTerminalToActive(state: TabState, terminalId: string): TabState {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.id === state.activeId && t.kind === 'terminals' && !t.terminalIds.includes(terminalId)
        ? { ...t, terminalIds: [...t.terminalIds, terminalId] }
        : t,
    ),
  };
}

export function removeTerminal(state: TabState, terminalId: string): TabState {
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.terminalIds.includes(terminalId)
        ? { ...t, terminalIds: t.terminalIds.filter((id) => id !== terminalId) }
        : t,
    ),
  };
}

/**
 * Aligns tab contents with the shells main actually holds.
 *
 * Dropping dead ids is the obvious half. The half that matters is **adopting**
 * a live shell no tab claims: it would otherwise occupy a slot against the
 * 12-shell cap with nothing able to display or close it, and the operator would
 * hit "too many shells open" looking at an empty screen.
 */
export function reconcileTerminals(state: TabState, liveIds: string[]): TabState {
  const live = new Set(liveIds);

  const tabs = state.tabs.map((t) => {
    const kept = t.terminalIds.filter((id) => live.has(id));
    return kept.length === t.terminalIds.length ? t : { ...t, terminalIds: kept };
  });

  const claimed = new Set(tabs.flatMap((t) => t.terminalIds));
  const orphans = liveIds.filter((id) => !claimed.has(id));
  if (!orphans.length) return { ...state, tabs };

  const homeIndex = tabs.findIndex((t) => t.kind === 'terminals');
  if (homeIndex === -1) {
    const home = { ...makeTab('terminals', uniqueTitle(tabs, DEFAULT_TITLE.terminals), false), terminalIds: orphans };
    return { tabs: [...tabs, home], activeId: state.activeId };
  }

  return {
    ...state,
    tabs: tabs.map((t, i) =>
      i === homeIndex ? { ...t, terminalIds: [...t.terminalIds, ...orphans] } : t,
    ),
  };
}

// ---------------------------------------------------------------- persistence

function isTabState(v: unknown): v is TabState {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<TabState>;
  if (!Array.isArray(s.tabs) || typeof s.activeId !== 'string') return false;
  return s.tabs.every((t) =>
    t && typeof t.id === 'string' && typeof t.title === 'string'
    && (t.kind === 'terminals' || t.kind === 'agents' || t.kind === 'connections')
    && Array.isArray(t.terminalIds)
    && typeof t.promptForCwd === 'boolean');
}

/** Titles the old build assigned by itself: 'Connection', 'Connection 2', … */
function wasAutoNamedConnection(title: string): boolean {
  return /^Connection( \d+)?$/.test(title);
}

/**
 * Brings a v1 layout forward.
 *
 * Everything the operator has open is kept — tabs, their terminals, and which
 * one was active. Two things change: a Connection tab is inserted, and tabs the
 * OLD build auto-named 'Connection' are renamed to 'Terminal', because the word
 * now means a saved SSH connection. A title someone typed is never touched.
 */
function migrateV1(raw: string): TabState | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!isTabState(parsed)) return null;
  if (parsed.tabs.length === 0) return null;

  const renamed = parsed.tabs.map((t) =>
    t.kind === 'terminals' && wasAutoNamedConnection(t.title)
      ? { ...t, title: t.title.replace(/^Connection/, 'Terminal') }
      : t);

  const connections = makeTab('connections', uniqueTitle(renamed, CONNECTIONS_TITLE), false);
  const tabs = [renamed[0], connections, ...renamed.slice(1)];
  const activeId = tabs.some((t) => t.id === parsed.activeId) ? parsed.activeId : tabs[0].id;
  return { tabs, activeId };
}

export function loadTabs(): TabState {
  try {
    const raw = localStorage.getItem(TABS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!isTabState(parsed) || parsed.tabs.length === 0) return initialState();
      // A stored activeId pointing at a tab that is gone would leave a blank window.
      return parsed.tabs.some((t) => t.id === parsed.activeId)
        ? parsed
        : { ...parsed, activeId: parsed.tabs[0].id };
    }

    const legacy = localStorage.getItem(TABS_KEY_V1);
    const migrated = legacy ? migrateV1(legacy) : null;
    if (migrated) {
      // v1 is deliberately left in place: a downgrade should not lose the layout.
      saveTabs(migrated);
      return migrated;
    }
    return initialState();
  } catch {
    return initialState();
  }
}

export function saveTabs(state: TabState): void {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(state));
  } catch {
    // Private mode, cleared site data, quota. Losing the layout is survivable;
    // taking the window down over it is not.
  }
}
