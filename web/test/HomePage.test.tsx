import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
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
    deliverFirstMessage: vi.fn(async (): Promise<'delivered' | 'timed-out'> => 'delivered'),
    pasteIntoChat: vi.fn(async (): Promise<'pasted' | 'not-ready'> => 'pasted'),
    createTerminal: vi.fn(async () => ({ terminalId: 'term:p1', cwd: 'C:/work/alpha' })),
  },
  data: {
    call: vi.fn(async (op: string, ..._args: unknown[]): Promise<{ ok: boolean; value: unknown }> => {
      if (op === 'startChatSession') return { ok: true, value: { id: 's1' } };
      if (op === 'chatHistory' || op === 'earlierHistory' || op === 'listEarlierChats') return { ok: true, value: [] };
      return { ok: true, value: undefined };
    }),
    onSessionEvent: vi.fn(() => () => {}),
  },
};

const TASK = 'fix the resize bug';
const BANNER = "Couldn't hand your task to Claude.";
const NOT_READY = "Claude doesn't look ready yet. Wait for its prompt, or use Copy.";

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** The sidebar, so its rows are not confused with the prompt box's project chips. */
const sidebar = () => within(screen.getByRole('complementary'));

/** Elements not inside a hidden view. */
function shown<T extends HTMLElement>(els: T[]): T[] {
  return els.filter((el) => !el.closest('[hidden]'));
}

/** The one prompt box on screen (Home's or a project's), once it is there. */
async function visibleTask(): Promise<HTMLElement> {
  return waitFor(() => {
    const boxes = shown(screen.getAllByRole('textbox', { name: 'task', hidden: true }));
    expect(boxes).toHaveLength(1);
    return boxes[0];
  });
}

/** Types a task into the visible prompt box and sends it once an agent is known. Terminal Claude unless told otherwise. */
async function sendTask(text = TASK, agent = 'claude') {
  const picker = await waitFor(() => {
    const [select] = shown(screen.getAllByRole('combobox', { name: 'agent', hidden: true }));
    expect(within(select).getAllByRole('option').length).toBeGreaterThan(1);
    return select;
  });
  await userEvent.selectOptions(picker, agent);
  await userEvent.type(await visibleTask(), text);
  const send = await waitFor(() => {
    const [button] = shown(screen.getAllByRole('button', { name: 'send', hidden: true }));
    expect(button).toBeEnabled();
    return button;
  });
  await userEvent.click(send);
}

async function openAlpha() {
  render(<HomePage />);
  await userEvent.click(await sidebar().findByRole('button', { name: '+ Open folder' }));
  await waitFor(() => expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent('alpha / New chat'));
  await visibleTask();
}

