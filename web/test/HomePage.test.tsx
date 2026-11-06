import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Project, SessionSummary } from '@grid-agent/shared';

/**
 * The desktop window: a sidebar of Home / projects / connections / SDK agents,
 * and a main area showing whichever is selected.
 */

const summaries: SessionSummary[] = [];

vi.mock('@/lib/useDashboardStream', () => ({
  useDashboardStream: () => ({ summaries, connected: true }),
}));

// xterm touches the DOM in ways jsdom does not model; the pane is covered
// separately by the PtyManager tests in the desktop workspace.
const paneMounts: string[] = [];
const paneUnmounts: string[] = [];

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => {
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => {
      paneMounts.push(sessionId);
      return () => { paneUnmounts.push(sessionId); };
    }, [sessionId]);
    return <div data-testid="terminal-pane">{sessionId}</div>;
  },
}));

/**
 * Panes of hidden views stay mounted and are hidden with CSS, so presence in
 * the document does not mean "on screen". These assertions are about what the
 * operator can see.
 */
function visiblePaneIds(): string[] {
  return screen.queryAllByTestId('terminal-pane')
    .filter((el) => !el.closest('[hidden]'))
    .map((el) => el.textContent ?? '');
}

// Monaco does not run in jsdom; EditorTab's own tests cover the editor.
vi.mock('@/components/MonacoView', () => ({
  MonacoView: (require('react') as typeof import('react')).forwardRef(() => null),
}));

import HomePage from '@/app/page';

const alpha: Project = { id: 'p1', name: 'alpha', path: 'C:/work/alpha', exists: true };
const beta: Project = { id: 'p2', name: 'beta', path: 'C:/work/beta', exists: true };

/** What main has pinned; projects.list reads it, open/adopt/remove change it. */
let mainProjects: Project[] = [];

const shortcutHandlers: Array<(a: 'new-terminal' | 'new-tab') => void> = [];

type Shell = {
  sessionId: string; state: string; cwd: string; isTerminal: boolean; label: string; kind: 'local' | 'ssh';
};

const bridge = {
  app: {
    onShortcut: vi.fn((cb: (a: 'new-terminal' | 'new-tab') => void) => {
      shortcutHandlers.push(cb);
      return () => {};
    }),
    pickFolder: vi.fn(async () => null),
    openInOS: vi.fn(async () => {}),
  },
  pty: {
    list: vi.fn(async () => [] as Shell[]),
    createTerminal: vi.fn(async () => ({ terminalId: 'term:home', cwd: 'C:/Users/me' })),
    kill: vi.fn(async () => {}),
    markSessionEnded: vi.fn(async () => {}),
  },
  projects: {
    list: vi.fn(async () => [...mainProjects]),
    open: vi.fn(async () => {
      if (!mainProjects.some((p) => p.id === alpha.id)) mainProjects.push(alpha);
      return alpha;
    }),
    adopt: vi.fn(async (rootId: string) => {
      if (rootId !== alpha.id) return null;
      mainProjects.push(alpha);
      return alpha;
    }),
    remove: vi.fn(async (id: string) => { mainProjects = mainProjects.filter((p) => p.id !== id); }),
    agents: vi.fn(async () => [{ id: 'claude', label: 'Claude', installed: true }]),
    startChat: vi.fn(async () => ({ chatId: 'chat:1', cwd: 'C:/work/alpha' })),
    createTerminal: vi.fn(async () => ({ terminalId: 'term:p1', cwd: 'C:/work/alpha' })),
  },
};

const startButton = () => screen.findByRole('button', { name: 'Start chat' });

async function openAlpha() {
  render(<HomePage />);
  await userEvent.click(await screen.findByRole('button', { name: '+ Open folder' }));
  await startButton();
}

async function startChatInAlpha() {
  await openAlpha();
  await userEvent.click(await startButton());
  await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));
}

beforeEach(() => {
  summaries.length = 0;
  shortcutHandlers.length = 0;
  paneMounts.length = 0;
  paneUnmounts.length = 0;
  mainProjects = [];
  localStorage.clear();
  bridge.pty.list.mockResolvedValue([]);
  vi.stubGlobal('window', Object.assign(window, { gridAgent: bridge }));
});

