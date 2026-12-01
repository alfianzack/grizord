import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { EarlierChat, Project } from '@grid-agent/shared';
import { Sidebar } from '@/components/Sidebar';
import { initialWorkspace, type WorkspaceState } from '@/lib/workspace';

const projects: Project[] = [
  { id: 'p1', name: 'alpha', path: '/a', exists: true },
  { id: 'p2', name: 'beta', path: '/b', exists: true },
];

function stateWithChats(): WorkspaceState {
  return {
    ...initialWorkspace(),
    expanded: ['p1'],
    projects: {
      p1: {
        chats: [
          { id: 'c1', agentId: 'claude', agentLabel: 'Claude', title: 'Fix bug' },
          { id: 'c2', agentId: 'claude', agentLabel: 'Claude', title: 'Write docs' },
        ],
        terminalIds: [],
        view: 'chat',
        activeChatId: 'c2',
      },
    },
  };
}

function setup(over: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  const handlers = {
    onSelect: vi.fn(), onToggle: vi.fn(), onOpenFolder: vi.fn(), onNewChat: vi.fn(), onNewChatIn: vi.fn(),
    onSidebarTab: vi.fn(),
    onActivateChat: vi.fn(), onRenameChat: vi.fn(), onCloseChat: vi.fn(), onRemoveProject: vi.fn(),
    onLoadEarlier: vi.fn(), onOpenEarlier: vi.fn(),
  };
  render(
    <Sidebar
      state={stateWithChats()}
      projects={projects}
      desktop
      connections={<div>connections-slot</div>}
      liveChatIds={new Set(['c1'])}
      earlier={{}}
      {...handlers}
      {...over}
    />,
  );
  return handlers;
}

describe('Sidebar', () => {
  it('lists projects with their chats', () => {
    const h = setup();
    expect(screen.getByText('alpha')).toBeInTheDocument();
    expect(screen.getByText('beta')).toBeInTheDocument();
    expect(screen.getByText('Fix bug')).toBeInTheDocument();
    expect(screen.getByText('Write docs')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Fix bug'));
    expect(h.onActivateChat).toHaveBeenCalledWith('p1', 'c1');
    fireEvent.click(screen.getByRole('button', { name: 'expand beta' }));
    expect(h.onToggle).toHaveBeenCalledWith('p2');
    fireEvent.click(screen.getByRole('button', { name: /open folder/i }));
    expect(h.onOpenFolder).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'close Fix bug' }));
    expect(h.onCloseChat).toHaveBeenCalledWith('c1');
    expect(screen.queryByText('connections-slot')).toBeNull();
  });

  it('+ New chat calls onNewChat', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(h.onNewChat).toHaveBeenCalled();
  });

  it('groups chats under their project names', () => {
    setup();
    const group = screen.getByText('alpha').closest('li')!;
    expect(within(group).getByText('Fix bug')).toBeInTheDocument();
    expect(within(group).getByText('Write docs')).toBeInTheDocument();
    expect(within(screen.getByText('beta').closest('li')!).queryByText('Fix bug')).toBeNull();
  });

  it('search filters chats by title, case-insensitive, and hides groups with no match', () => {
    setup();
    fireEvent.change(screen.getByRole('textbox', { name: 'search chats' }), { target: { value: 'FIX' } });
    expect(screen.getByText('Fix bug')).toBeInTheDocument();
    expect(screen.queryByText('Write docs')).toBeNull();
    expect(screen.queryByText('beta')).toBeNull();
    expect(screen.getByText('alpha')).toBeInTheDocument();
  });

  it('hover + on a group starts a chat in that project', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'new chat in alpha' }));
    expect(h.onNewChatIn).toHaveBeenCalledWith('p1');
  });

  it('Servers tab shows the connections slot and hides chats', () => {
    setup({ state: { ...stateWithChats(), sidebarTab: 'servers' } });
    expect(screen.getByText('connections-slot')).toBeInTheDocument();
    expect(screen.queryByText('Fix bug')).toBeNull();
    expect(screen.queryByText('alpha')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Servers' })).toHaveAttribute('aria-selected', 'true');
  });

  it('switching tab calls onSidebarTab', () => {
    const h = setup();
    expect(screen.getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Servers' }));
    expect(h.onSidebarTab).toHaveBeenCalledWith('servers');
  });

  it('has no account row or settings at the bottom', () => {
    setup();
    expect(screen.queryByText('footer-slot')).toBeNull();
    expect(screen.queryByRole('button', { name: /settings/i })).toBeNull();
  });

  it('marks the selected chat', () => {
    setup({ state: { ...stateWithChats(), selection: { kind: 'project', projectId: 'p1' } } });
    expect(screen.getByText('Write docs').closest('[aria-current]')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Fix bug').closest('li')?.querySelector('[aria-current]')).toBeNull();
  });

  it('does not mark a chat when another view of the project is showing', () => {
    const s = stateWithChats();
    s.selection = { kind: 'project', projectId: 'p1' };
    s.projects.p1.view = 'editor';
    setup({ state: s });
    expect(document.querySelector('[aria-current="page"]')).toBeNull();
  });

  it('shows live chats green and exited ones grey', () => {
    setup();
    expect(screen.getByTestId('dot-c1')).toHaveAttribute('data-live', 'true');
    expect(screen.getByTestId('dot-c2')).toHaveAttribute('data-live', 'false');
  });

  it('double-click renames a chat, Enter commits and Escape cancels', () => {
    const h = setup();
    fireEvent.doubleClick(screen.getByText('Fix bug'));
    let input = screen.getByRole('textbox', { name: /rename/i });
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(h.onRenameChat).toHaveBeenCalledWith('c1', 'Renamed');
    expect(screen.queryByRole('textbox', { name: /rename/i })).toBeNull();

    h.onRenameChat.mockClear();
    fireEvent.doubleClick(screen.getByText('Write docs'));
    input = screen.getByRole('textbox', { name: /rename/i });
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(h.onRenameChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /rename/i })).toBeNull();
    expect(screen.getByText('Write docs')).toBeInTheDocument();
  });

  it('blur commits a changed name but not an unchanged one', () => {
    const h = setup();
    fireEvent.doubleClick(screen.getByText('Fix bug'));
    fireEvent.blur(screen.getByRole('textbox', { name: /rename/i }));
    expect(h.onRenameChat).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByText('Fix bug'));
    const input = screen.getByRole('textbox', { name: /rename/i });
    fireEvent.change(input, { target: { value: 'Changed' } });
    fireEvent.blur(input);
    expect(h.onRenameChat).toHaveBeenCalledWith('c1', 'Changed');
  });

  it('shows missing projects', () => {
    setup({ projects: [{ id: 'p1', name: 'alpha', path: '/a', exists: false }] });
    expect(screen.getByText('(missing)')).toBeInTheDocument();
  });

  it('right-click a project offers removal', () => {
    const h = setup();
    fireEvent.contextMenu(screen.getByText('beta'));
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Remove from sidebar' }));
    expect(h.onRemoveProject).toHaveBeenCalledWith('p2');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('selects a project by its group heading', () => {
    const h = setup();
    fireEvent.click(screen.getByText('beta'));
    expect(h.onSelect).toHaveBeenCalledWith({ kind: 'project', projectId: 'p2' });
  });

  it('browser build shows only Agents', () => {
    const h = setup({ desktop: false });
    fireEvent.click(screen.getByRole('button', { name: 'Agents (SDK)' }));
    expect(h.onSelect).toHaveBeenCalledWith({ kind: 'agents' });
    expect(screen.queryByText('alpha')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText('connections-slot')).toBeNull();
    expect(screen.queryByRole('button', { name: /open folder/i })).toBeNull();
  });
});

