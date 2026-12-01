import { describe, it, expect, beforeEach } from 'vitest';
import {
  initialWorkspace, select, addChat, renameChat, removeChat, addProjectTerminal,
  addHomeTerminal, removeTerminal, reconcileShells, dropProject, shellsOf,
  loadWorkspace, saveWorkspace, WORKSPACE_KEY,
  setSidebarTab, sidebarTabOf, titleFromMessage, chatKind, setChatSession, earlierInTerminal,
} from '@/lib/workspace';

const claude = (id: string) => ({ id, agentId: 'claude', agentLabel: 'Claude' });

beforeEach(() => {
  localStorage.clear();
});

describe('initialWorkspace', () => {
  it('initial state selects Home with nothing open', () => {
    const s = initialWorkspace();
    expect(s.selection).toEqual({ kind: 'home' });
    expect(s.projects).toEqual({});
    expect(s.homeTerminalIds).toEqual([]);
    expect(s.expanded).toEqual([]);
  });
});

describe('addChat', () => {
  it('names chats per agent and project', () => {
    let s = addChat(initialWorkspace(), 'p1', claude('c1'));
    s = addChat(s, 'p1', claude('c2'));
    expect(s.projects.p1.chats.map((c) => c.title)).toEqual(['Claude · Chat 1', 'Claude · Chat 2']);
    s = removeChat(s, 'c1');
    s = addChat(s, 'p1', claude('c3'));
    expect(s.projects.p1.chats.map((c) => c.title)).toEqual(['Claude · Chat 2', 'Claude · Chat 3']);
  });

  it('selects the project and shows the chat', () => {
    const s = addChat(select(initialWorkspace(), { kind: 'connections' }), 'p1', claude('c1'));
    expect(s.selection).toEqual({ kind: 'project', projectId: 'p1' });
    expect(s.projects.p1.view).toBe('chat');
    expect(s.projects.p1.activeChatId).toBe('c1');
  });
});

describe('renameChat', () => {
  it('trims and ignores blank names', () => {
    const s = addChat(initialWorkspace(), 'p1', claude('c1'));
    expect(renameChat(s, 'c1', '  Fix bug  ').projects.p1.chats[0].title).toBe('Fix bug');
    expect(renameChat(s, 'c1', '   ')).toBe(s);
  });
});

describe('removeChat', () => {
  it('on the active chat falls back to the new-chat screen', () => {
    const s = removeChat(addChat(initialWorkspace(), 'p1', claude('c1')), 'c1');
    expect(s.projects.p1.activeChatId).toBeNull();
    expect(s.projects.p1.chats).toEqual([]);
  });
});

describe('reconcileShells', () => {
  it('drops ids main no longer holds', () => {
    let s = addChat(initialWorkspace(), 'p1', claude('c1'));
    s = addProjectTerminal(s, 'p1', 't1');
    s = addHomeTerminal(s, 'h1');
    const r = reconcileShells(s, ['t1']);
    expect(r.projects.p1.chats).toEqual([]);
    expect(r.projects.p1.activeChatId).toBeNull();
    expect(r.projects.p1.terminalIds).toEqual(['t1']);
    expect(r.homeTerminalIds).toEqual([]);
  });

  it('adopts unclaimed live shells into Home', () => {
    const s = reconcileShells(addHomeTerminal(initialWorkspace(), 'h1'), ['h1', 'x1', 'x2']);
    expect(s.homeTerminalIds).toEqual(['h1', 'x1', 'x2']);
  });

  it('keeps chats under their project after a reload', () => {
    let s = addChat(initialWorkspace(), 'p1', claude('c1'));
    s = addProjectTerminal(s, 'p1', 't1');
    saveWorkspace(s);
    const { state } = loadWorkspace();
    const r = reconcileShells(state, ['c1', 't1']);
    expect(r.projects.p1.chats.map((c) => c.id)).toEqual(['c1']);
    expect(r.projects.p1.terminalIds).toEqual(['t1']);
    expect(r.homeTerminalIds).toEqual([]);
  });
});