afterEach(() => {
  delete (window as { gridAgent?: unknown }).gridAgent;
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('HomePage', () => {
  it('opens a folder as a project and lands on its new-chat screen', async () => {
    await openAlpha();
    expect(bridge.projects.open).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(screen.getByText(/Opens the Claude CLI in C:\/work\/alpha/)).toBeVisible();
  });

  it('starting a chat adds Claude · Chat 1 under the project and shows its pane', async () => {
    await startChatInAlpha();
    expect(bridge.projects.startChat).toHaveBeenCalledWith('p1', 'claude');
    expect(bridge.projects.startChat.mock.calls[0]).toHaveLength(2);
    // The sidebar row and the project's top-bar tab both carry its name.
    expect(screen.getAllByText('Claude · Chat 1').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Start chat' })).not.toBeInTheDocument();
  });

  it('a cap error on start shows the message and adds no chat', async () => {
    bridge.projects.startChat.mockRejectedValueOnce(new Error('shell limit reached (24 open)'));
    await openAlpha();
    await userEvent.click(await startButton());

    expect(await screen.findByText('shell limit reached (24 open)')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeVisible();
    expect(screen.queryByText('Claude · Chat 1')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('terminal-pane')).toHaveLength(0);
  });

  it('switching projects keeps every pane mounted', async () => {
    mainProjects = [beta];
    await startChatInAlpha();
    const mountedOnce = [...paneMounts];
    paneUnmounts.length = 0;

    await userEvent.click(screen.getByRole('button', { name: 'beta' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual([]));
    await userEvent.click(screen.getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));

    // The same xterm as before the trip: never torn down, never rebuilt.
    expect(paneUnmounts).toEqual([]);
    expect(paneMounts).toEqual(mountedOnce);
  });

  it('Ctrl+T on a project opens its new-chat screen; Ctrl+N opens a terminal there', async () => {
    await startChatInAlpha();
    expect(shortcutHandlers.length).toBeGreaterThan(0);

    shortcutHandlers[0]('new-tab');
    expect(await startButton()).toBeVisible();

    shortcutHandlers[0]('new-terminal');
    await waitFor(() => expect(bridge.projects.createTerminal).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['term:p1']));
    expect(bridge.pty.createTerminal).not.toHaveBeenCalled();
  });

  it("a project's empty Terminal view opens its first terminal by click", async () => {
    await openAlpha();
    await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    const visible = screen.getAllByRole('button', { name: '+ New terminal' })
      .filter((el) => !el.closest('[hidden]'));
    expect(visible).toHaveLength(1);

    await userEvent.click(visible[0]);
    await waitFor(() => expect(bridge.projects.createTerminal).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['term:p1']));
  });

  it('Ctrl+N with Home selected opens a Home shell', async () => {
    render(<HomePage />);
    await screen.findByRole('button', { name: 'Home' });
    await waitFor(() => expect(shortcutHandlers.length).toBeGreaterThan(0));

    shortcutHandlers[0]('new-terminal');
    await waitFor(() => expect(bridge.pty.createTerminal).toHaveBeenCalledWith(false));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['term:home']));
    expect(bridge.projects.createTerminal).not.toHaveBeenCalled();
  });

  it('removing a project with live shells asks first and kills them on confirm', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await startChatInAlpha();

    fireEvent.contextMenu(screen.getByRole('button', { name: 'alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from sidebar' }));

    expect(confirm).toHaveBeenCalledWith('Remove alpha? This closes 1 chat(s)/terminal(s).');
    expect(bridge.pty.kill).toHaveBeenCalledWith('chat:1');
    await waitFor(() => expect(bridge.projects.remove).toHaveBeenCalledWith('p1'));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'alpha' })).not.toBeInTheDocument();
      expect(screen.queryAllByTestId('terminal-pane')).toHaveLength(0);
    });
  });

  it('cancelling project removal changes nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await startChatInAlpha();

    fireEvent.contextMenu(screen.getByRole('button', { name: 'alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from sidebar' }));

    expect(confirm).toHaveBeenCalled();
    expect(bridge.pty.kill).not.toHaveBeenCalled();
    expect(bridge.projects.remove).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(visiblePaneIds()).toEqual(['chat:1']);
  });

  it('reload re-adopts live chats under their project', async () => {
    mainProjects = [alpha];
    localStorage.setItem('grid-agent.workspace.v1', JSON.stringify({
      selection: { kind: 'project', projectId: 'p1' },
      projects: {
        p1: {
          chats: [
            { id: 'chat:1', agentId: 'claude', agentLabel: 'Claude', title: 'Claude · Chat 1' },
            { id: 'chat:gone', agentId: 'claude', agentLabel: 'Claude', title: 'Claude · Chat 2' },
          ],
          terminalIds: [],
          view: 'chat',
          activeChatId: 'chat:1',
        },
      },
      homeTerminalIds: [],
      expanded: ['p1'],
    }));
    bridge.pty.list.mockResolvedValue([
      { sessionId: 'chat:1', state: 'live', cwd: 'C:/work/alpha', isTerminal: true, label: '', kind: 'local' },
      { sessionId: 'ssh:1', state: 'live', cwd: '', isTerminal: true, label: 'me@host:22', kind: 'ssh' },
    ]);
    render(<HomePage />);

    await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));
    await waitFor(() => expect(screen.getByTestId('dot-chat:1')).toHaveAttribute('data-live', 'true'));
    // The chat main no longer holds is dropped rather than shown dead.
    expect(screen.queryByText('Claude · Chat 2')).not.toBeInTheDocument();
    // ...and its pane never mounted at all, so it never flashed "unknown session".
    expect(paneMounts).not.toContain('chat:gone');
    // The remote shell belongs to Connections, never adopted into Home.
    await userEvent.click(screen.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual([]));
  });

  it('migrates editor tabs to projects on first load', async () => {
    localStorage.setItem('grid-agent.tabs.v2', JSON.stringify({
      tabs: [
        { id: 't1', kind: 'agents', title: 'Agent', terminalIds: [] },
        { id: 't2', kind: 'editor', title: 'alpha', terminalIds: [], editorRootId: 'p1' },
      ],
      activeId: 't1',
    }));
    render(<HomePage />);

    expect(await screen.findByRole('button', { name: 'alpha' })).toBeInTheDocument();
    expect(bridge.projects.adopt).toHaveBeenCalledWith('p1');
    expect(bridge.projects.adopt).toHaveBeenCalledTimes(1);
    // The old key is left in place for a downgrade.
    expect(localStorage.getItem('grid-agent.tabs.v2')).not.toBeNull();
  });

  it('browser build shows only the Agents view', async () => {
    delete (window as { gridAgent?: unknown }).gridAgent;
    render(<HomePage />);

    expect(await screen.findByText(/No agent sessions/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Agents (SDK)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Home' })).not.toBeInTheDocument();
    expect(screen.queryByText('Projects')).not.toBeInTheDocument();
    expect(screen.queryByText('Connections')).not.toBeInTheDocument();
  });
});