describe('Earlier chats', () => {
  const now = Date.now();
  const earlier = (n: number, over: Partial<EarlierChat> = {}): EarlierChat[] =>
    Array.from({ length: n }, (_, i) => ({
      sdkSessionId: `e${i}`, title: `Old chat ${i}`, lastModified: now - i * 3_600_000,
      createdAt: null, source: null, gridSessionId: null, ...over,
    }));

  it('asks for the list of an open project that has none yet', () => {
    const h = setup();
    expect(h.onLoadEarlier).toHaveBeenCalledWith('p1');
    expect(h.onLoadEarlier).not.toHaveBeenCalledWith('p2');
  });

  it('shows a collapsed row with the count, and five rows plus Show more once opened', () => {
    setup({ earlier: { p1: earlier(7) } });
    const toggle = screen.getByRole('button', { name: /Earlier chats \(7\)/ });
    expect(screen.queryByText('Old chat 0')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Old chat 4')).toBeInTheDocument();
    expect(screen.queryByText('Old chat 5')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more…' }));
    expect(screen.getByText('Old chat 6')).toBeInTheDocument();
  });

  it('tags where a chat came from', () => {
    setup({ earlier: { p1: [...earlier(1, { source: 'terminal' }), ...earlier(1, { sdkSessionId: 'v', title: 'V', source: 'vscode' })] } });
    fireEvent.click(screen.getByRole('button', { name: /Earlier chats/ }));
    expect(screen.getByText('terminal')).toBeInTheDocument();
    expect(screen.getByText('VS Code')).toBeInTheDocument();
  });

  it('hides a session that is already open as a chat', () => {
    const state = stateWithChats();
    state.projects.p1.chats.push({ id: 'sdk:1', agentId: 'claude-chat', agentLabel: 'Claude', title: 'Live one', kind: 'sdk', sessionId: 'g1' });
    setup({ state, earlier: { p1: [...earlier(1), ...earlier(1, { sdkSessionId: 'x', title: 'Already open', gridSessionId: 'g1' })] } });
    expect(screen.getByRole('button', { name: /Earlier chats \(1\)/ })).toBeInTheDocument();
  });

  it('hides a session an open chat is resuming, even before the list knows', () => {
    const state = stateWithChats();
    state.projects.p1.chats.push({ id: 'sdk:2', agentId: 'claude-chat', agentLabel: 'Claude', title: 'Resumed', kind: 'sdk', sessionId: 's9', resumeSdkSessionId: 'x' });
    setup({ state, earlier: { p1: [...earlier(1), ...earlier(1, { sdkSessionId: 'x', title: 'Being resumed' })] } });
    expect(screen.getByRole('button', { name: /Earlier chats \(1\)/ })).toBeInTheDocument();
  });

  it('search matches earlier titles and shows them', () => {
    setup({ earlier: { p1: earlier(3) } });
    fireEvent.change(screen.getByRole('textbox', { name: 'search chats' }), { target: { value: 'chat 2' } });
    expect(screen.getByText('Old chat 2')).toBeInTheDocument();
    expect(screen.queryByText('Old chat 1')).toBeNull();
  });

  it('opens an earlier chat on click', () => {
    const list = earlier(2);
    const h = setup({ earlier: { p1: list } });
    fireEvent.click(screen.getByRole('button', { name: /Earlier chats/ }));
    fireEvent.click(screen.getByRole('button', { name: /Old chat 1/ }));
    expect(h.onOpenEarlier).toHaveBeenCalledWith('p1', list[1]);
  });
});
