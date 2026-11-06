import { describe, it, expect, beforeEach } from 'vitest';
import {
  initialWorkspace, select, addChat, renameChat, removeChat, addProjectTerminal,
  addHomeTerminal, removeTerminal, reconcileShells, dropProject, shellsOf,
  loadWorkspace, saveWorkspace, WORKSPACE_KEY,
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
