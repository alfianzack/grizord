import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Project } from '@grid-agent/shared';
import type { ProjectUi } from '@/lib/workspace';

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="terminal-pane">{sessionId}</div>
  ),
}));
vi.mock('@/components/EditorTab', () => ({
  EditorTab: ({ rootId }: { rootId: string }) => <div data-testid="editor">{rootId}</div>,
}));

import { ProjectView } from '@/components/ProjectView';

const project: Project = { id: 'p1', name: 'grid-agent', path: 'C:/code/grid-agent', exists: true };
const agents = [{ id: 'claude', label: 'Claude', installed: true }];
const editor = {} as never;

function ui(over: Partial<ProjectUi> = {}): ProjectUi {
  return { chats: [], terminalIds: [], view: 'chat', activeChatId: null, ...over };
}

function setup(u: ProjectUi, onView = vi.fn()) {
  const props = {
    project, ui: u, hidden: false, editor, desktop: true, onView, onStart: vi.fn(),
    agents, starting: false, startError: null, cwdById: {},
    onNewTerminal: vi.fn(), onCloseShell: vi.fn(), onDirtyCount: vi.fn(),
  };
  const r = render(<ProjectView {...props} />);
  return { ...r, props, rerender: (next: ProjectUi) => r.rerender(<ProjectView {...props} ui={next} />) };
}

const chats = [
  { id: 'c1', agentId: 'claude', agentLabel: 'Claude', title: 'Claude 1' },
  { id: 'c2', agentId: 'claude', agentLabel: 'Claude', title: 'Claude 2' },
];

describe('ProjectView', () => {
  it('shows the new-chat screen when no chat is active', () => {
    setup(ui());
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy();
  });

  it('switching views keeps chat panes mounted', () => {
    const { rerender } = setup(ui({ chats, activeChatId: 'c1' }));
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(2);
    rerender(ui({ chats, activeChatId: 'c1', view: 'terminal' }));
    const panes = screen.getAllByTestId('terminal-pane');
    expect(panes).toHaveLength(2);
    expect(panes.every((p) => p.closest('[hidden]'))).toBe(true);
  });

  it('mounts the editor only after Editor is first opened and keeps it after switching away', () => {
    const { rerender } = setup(ui({ chats, activeChatId: 'c1' }));
    expect(screen.queryByTestId('editor')).toBeNull();
    rerender(ui({ chats, activeChatId: 'c1', view: 'editor' }));
    expect(screen.getByTestId('editor').textContent).toBe('p1');
    rerender(ui({ chats, activeChatId: 'c1', view: 'chat' }));
    expect(screen.getByTestId('editor').closest('[hidden]')).toBeTruthy();
  });

  it('the chat tab is titled after the active chat', async () => {
    const { props } = setup(ui({ chats, activeChatId: 'c2', view: 'editor' }));
    await userEvent.click(screen.getByRole('button', { name: 'Claude 2' }));
    expect(props.onView).toHaveBeenCalledWith('chat');
  });
});
