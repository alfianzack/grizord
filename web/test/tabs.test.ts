import { describe, it, expect, beforeEach } from 'vitest';
import {
  addTab, closeTab, activateTab, renameTab,
  addTerminalToActive, removeTerminal, reconcileTerminals,
  loadTabs, saveTabs, initialState, TABS_KEY, TABS_KEY_V1,
  type TabState,
} from '@/lib/tabs';

beforeEach(() => {
  localStorage.clear();
});

describe('initialState', () => {
  it('starts with three tabs, the first active', () => {
    const s = initialState();
    expect(s.tabs).toHaveLength(3);
    expect(s.activeId).toBe(s.tabs[0].id);
  });
});

describe('addTab', () => {
  it('appends a tab and makes it active', () => {
    const s = addTab(initialState(), 'agents');
    expect(s.tabs).toHaveLength(4);
    expect(s.tabs[3].kind).toBe('agents');
    expect(s.activeId).toBe(s.tabs[3].id);
  });

  it('gives each tab a distinct id', () => {
    let s = initialState();
    s = addTab(s, 'terminals');
    s = addTab(s, 'terminals');
    expect(new Set(s.tabs.map((t) => t.id)).size).toBe(5);
  });

  it('titles a tab from its kind', () => {
    const s = addTab(initialState(), 'agents');
    expect(s.tabs[3].title).toBe('Agents');
  });
});

describe('closeTab', () => {
  it('removes the tab', () => {
    let s = addTab(initialState(), 'agents');
    s = closeTab(s, s.tabs[3].id);
    expect(s.tabs).toHaveLength(3);
  });

  it('moves activation to a neighbour when the active tab closes', () => {
    let s = addTab(initialState(), 'agents');   // index 3, active
    const closing = s.activeId;
    s = closeTab(s, closing);
    expect(s.activeId).toBe(s.tabs[2].id);
    expect(s.activeId).not.toBe(closing);
  });

  it('leaves activation alone when a different tab closes', () => {
    let s = addTab(initialState(), 'agents');
    const active = s.activeId;
    s = closeTab(s, s.tabs[0].id);
    expect(s.activeId).toBe(active);
  });

  it('refuses to close the last tab, so the window is never empty', () => {
    let s = initialState();
    s = closeTab(s, s.tabs[2].id);
    s = closeTab(s, s.tabs[1].id);
    const one = closeTab(s, s.tabs[0].id);
    expect(one.tabs).toHaveLength(1);
  });

  it('reports the terminals that belonged to the closed tab so their shells can be killed', () => {
    let s = initialState();
    s = addTerminalToActive(s, 'term:1');
    s = addTerminalToActive(s, 'term:2');
    s = addTab(s, 'agents');
    const target = s.tabs[0].id;
    const { orphanedTerminalIds } = closeTabWithOrphans(s, target);
    expect(orphanedTerminalIds.sort()).toEqual(['term:1', 'term:2']);
  });
});

/** Helper mirroring how the page uses closeTab plus the ids it must clean up. */
function closeTabWithOrphans(s: TabState, id: string) {
  const tab = s.tabs.find((t) => t.id === id);
  return { state: closeTab(s, id), orphanedTerminalIds: tab?.terminalIds ?? [] };
}

describe('activateTab and renameTab', () => {
  it('activates an existing tab', () => {
    let s = addTab(initialState(), 'agents');
    s = activateTab(s, s.tabs[0].id);
    expect(s.activeId).toBe(s.tabs[0].id);
  });

  it('ignores activation of a tab that is gone', () => {
    const s = initialState();
    expect(activateTab(s, 'nope').activeId).toBe(s.activeId);
  });

  it('renames a tab', () => {
    let s = initialState();
    s = renameTab(s, s.tabs[0].id, 'grizord repo');
    expect(s.tabs[0].title).toBe('grizord repo');
  });

  it('ignores an empty rename rather than leaving a nameless tab', () => {
    let s = initialState();
    const before = s.tabs[0].title;
    s = renameTab(s, s.tabs[0].id, '   ');
    expect(s.tabs[0].title).toBe(before);
  });
});

