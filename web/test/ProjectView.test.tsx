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

import { ProjectView, type Undelivered } from '@/components/ProjectView';

const project: Project = { id: 'p1', name: 'grid-agent', path: 'C:/code/grid-agent', exists: true };
const agents = [{ id: 'claude', label: 'Claude', installed: true }];
const editor = {} as never;

function ui(over: Partial<ProjectUi> = {}): ProjectUi {
  return { chats: [], terminalIds: [], view: 'chat', activeChatId: null, ...over };
}

function setup(u: ProjectUi, onView = vi.fn(), over: { project?: Project; undelivered?: Record<string, Undelivered> } = {}) {
  const shown = over.project ?? project;
  const props = {
    project: shown, projects: [shown], ui: u, hidden: false, editor, desktop: true, onView,
    agents, starting: false, startError: null, cwdById: {},
    settings: <button type="button">settings</button>,
    undelivered: over.undelivered ?? {},
    onSend: vi.fn(), onSendNow: vi.fn(), onDismissUndelivered: vi.fn(),
    onNewTerminal: vi.fn(), onCloseShell: vi.fn(), onDirtyCount: vi.fn(),
    summaries: [], inTerminal: () => false, onChatSession: vi.fn(), onGoToTerminal: vi.fn(),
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
    expect(screen.getByRole('textbox', { name: 'task' })).toBeTruthy();
    // The folder is fixed to this project: a label, not a picker.
    expect(screen.getByLabelText('folder').textContent).toBe('grid-agent');
    expect(screen.getByRole('navigation', { name: 'breadcrumb' }).textContent).toBe('grid-agent / New chat');
  });

  it('sends the typed task for this project', async () => {
    const { props } = setup(ui());
    await userEvent.type(screen.getByRole('textbox', { name: 'task' }), 'fix it{Enter}');
    expect(props.onSend).toHaveBeenCalledWith('p1', 'claude', 'fix it');
  });

  it('breadcrumb shows the project and the active chat', () => {
    const alpha: Project = { id: 'p1', name: 'alpha', path: 'C:/work/alpha', exists: true };
    const fixBug = [{ id: 'c1', agentId: 'claude', agentLabel: 'Claude', title: 'Fix bug' }];
    setup(ui({ chats: fixBug, activeChatId: 'c1' }), vi.fn(), { project: alpha });
    expect(screen.getByRole('navigation', { name: 'breadcrumb' }).textContent).toBe('alpha / Fix bug');
  });

  it('shows the delivery banner over the active chat when its task was not delivered', async () => {
    const { props } = setup(ui({ chats, activeChatId: 'c1' }), vi.fn(), { undelivered: { c1: { text: 'fix the resize bug' } } });
    const banner = screen.getByText("Couldn't hand your task to Claude.");
    expect(banner.closest('[hidden]')).toBeNull();
    expect(screen.getByText('fix the resize bug')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(props.onSendNow).toHaveBeenCalledWith('c1');
    await userEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    expect(props.onDismissUndelivered).toHaveBeenCalledWith('c1');
  });

  it('shows no banner for a chat whose task was delivered', () => {
    setup(ui({ chats, activeChatId: 'c2' }), vi.fn(), { undelivered: { c1: { text: 'fix the resize bug' } } });
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
  });

  it("passes the banner's note and in-flight state through", () => {
    setup(ui({ chats, activeChatId: 'c1' }), vi.fn(), {
      undelivered: { c1: { text: 'fix the resize bug', note: 'not ready', sending: true } },
    });
    expect(screen.getByText('not ready')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled();
  });

  it('the banner and the tile share the chat height, so the tile shrinks rather than running off-screen', () => {
    setup(ui({ chats, activeChatId: 'c1' }), vi.fn(), { undelivered: { c1: { text: 'fix the resize bug' } } });
    const pane = screen.getAllByTestId('terminal-pane').find((p) => p.textContent === 'c1')!;
    const banner = screen.getByText("Couldn't hand your task to Claude.");
    const column = pane.parentElement!.closest<HTMLElement>('[style*="100vh"]')!;
    expect(column).toBeTruthy();
    // The column holds both; the tile itself is not given the full height again.
    expect(column.contains(banner)).toBe(true);
    expect(column.className).toMatch(/\bflex-col\b/);
    expect(pane.closest('section')!.style.height).not.toMatch(/100vh/);
    // The view is still toggled with `hidden`, never by unmounting.
    expect(column.closest('[hidden]')).toBeNull();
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

  it('the Chat | Editor | Terminal switch picks the view', async () => {
    const { props } = setup(ui({ chats, activeChatId: 'c2', view: 'editor' }));
    expect(screen.getByRole('tab', { name: 'Editor' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(props.onView).toHaveBeenCalledWith('chat');
  });
});

describe('chat-view chats', () => {
  it('renders the chat view for an sdk chat instead of a terminal tile', () => {
    setup(ui({
      chats: [{ id: 'sdk:1', agentId: 'claude-chat', agentLabel: 'Claude', title: 'Hi', kind: 'sdk', sessionId: null }],
      activeChatId: 'sdk:1',
    }));
    expect(screen.getByRole('textbox', { name: 'message' })).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });
});