describe('dropProject', () => {
  it('removes its UI state and selects Home if it was selected', () => {
    let s = addChat(initialWorkspace(), 'p1', claude('c1'));
    s = addChat(s, 'p2', claude('c2'));
    s = dropProject(s, 'p2');
    expect(s.projects.p2).toBeUndefined();
    expect(s.selection).toEqual({ kind: 'home' });
    expect(dropProject(s, 'p1').projects.p1).toBeUndefined();
  });
});

describe('shellsOf', () => {
  it('lists a project\'s chats and terminals', () => {
    let s = addChat(initialWorkspace(), 'p1', claude('c1'));
    s = addProjectTerminal(s, 'p1', 't1');
    expect(shellsOf(s, 'p1')).toEqual(['c1', 't1']);
    expect(shellsOf(s, 'nope')).toEqual([]);
    expect(removeTerminal(s, 't1').projects.p1.terminalIds).toEqual([]);
  });
});

describe('persistence', () => {
  it('migrates editor roots from tabs v2 once', () => {
    localStorage.setItem('grid-agent.tabs.v2', JSON.stringify({
      tabs: [
        { id: 'a', kind: 'editor', title: 'a', terminalIds: [], promptForCwd: false, editorRootId: 'r1' },
        { id: 'b', kind: 'terminals', title: 'b', terminalIds: ['t'], promptForCwd: true },
        { id: 'c', kind: 'editor', title: 'c', terminalIds: [], promptForCwd: false, editorRootId: 'r2' },
      ],
      activeId: 'a',
    }));
    expect(loadWorkspace().migratedRootIds).toEqual(['r1', 'r2']);
    expect(loadWorkspace().migratedRootIds).toEqual([]);
    expect(localStorage.getItem('grid-agent.tabs.v2')).not.toBeNull();
  });

  it('falls back to the initial state on corrupt storage', () => {
    localStorage.setItem(WORKSPACE_KEY, '{not json');
    const { state, migratedRootIds } = loadWorkspace();
    expect(state.selection).toEqual({ kind: 'home' });
    expect(migratedRootIds).toEqual([]);
  });
});

describe('sidebar tab and titles', () => {
  const stateWithOneChat = addChat(initialWorkspace(), 'p1', claude('c1'));

  it('loads a workspace stored before sidebarTab existed, chats intact', () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(stateWithOneChat));
    const { state } = loadWorkspace();
    expect(state.projects.p1.chats).toHaveLength(1);
    expect(sidebarTabOf(state)).toBe('chats');
  });

  it('keeps the layout when the stored sidebarTab is unknown, showing Chats', () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ ...stateWithOneChat, sidebarTab: 'bogus' }));
    const { state } = loadWorkspace();
    expect(state.projects.p1.chats).toHaveLength(1);
    expect(state.sidebarTab).toBe('chats');
    expect(sidebarTabOf(state)).toBe('chats');
  });

  it('round-trips sidebarTab', () => {
    saveWorkspace(setSidebarTab(stateWithOneChat, 'servers'));
    const { state } = loadWorkspace();
    expect(sidebarTabOf(state)).toBe('servers');
    expect(state.projects.p1.chats).toHaveLength(1);
  });

  it('titles a chat from its first message', () => {
    expect(titleFromMessage('\n  fix   the resize bug\nmore')).toBe('fix the resize bug');
    expect(titleFromMessage('x'.repeat(50))).toBe('x'.repeat(39) + '…');
    expect(titleFromMessage('  \n ')).toBeNull();
  });

  it('addChat uses a given title and still numbers untitled chats', () => {
    let s = addChat(initialWorkspace(), 'p1', { ...claude('c1'), title: 'fix the bug' });
    s = addChat(s, 'p1', claude('c2'));
    expect(s.projects.p1.chats.map((c) => c.title)).toEqual(['fix the bug', 'Claude · Chat 1']);
  });
});