describe('terminals within tabs', () => {
  it('adds a terminal to the active tab', () => {
    let s = initialState();
    s = addTerminalToActive(s, 'term:1');
    expect(s.tabs[0].terminalIds).toEqual(['term:1']);
  });

  it('will not add a terminal to an agents tab', () => {
    let s = addTab(initialState(), 'agents'); // agents tab is now active
    s = addTerminalToActive(s, 'term:1');
    expect(s.tabs[3].terminalIds).toEqual([]);
    expect(s.tabs[0].terminalIds).toEqual([]);
  });

  it('removes a terminal from whichever tab holds it', () => {
    let s = initialState();
    s = addTerminalToActive(s, 'term:1');
    s = addTab(s, 'terminals');
    s = addTerminalToActive(s, 'term:2');
    s = removeTerminal(s, 'term:1');
    expect(s.tabs[0].terminalIds).toEqual([]);
    expect(s.tabs[3].terminalIds).toEqual(['term:2']);
  });
});

describe('reconcileTerminals', () => {
  it('drops terminals main no longer holds', () => {
    let s = initialState();
    s = addTerminalToActive(s, 'term:1');
    s = addTerminalToActive(s, 'term:gone');
    s = reconcileTerminals(s, ['term:1']);
    expect(s.tabs[0].terminalIds).toEqual(['term:1']);
  });

  it('adopts a live shell no tab claims, so it can never become unreachable', () => {
    // A shell main still holds but no tab knows about would otherwise occupy a
    // slot against the 12-shell cap with no way to see or close it.
    let s = initialState();
    s = reconcileTerminals(s, ['term:orphan']);
    expect(s.tabs[0].terminalIds).toEqual(['term:orphan']);
  });

  it('adopts orphans into the first terminals tab, never an agents tab', () => {
    let s = initialState();            // tabs[0] terminals
    s = addTab(s, 'agents');           // tabs[3] agents, active
    s = reconcileTerminals(s, ['term:orphan']);
    expect(s.tabs[0].terminalIds).toEqual(['term:orphan']);
    expect(s.tabs[3].terminalIds).toEqual([]);
  });

  it('creates a terminals tab if an orphan exists and none is open', () => {
    let s = initialState();
    s = closeTab(s, s.tabs[2].id);      // drop both terminals tabs
    s = closeTab(s, s.tabs[0].id);
    expect(s.tabs.every((t) => t.kind !== 'terminals')).toBe(true);

    s = reconcileTerminals(s, ['term:orphan']);
    expect(s.tabs.find((t) => t.kind === 'terminals')?.terminalIds).toEqual(['term:orphan']);
  });

  it('leaves everything alone when nothing has changed', () => {
    let s = initialState();
    s = addTerminalToActive(s, 'term:1');
    const after = reconcileTerminals(s, ['term:1']);
    expect(after.tabs[0].terminalIds).toEqual(['term:1']);
  });
});

describe('persistence', () => {
  it('round-trips through localStorage', () => {
    let s = initialState();
    s = renameTab(s, s.tabs[0].id, 'api');
    s = addTerminalToActive(s, 'term:1');
    s = addTab(s, 'agents');
    saveTabs(s);

    const loaded = loadTabs();
    expect(loaded.tabs.map((t) => t.title)).toEqual(['api', 'Connection', 'Terminal', 'Agents']);
    expect(loaded.tabs[0].terminalIds).toEqual(['term:1']);
    expect(loaded.activeId).toBe(s.activeId);
  });

  it('falls back to a fresh state when nothing is stored', () => {
    expect(loadTabs().tabs).toHaveLength(3);
  });

  it('falls back to a fresh state rather than throwing on corrupt storage', () => {
    localStorage.setItem(TABS_KEY, '{not json');
    expect(loadTabs().tabs).toHaveLength(3);
  });

  it('falls back when the stored shape is wrong', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: 'nope' }));
    expect(loadTabs().tabs).toHaveLength(3);
  });

  it('falls back to the default rather than using a stored tab missing promptForCwd', () => {
    // This guard is the gate on the whole migration: if isTabState ever
    // accepted a tab without promptForCwd, a v1 layout with no v2 key yet
    // would parse as "already valid v2" before migrateV1 ever runs, and a
    // real person's whole layout would be replaced with the three-tab
    // default — silently, with no error and no second chance.
    localStorage.setItem(TABS_KEY, JSON.stringify({
      activeId: 'a',
      tabs: [{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [] }],
    }));
    expect(loadTabs().tabs.map((t) => t.title)).toEqual(['Agent', 'Connection', 'Terminal']);
  });

  it('survives storage being unavailable', () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('quota'); };
    expect(() => saveTabs(initialState())).not.toThrow();
    Storage.prototype.setItem = original;
  });
});

