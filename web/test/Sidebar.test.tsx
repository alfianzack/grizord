import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { Project } from '@grid-agent/shared';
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
    onSelect: vi.fn(), onToggle: vi.fn(), onOpenFolder: vi.fn(), onNewChat: vi.fn(),
    onActivateChat: vi.fn(), onRenameChat: vi.fn(), onCloseChat: vi.fn(), onRemoveProject: vi.fn(),
  };
  render(
    <Sidebar
      state={stateWithChats()}
      projects={projects}
      desktop
      connections={<div>connections-slot</div>}
      liveChatIds={new Set(['c1'])}
      footer={<div>footer-slot</div>}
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
    // Collapsed project hides its list; expanded one ends with + New chat.
    fireEvent.click(screen.getByRole('button', { name: /new chat/i }));
    expect(h.onNewChat).toHaveBeenCalledWith('p1');
    fireEvent.click(screen.getByText('Fix bug'));
    expect(h.onActivateChat).toHaveBeenCalledWith('p1', 'c1');
    fireEvent.click(screen.getByRole('button', { name: 'expand beta' }));
    expect(h.onToggle).toHaveBeenCalledWith('p2');
    fireEvent.click(screen.getByRole('button', { name: /open folder/i }));
    expect(h.onOpenFolder).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'close Fix bug' }));
    expect(h.onCloseChat).toHaveBeenCalledWith('c1');
    expect(screen.getByText('connections-slot')).toBeInTheDocument();
    expect(screen.getByText('footer-slot')).toBeInTheDocument();
    expect(screen.queryByText('beta')?.closest('li')?.textContent).not.toMatch(/new chat/i);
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
    expect(screen.queryByRole('textbox')).toBeNull();

    h.onRenameChat.mockClear();
    fireEvent.doubleClick(screen.getByText('Write docs'));
    input = screen.getByRole('textbox', { name: /rename/i });
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(h.onRenameChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Write docs')).toBeInTheDocument();
  });

  it('blur commits a changed name but not an unchanged one', () => {
    const h = setup();
    fireEvent.doubleClick(screen.getByText('Fix bug'));
    fireEvent.blur(screen.getByRole('textbox'));
    expect(h.onRenameChat).not.toHaveBeenCalled();
    fireEvent.doubleClick(screen.getByText('Fix bug'));
    const input = screen.getByRole('textbox');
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

  it('selects Home, a project and Agents', () => {
    const h = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(h.onSelect).toHaveBeenCalledWith({ kind: 'home' });
    fireEvent.click(screen.getByText('beta'));
    expect(h.onSelect).toHaveBeenCalledWith({ kind: 'project', projectId: 'p2' });
    fireEvent.click(screen.getByRole('button', { name: 'Agents (SDK)' }));
    expect(h.onSelect).toHaveBeenCalledWith({ kind: 'agents' });
  });

  it('browser build shows only Agents', () => {
    setup({ desktop: false });
    expect(screen.getByRole('button', { name: 'Agents (SDK)' })).toBeInTheDocument();
    expect(screen.getByText('footer-slot')).toBeInTheDocument();
    expect(screen.queryByText('alpha')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Home' })).toBeNull();
    expect(screen.queryByText('connections-slot')).toBeNull();
    expect(screen.queryByRole('button', { name: /open folder/i })).toBeNull();
  });
});