describe('chat-view chats', () => {
  const sdk = { id: 'sdk:1', agentId: 'claude-chat', agentLabel: 'Claude (chat)', kind: 'sdk' as const, sessionId: null };

  it('loads an old stored chat with no kind as a terminal chat', () => {
    const s = addChat(initialWorkspace(), 'p', claude('chat:1'));
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(s));
    const loaded = loadWorkspace().state;
    expect(chatKind(loaded.projects.p.chats[0])).toBe('terminal');
  });

  it('keeps an sdk chat that has no live shell, and drops a dead terminal chat', () => {
    let s = addChat(initialWorkspace(), 'p', sdk);
    s = addChat(s, 'p', claude('chat:dead'));
    const r = reconcileShells(s, []);
    expect(r.projects.p.chats.map((c) => c.id)).toEqual(['sdk:1']);
    expect(r.homeTerminalIds).toEqual([]);
  });

  it('does not count sdk chats as shells', () => {
    let s = addChat(initialWorkspace(), 'p', sdk);
    s = addChat(s, 'p', claude('chat:1'));
    expect(shellsOf(s, 'p')).toEqual(['chat:1']);
  });

  it('setChatSession sets the session and keeps the earlier id it continues', () => {
    const s = addChat(initialWorkspace(), 'p', { ...sdk, resumeSdkSessionId: 'ext' });
    const next = setChatSession(s, 'sdk:1', 'sess-2');
    expect(next.projects.p.chats[0]).toMatchObject({ sessionId: 'sess-2', resumeSdkSessionId: 'ext' });
  });

  it('round-trips sdk chat fields through storage', () => {
    const s = addChat(initialWorkspace(), 'p', { ...sdk, resumeSdkSessionId: 'ext', earlierSource: 'vscode', startedAt: 5 });
    saveWorkspace(s);
    expect(loadWorkspace().state.projects.p.chats[0]).toMatchObject({
      kind: 'sdk', sessionId: null, resumeSdkSessionId: 'ext', earlierSource: 'vscode', startedAt: 5,
    });
  });

  it('falls back like other invalid data for an unknown chat kind', () => {
    const s = addChat(initialWorkspace(), 'p', claude('chat:1'));
    const bad = { ...s, projects: { p: { ...s.projects.p, chats: [{ ...s.projects.p.chats[0], kind: 'bogus' }] } } };
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify(bad));
    expect(loadWorkspace().state).toEqual(initialWorkspace());
  });
});

describe('earlierInTerminal', () => {
  const earlierChat = { id: 'sdk:e', agentId: 'claude-chat', agentLabel: 'Claude', title: 'old', kind: 'sdk' as const, sessionId: null, resumeSdkSessionId: 'ext' };
  const term = (id: string, startedAt?: number) => ({ id, agentId: 'claude', agentLabel: 'Claude', title: id, startedAt });

  it('is true when a live terminal chat started before the session was last written', () => {
    expect(earlierInTerminal(earlierChat, [term('chat:1', 100)], new Set(['chat:1']), 200)).toBe(true);
  });

  it('is false when the only terminal chat started after the session was last written', () => {
    expect(earlierInTerminal(earlierChat, [term('chat:1', 300)], new Set(['chat:1']), 200)).toBe(false);
  });

  it('is false once the chat has its own session', () => {
    expect(earlierInTerminal({ ...earlierChat, sessionId: 's1' }, [term('chat:1', 100)], new Set(['chat:1']), 200)).toBe(false);
  });

  it('is false with no live terminal chat, and for a chat that is not resuming anything', () => {
    expect(earlierInTerminal(earlierChat, [term('chat:1', 100)], new Set(), 200)).toBe(false);
    expect(earlierInTerminal({ ...earlierChat, resumeSdkSessionId: undefined }, [term('chat:1', 1)], new Set(['chat:1']), 200)).toBe(false);
  });

  it('errs towards the warning when it cannot tell', () => {
    expect(earlierInTerminal(earlierChat, [term('chat:old')], new Set(['chat:old']), undefined)).toBe(true);
  });
});