describe('the default three tabs', () => {
  it('opens with Agent, Connection and Terminal', () => {
    const s = initialState();
    expect(s.tabs.map((t) => t.title)).toEqual(['Agent', 'Connection', 'Terminal']);
    expect(s.tabs.map((t) => t.kind)).toEqual(['terminals', 'connections', 'terminals']);
  });

  it('only the Agent tab asks for a folder', () => {
    expect(initialState().tabs.map((t) => t.promptForCwd)).toEqual([true, false, false]);
  });

  it('starts on the Agent tab', () => {
    const s = initialState();
    expect(s.activeId).toBe(s.tabs[0].id);
  });

  it('names added terminals tabs Terminal, numbered', () => {
    let s = addTab(initialState(), 'terminals');
    s = addTab(s, 'terminals');
    expect(s.tabs.map((t) => t.title))
      .toEqual(['Agent', 'Connection', 'Terminal', 'Terminal 2', 'Terminal 3']);
  });

  it('keeps the flags through a persistence round-trip', () => {
    saveTabs(initialState());
    expect(loadTabs().tabs.map((t) => t.kind))
      .toEqual(['terminals', 'connections', 'terminals']);
  });

  it('will not add a terminal to a connections tab through addTerminalToActive', () => {
    let s = initialState();
    s = activateTab(s, s.tabs[1].id);
    s = addTerminalToActive(s, 'term:1');
    expect(s.tabs.every((t) => t.terminalIds.length === 0)).toBe(true);
  });
});

describe('migrating a v1 layout', () => {
  const v1 = (tabs: Array<Partial<{ id: string; kind: string; title: string; terminalIds: string[]; promptForCwd: boolean }>>, activeId: string) =>
    localStorage.setItem(TABS_KEY_V1, JSON.stringify({ activeId, tabs }));

  it('keeps existing tabs and their terminals', () => {
    v1([
      { id: 'a', kind: 'terminals', title: 'Agent', terminalIds: ['term:1'], promptForCwd: true },
      { id: 'b', kind: 'terminals', title: 'my server', terminalIds: ['term:2'], promptForCwd: false },
    ], 'b');

    const s = loadTabs();
    expect(s.tabs.find((t) => t.id === 'a')?.terminalIds).toEqual(['term:1']);
    expect(s.tabs.find((t) => t.id === 'b')?.terminalIds).toEqual(['term:2']);
    expect(s.activeId).toBe('b');
  });

  it('inserts a Connection tab as the second tab', () => {
    v1([{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true }], 'a');
    const s = loadTabs();
    expect(s.tabs[1].kind).toBe('connections');
    expect(s.tabs[1].title).toBe('Connection');
  });

  it('renames auto-named Connection tabs to Terminal, since the word now means something else', () => {
    v1([
      { id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true },
      { id: 'b', kind: 'terminals', title: 'Connection', terminalIds: [], promptForCwd: false },
      { id: 'c', kind: 'terminals', title: 'Connection 2', terminalIds: [], promptForCwd: false },
    ], 'a');

    const s = loadTabs();
    expect(s.tabs.find((t) => t.id === 'b')?.title).toBe('Terminal');
    expect(s.tabs.find((t) => t.id === 'c')?.title).toBe('Terminal 2');
  });

  it('never renames a title the operator typed', () => {
    v1([
      { id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true },
      { id: 'b', kind: 'terminals', title: 'Connection to prod', terminalIds: [], promptForCwd: false },
    ], 'a');
    expect(loadTabs().tabs.find((t) => t.id === 'b')?.title).toBe('Connection to prod');
  });

  it('writes the migrated layout to v2 and leaves v1 alone', () => {
    v1([{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true }], 'a');
    loadTabs();
    expect(localStorage.getItem(TABS_KEY)).toBeTruthy();
    expect(localStorage.getItem(TABS_KEY_V1)).toBeTruthy();
  });

  it('prefers an existing v2 layout over v1', () => {
    v1([{ id: 'a', kind: 'terminals', title: 'Agent', terminalIds: [], promptForCwd: true }], 'a');
    localStorage.setItem(TABS_KEY, JSON.stringify({
      activeId: 'z',
      tabs: [{ id: 'z', kind: 'terminals', title: 'Only', terminalIds: [], promptForCwd: false }],
    }));
    expect(loadTabs().tabs.map((t) => t.title)).toEqual(['Only']);
  });

  it('falls back to the three-tab default when v1 is corrupt', () => {
    localStorage.setItem(TABS_KEY_V1, '{not json');
    expect(loadTabs().tabs.map((t) => t.title)).toEqual(['Agent', 'Connection', 'Terminal']);
  });
});
