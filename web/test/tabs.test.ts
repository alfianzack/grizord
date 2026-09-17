import { describe, it, expect, beforeEach } from 'vitest';
import {
  addTab, closeTab, activateTab, renameTab,
  addTerminalToActive, removeTerminal, reconcileTerminals,
  loadTabs, saveTabs, initialState, TABS_KEY,
  type TabState,
} from '@/lib/tabs';

function stateWith(...kinds: Array<'terminals' | 'agents'>): TabState {
  let s = initialState();
  // initialState already has one terminals tab; add the rest.
  for (const k of kinds.slice(1)) s = addTab(s, k);
  return s;
}

beforeEach(() => {
  localStorage.clear();
});

describe('initialState', () => {
  it('starts with one terminals tab, active', () => {
    const s = initialState();
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0].kind).toBe('terminals');
    expect(s.activeId).toBe(s.tabs[0].id);
  });
});

describe('addTab', () => {
  it('appends a tab and makes it active', () => {
    const s = addTab(initialState(), 'agents');
    expect(s.tabs).toHaveLength(2);
    expect(s.tabs[1].kind).toBe('agents');
    expect(s.activeId).toBe(s.tabs[1].id);
  });

  it('gives each tab a distinct id', () => {
    let s = initialState();
    s = addTab(s, 'terminals');
    s = addTab(s, 'terminals');
    expect(new Set(s.tabs.map((t) => t.id)).size).toBe(3);
  });

  it('titles a tab from its kind', () => {
    const s = addTab(initialState(), 'agents');
    expect(s.tabs[1].title).toBe('Agents');
  });
});

describe('closeTab', () => {
  it('removes the tab', () => {
    let s = addTab(initialState(), 'agents');
    s = closeTab(s, s.tabs[1].id);
    expect(s.tabs).toHaveLength(1);
  });

  it('moves activation to a neighbour when the active tab closes', () => {
    let s = addTab(initialState(), 'agents');   // index 1, active
    const closing = s.activeId;
    s = closeTab(s, closing);
    expect(s.activeId).toBe(s.tabs[0].id);
    expect(s.activeId).not.toBe(closing);
  });

  it('leaves activation alone when a different tab closes', () => {
    let s = addTab(initialState(), 'agents');
    const active = s.activeId;
    s = closeTab(s, s.tabs[0].id);
    expect(s.activeId).toBe(active);
  });

  it('refuses to close the last tab, so the window is never empty', () => {
    const s = initialState();
    const after = closeTab(s, s.tabs[0].id);
    expect(after.tabs).toHaveLength(1);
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
    s = renameTab(s, s.tabs[0].id, 'rowan repo');
    expect(s.tabs[0].title).toBe('rowan repo');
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
    expect(s.tabs[1].terminalIds).toEqual([]);
    expect(s.tabs[0].terminalIds).toEqual([]);
  });

  it('removes a terminal from whichever tab holds it', () => {
    let s = initialState();
    s = addTerminalToActive(s, 'term:1');
    s = addTab(s, 'terminals');
    s = addTerminalToActive(s, 'term:2');
    s = removeTerminal(s, 'term:1');
    expect(s.tabs[0].terminalIds).toEqual([]);
    expect(s.tabs[1].terminalIds).toEqual(['term:2']);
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
    s = addTab(s, 'agents');           // tabs[1] agents, active
    s = reconcileTerminals(s, ['term:orphan']);
    expect(s.tabs[0].terminalIds).toEqual(['term:orphan']);
    expect(s.tabs[1].terminalIds).toEqual([]);
  });

  it('creates a terminals tab if an orphan exists and none is open', () => {
    let s = initialState();
    s = closeTab(s, s.tabs[0].id);     // refused, still one tab
    s = addTab(s, 'agents');
    s = closeTab(s, s.tabs[0].id);     // now only the agents tab remains
    expect(s.tabs.every((t) => t.kind === 'agents')).toBe(true);

    s = reconcileTerminals(s, ['term:orphan']);
    const terminalsTab = s.tabs.find((t) => t.kind === 'terminals');
    expect(terminalsTab?.terminalIds).toEqual(['term:orphan']);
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
    expect(loaded.tabs.map((t) => t.title)).toEqual(['api', 'Agents']);
    expect(loaded.tabs[0].terminalIds).toEqual(['term:1']);
    expect(loaded.activeId).toBe(s.activeId);
  });

  it('falls back to a fresh state when nothing is stored', () => {
    expect(loadTabs().tabs).toHaveLength(1);
  });

  it('falls back to a fresh state rather than throwing on corrupt storage', () => {
    localStorage.setItem(TABS_KEY, '{not json');
    expect(loadTabs().tabs).toHaveLength(1);
  });

  it('falls back when the stored shape is wrong', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: 'nope' }));
    expect(loadTabs().tabs).toHaveLength(1);
  });

  it('survives storage being unavailable', () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('quota'); };
    expect(() => saveTabs(initialState())).not.toThrow();
    Storage.prototype.setItem = original;
  });
});

describe('naming and the folder prompt', () => {
  it('names the first tab Agent and makes it the one that picks a folder', () => {
    const s = initialState();
    expect(s.tabs[0].title).toBe('Agent');
    expect(s.tabs[0].promptForCwd).toBe(true);
  });

  it('names added terminals tabs Connection, and they open without prompting', () => {
    const s = addTab(initialState(), 'terminals');
    expect(s.tabs[1].title).toBe('Connection');
    expect(s.tabs[1].promptForCwd).toBe(false);
  });

  it('numbers further Connection tabs rather than repeating the name', () => {
    let s = addTab(initialState(), 'terminals');
    s = addTab(s, 'terminals');
    expect(s.tabs.map((t) => t.title)).toEqual(['Agent', 'Connection', 'Connection 2']);
  });

  it('keeps the flag through a persistence round-trip', () => {
    const s = addTab(initialState(), 'terminals');
    saveTabs(s);
    const loaded = loadTabs();
    expect(loaded.tabs.map((t) => t.promptForCwd)).toEqual([true, false]);
  });

  it('rejects stored tabs missing the flag rather than trusting a stale shape', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify({
      activeId: 'x',
      tabs: [{ id: 'x', kind: 'terminals', title: 'Old', terminalIds: [] }],
    }));
    expect(loadTabs().tabs[0].title).toBe('Agent');
  });
});