async function startChatInAlpha() {
  await openAlpha();
  await sendTask();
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
    expect(sidebar().getByRole('button', { name: 'alpha' })).toBeInTheDocument();
    // The project's own prompt box, its folder fixed rather than picked.
    const [folder] = shown(screen.getAllByLabelText('folder'));
    expect(folder.tagName).toBe('SPAN');
    expect(folder).toHaveTextContent('alpha');
  });

  it('starting a chat adds one titled after its task under the project and shows its pane', async () => {
    await startChatInAlpha();
    expect(bridge.projects.startChat).toHaveBeenCalledWith('p1', 'claude');
    // The task never travels with the start: it is delivered separately.
    expect(bridge.projects.startChat.mock.calls[0]).toHaveLength(2);
    expect(sidebar().getByRole('button', { name: TASK })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent(`alpha / ${TASK}`);
    expect(shown(screen.queryAllByRole('textbox', { name: 'task', hidden: true }))).toHaveLength(0);
  });

  it('a cap error on start shows the message, keeps the task and adds no chat', async () => {
    bridge.projects.startChat.mockRejectedValueOnce(new Error('shell limit reached (24 open)'));
    await openAlpha();
    await sendTask();

    expect(await screen.findByText('shell limit reached (24 open)')).toBeVisible();
    expect(await visibleTask()).toHaveValue(TASK);
    expect(sidebar().queryByText(TASK)).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('terminal-pane')).toHaveLength(0);
    expect(bridge.projects.deliverFirstMessage).not.toHaveBeenCalled();
  });

  it('typing a task on Home starts a chat titled after it and delivers the task', async () => {
    mainProjects = [alpha];
    render(<HomePage />);
    await waitFor(() => expect(shown(screen.getAllByRole('combobox', { name: 'folder', hidden: true }))[0]).toHaveValue('p1'));
    expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent(/^New chat$/);

    await sendTask();

    await waitFor(() => expect(bridge.projects.startChat).toHaveBeenCalledWith('p1', 'claude'));
    await waitFor(() => expect(bridge.projects.deliverFirstMessage).toHaveBeenCalledWith('chat:1', 'claude', TASK));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));
    expect(sidebar().getByRole('button', { name: TASK })).toBeInTheDocument();
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('a timed-out delivery shows the banner, and Send now pastes and clears it', async () => {
    bridge.projects.deliverFirstMessage.mockResolvedValueOnce('timed-out');
    await startChatInAlpha();

    expect(await screen.findByText(BANNER)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Send now' }));

    expect(bridge.projects.pasteIntoChat).toHaveBeenCalledWith('chat:1', 'claude', TASK);
    await waitFor(() => expect(screen.queryByText(BANNER)).not.toBeInTheDocument());
  });

  it('Send now that finds Claude not ready keeps the banner and says why', async () => {
    bridge.projects.deliverFirstMessage.mockResolvedValueOnce('timed-out');
    bridge.projects.pasteIntoChat.mockResolvedValueOnce('not-ready');
    await startChatInAlpha();

    await userEvent.click(await screen.findByRole('button', { name: 'Send now' }));

    expect(await screen.findByText(NOT_READY)).toBeVisible();
    expect(screen.getByText(BANNER)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send now' })).toBeEnabled();
  });

  it('Send now that fails keeps the banner with the same note', async () => {
    bridge.projects.deliverFirstMessage.mockResolvedValueOnce('timed-out');
    bridge.projects.pasteIntoChat.mockRejectedValueOnce(new Error('gone'));
    await startChatInAlpha();

    await userEvent.click(await screen.findByRole('button', { name: 'Send now' }));

    expect(await screen.findByText(NOT_READY)).toBeVisible();
    expect(screen.getByText(BANNER)).toBeVisible();
  });

  it('a double click on Send now pastes once', async () => {
    bridge.projects.deliverFirstMessage.mockResolvedValueOnce('timed-out');
    const paste = deferred<'pasted' | 'not-ready'>();
    bridge.projects.pasteIntoChat.mockReturnValueOnce(paste.promise);
    await startChatInAlpha();

    const send = await screen.findByRole('button', { name: 'Send now' });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));

    paste.resolve('pasted');
    await waitFor(() => expect(screen.queryByText(BANNER)).not.toBeInTheDocument());
    expect(bridge.projects.pasteIntoChat).toHaveBeenCalledTimes(1);
  });

  it('a chat closed while its task is being delivered gets no banner when delivery times out', async () => {
    const delivery = deferred<'delivered' | 'timed-out'>();
    bridge.projects.deliverFirstMessage.mockReturnValueOnce(delivery.promise);
    await startChatInAlpha();

    await userEvent.click(sidebar().getByRole('button', { name: `close ${TASK}` }));
    await waitFor(() => expect(sidebar().queryByRole('button', { name: TASK })).not.toBeInTheDocument());
    delivery.resolve('timed-out');
    await delivery.promise;
    // Let the outcome's handler run, then look: nothing came back.
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send now', hidden: true })).not.toBeInTheDocument();
  });

  it('a blank task starts a chat with the default title and delivers nothing', async () => {
    await openAlpha();
    const [picker] = shown(screen.getAllByRole('combobox', { name: 'agent', hidden: true }));
    await waitFor(() => expect(within(picker).getAllByRole('option')).toHaveLength(2));
    await userEvent.selectOptions(picker, 'claude');
    const [send] = shown(screen.getAllByRole('button', { name: 'send', hidden: true }));
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);

    await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));
    expect(bridge.projects.startChat).toHaveBeenCalledWith('p1', 'claude');
    expect(sidebar().getByRole('button', { name: 'Claude · Chat 1' })).toBeInTheDocument();
    expect(bridge.projects.deliverFirstMessage).not.toHaveBeenCalled();
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('starting a chat from Home while the sidebar shows Servers switches it to Chats', async () => {
    mainProjects = [alpha];
    render(<HomePage />);
    await waitFor(() => expect(shown(screen.getAllByRole('combobox', { name: 'folder', hidden: true }))[0]).toHaveValue('p1'));
    await userEvent.click(sidebar().getByRole('tab', { name: 'Servers' }));
    expect(sidebar().getByRole('tab', { name: 'Servers' })).toHaveAttribute('aria-selected', 'true');
    // Servers showed the remote panes; + New chat goes back to Home, the tab stays.
    await userEvent.click(sidebar().getByRole('button', { name: 'New chat' }));

    await sendTask();

    await waitFor(() => expect(sidebar().getByRole('tab', { name: 'Chats' })).toHaveAttribute('aria-selected', 'true'));
    expect(sidebar().getByRole('button', { name: TASK })).toBeInTheDocument();
  });

  it("a project's + starts a chat-view chat at once, with an empty message box", async () => {
    mainProjects = [alpha];
    render(<HomePage />);
    await waitFor(() => expect(bridge.projects.agents).toHaveBeenCalled());
    await userEvent.click(await sidebar().findByRole('button', { name: 'new chat in alpha' }));

    await waitFor(() => expect(shown(screen.getAllByRole('textbox', { name: 'message', hidden: true }))).toHaveLength(1));
    expect(visiblePaneIds()).toEqual([]);
    expect(bridge.projects.startChat).not.toHaveBeenCalled();
    expect(bridge.data.call).not.toHaveBeenCalledWith('startChatSession', expect.anything(), expect.anything());
    expect(sidebar().getByRole('button', { name: 'Claude · Chat 1' })).toBeInTheDocument();
  });

  it('opens an earlier Claude Code chat from the sidebar in chat view, with its history', async () => {
    mainProjects = [alpha];
    localStorage.setItem('grid-agent.workspace.v1', JSON.stringify({
      selection: { kind: 'home' }, projects: {}, homeTerminalIds: [], expanded: ['p1'],
    }));
    const original = bridge.data.call.getMockImplementation()!;
    onTestFinished(() => { bridge.data.call.mockImplementation(original); });
    bridge.data.call.mockImplementation(async (op: string) => {
      if (op === 'listEarlierChats') {
        return { ok: true, value: [{ sdkSessionId: 'ext-1', title: 'Settings menu rework', lastModified: Date.now(), createdAt: null, source: 'terminal', gridSessionId: null }] };
      }
      if (op === 'earlierHistory') return { ok: true, value: [{ seq: 1, ts: 0, type: 'user_message', payload: { text: 'move the theme picker' } }] };
      return { ok: true, value: [] };
    });
    render(<HomePage />);
    await userEvent.click(await sidebar().findByRole('button', { name: /Earlier chats \(1\)/ }));
    await userEvent.click(sidebar().getByRole('button', { name: /Settings menu rework/ }));

    expect(await screen.findByText('move the theme picker')).toBeInTheDocument();
    expect(bridge.data.call).toHaveBeenCalledWith('earlierHistory', 'p1', 'ext-1');
    expect(screen.getByText(/Started in the terminal/)).toBeInTheDocument();
    expect(sidebar().getByRole('button', { name: 'Settings menu rework' })).toBeInTheDocument();

    // Opening it again goes back to the same chat rather than adding a second one.
    const row = () => sidebar().queryByRole('button', { name: /Settings menu rework.*terminal/ });
    const toggle = sidebar().queryByRole('button', { name: /Earlier chats/ });
    if (!row() && toggle) await userEvent.click(toggle);
    const again = row();
    if (again) await userEvent.click(again);
    expect(sidebar().getAllByRole('button', { name: 'Settings menu rework' })).toHaveLength(1);
  });

  it('lists Claude (chat) first and selected, and the CLI agents as terminal', async () => {
    mainProjects = [alpha];
    render(<HomePage />);
    const picker = await waitFor(() => {
      const [select] = shown(screen.getAllByRole('combobox', { name: 'agent', hidden: true }));
      expect(within(select).getAllByRole('option')).toHaveLength(2);
      return select;
    });
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['Claude (chat)', 'Claude (terminal)']);
    expect(picker).toHaveValue('claude-chat');
  });

  it('a task sent with Claude (chat) starts a chat session and shows the chat view', async () => {
    await openAlpha();
    await sendTask(TASK, 'claude-chat');
    await waitFor(() => expect(bridge.data.call).toHaveBeenCalledWith('startChatSession', 'p1', { prompt: TASK }));
    await waitFor(() => expect(shown(screen.getAllByRole('textbox', { name: 'message', hidden: true }))).toHaveLength(1));
    expect(visiblePaneIds()).toEqual([]);
    expect(bridge.projects.startChat).not.toHaveBeenCalled();
    expect(sidebar().getByRole('button', { name: TASK })).toBeInTheDocument();
  });

  it('a chat-view chat whose session is live shows a green dot', async () => {
    summaries.push({
      id: 's1', agentId: 'grid-agent-chat', agentName: 'Claude (chat)', state: 'running', currentActivity: null,
      turns: 0, costUsd: 0, startedAt: 1, endedAt: null, origin: 'new', parentSessionId: null, pendingRequest: null,
    });
    await openAlpha();
    await sendTask(TASK, 'claude-chat');
    const row = await sidebar().findByRole('button', { name: TASK });
    expect(row.parentElement!.querySelector('[data-live]')).toHaveAttribute('data-live', 'true');
  });

  it("the Servers tab shows the remote panes, as Connections does", async () => {
    mainProjects = [alpha];
    render(<HomePage />);
    await userEvent.click(await sidebar().findByRole('tab', { name: 'Servers' }));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent('Servers'));
    expect(sidebar().getByRole('button', { name: /show open connections/ })).toHaveAttribute('aria-current', 'page');
  });

  it('Chats after Servers brings back the chat that was on screen', async () => {
    await startChatInAlpha();
    await userEvent.click(sidebar().getByRole('tab', { name: 'Servers' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual([]));

    await userEvent.click(sidebar().getByRole('tab', { name: 'Chats' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));
    expect(sidebar().getByRole('button', { name: TASK })).toHaveAttribute('aria-current', 'page');
  });

  it('a rejected delivery shows the banner too, and closing the chat drops it', async () => {
    bridge.projects.deliverFirstMessage.mockRejectedValueOnce(new Error('gone'));
    await startChatInAlpha();
    expect(await screen.findByText(BANNER)).toBeVisible();

    await userEvent.click(sidebar().getByRole('button', { name: `close ${TASK}` }));
    await waitFor(() => expect(screen.queryByText(BANNER)).not.toBeInTheDocument());
  });

  it('+ New chat preselects the project that was showing', async () => {
    mainProjects = [alpha, beta];
    render(<HomePage />);
    await userEvent.click(await sidebar().findByRole('button', { name: 'beta' }));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent('beta / New chat'));

    await userEvent.click(sidebar().getByRole('button', { name: 'New chat' }));

    await waitFor(() => expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent(/^New chat$/));
    const [folder] = shown(screen.getAllByRole('combobox', { name: 'folder', hidden: true }));
    expect(folder).toHaveValue('p2');
  });

  it('the settings menu opens Agents (SDK)', async () => {
    render(<HomePage />);
    await userEvent.click(await screen.findByRole('button', { name: 'settings' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Agents (SDK)' }));

    expect(await screen.findByText(/No agent sessions/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'new agent session →' })).toBeVisible();
  });

  it('switching projects keeps every pane mounted', async () => {
    mainProjects = [beta];
    await startChatInAlpha();
    const mountedOnce = [...paneMounts];
    paneUnmounts.length = 0;

    await userEvent.click(sidebar().getByRole('button', { name: 'beta' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual([]));
    await userEvent.click(sidebar().getByRole('button', { name: 'alpha' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['chat:1']));

    // The same xterm as before the trip: never torn down, never rebuilt.
    expect(paneUnmounts).toEqual([]);
    expect(paneMounts).toEqual(mountedOnce);
  });

  it('Ctrl+T on a project opens its new-chat screen; Ctrl+N opens a terminal there', async () => {
    await startChatInAlpha();
    expect(shortcutHandlers.length).toBeGreaterThan(0);

    shortcutHandlers[0]('new-tab');
    await waitFor(() => expect(visiblePaneIds()).toEqual([]));
    expect(await visibleTask()).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent('alpha / New chat');

    shortcutHandlers[0]('new-terminal');
    await waitFor(() => expect(bridge.projects.createTerminal).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['term:p1']));
    expect(bridge.pty.createTerminal).not.toHaveBeenCalled();
  });

  it("a project's empty Terminal view opens its first terminal by click", async () => {
    await openAlpha();
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    const visible = screen.getAllByRole('button', { name: '+ New terminal' })
      .filter((el) => !el.closest('[hidden]'));
    expect(visible).toHaveLength(1);

    await userEvent.click(visible[0]);
    await waitFor(() => expect(bridge.projects.createTerminal).toHaveBeenCalledWith('p1'));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['term:p1']));
  });

  it('Ctrl+N with Home selected opens a Home shell in its Terminal view', async () => {
    render(<HomePage />);
    await visibleTask();
    await waitFor(() => expect(shortcutHandlers.length).toBeGreaterThan(0));

    shortcutHandlers[0]('new-terminal');
    await waitFor(() => expect(bridge.pty.createTerminal).toHaveBeenCalledWith(false));
    await waitFor(() => expect(visiblePaneIds()).toEqual(['term:home']));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(bridge.projects.createTerminal).not.toHaveBeenCalled();

    // Back to the prompt: the shell stays mounted behind it.
    await userEvent.click(screen.getByRole('tab', { name: 'New chat' }));
    expect(visiblePaneIds()).toEqual([]);
    expect(paneUnmounts).toEqual([]);
    expect(await visibleTask()).toBeVisible();
  });

  it('removing a project with live shells asks first and kills them on confirm', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await startChatInAlpha();

    fireEvent.contextMenu(sidebar().getByRole('button', { name: 'alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from sidebar' }));

    expect(confirm).toHaveBeenCalledWith('Remove alpha? This closes 1 chat(s)/terminal(s).');
    expect(bridge.pty.kill).toHaveBeenCalledWith('chat:1');
    await waitFor(() => expect(bridge.projects.remove).toHaveBeenCalledWith('p1'));
    await waitFor(() => {
      expect(sidebar().queryByRole('button', { name: 'alpha' })).not.toBeInTheDocument();
      expect(screen.queryAllByTestId('terminal-pane')).toHaveLength(0);
    });
  });

  it('cancelling project removal changes nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await startChatInAlpha();

    fireEvent.contextMenu(sidebar().getByRole('button', { name: 'alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove from sidebar' }));

    expect(confirm).toHaveBeenCalled();
    expect(bridge.pty.kill).not.toHaveBeenCalled();
    expect(bridge.projects.remove).not.toHaveBeenCalled();
    expect(sidebar().getByRole('button', { name: 'alpha' })).toBeInTheDocument();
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
    await userEvent.click(sidebar().getByRole('button', { name: 'New chat' }));
    await waitFor(() => expect(visiblePaneIds()).toEqual([]));
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(visiblePaneIds()).toEqual([]);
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

    expect(await sidebar().findByRole('button', { name: 'alpha' })).toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
    expect(screen.queryByText('Projects')).not.toBeInTheDocument();
    expect(screen.queryByText('Connections')).not.toBeInTheDocument();
  });
});
