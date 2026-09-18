import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SessionSummary } from '@grizord/shared';

/** The home screen is the terminal grid. Agent sessions appear alongside. */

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
 * Panes of inactive tabs stay mounted and are hidden with CSS, so presence in
 * the document no longer means "on screen". These assertions are about what the
 * operator can see.
 */
function visiblePaneIds(): string[] {
  return screen.queryAllByTestId('terminal-pane')
    .filter((el) => !el.closest('[hidden]'))
    .map((el) => el.textContent ?? '');
}

import HomePage from '@/app/page';

const shortcutHandlers: Array<(a: 'new-terminal' | 'new-tab') => void> = [];

const bridge = {
  app: {
    // The tab shell subscribes on mount; tests can fire a shortcut by calling
    // the captured handler.
    onShortcut: vi.fn((cb: (a: 'new-terminal' | 'new-tab') => void) => {
      shortcutHandlers.push(cb);
      return () => {};
    }),
    pickFolder: vi.fn(async () => null),
    openInOS: vi.fn(async () => {}),
  },
  pty: {
    list: vi.fn(async () => [] as Array<{
      sessionId: string; state: string; cwd: string; isTerminal: boolean; kind: 'local' | 'ssh';
    }>),
    createTerminal: vi.fn(async () => ({ terminalId: 'term:1', cwd: 'C:/proj/api' })),
    kill: vi.fn(async () => {}),
    markSessionEnded: vi.fn(async () => {}),
  },
};

const closeConnectionTab = () => screen.getByRole('button', { name: /close connection/i });
const reopenConnectionTab = () => screen.findByRole('button', { name: /reopen.*connection/i });

beforeEach(() => {
  summaries.length = 0;
  shortcutHandlers.length = 0;
  paneMounts.length = 0;
  paneUnmounts.length = 0;
  localStorage.clear();
  bridge.pty.list.mockResolvedValue([]);
  bridge.pty.createTerminal.mockResolvedValue({ terminalId: 'term:1', cwd: 'C:/proj/api' });
  vi.stubGlobal('window', Object.assign(window, { grizord: bridge }));
});

afterEach(() => {
  delete (window as { grizord?: unknown }).grizord;
  vi.clearAllMocks();
});

describe('HomePage', () => {
  it('offers New terminal in the desktop app', async () => {
    render(<HomePage />);
    expect((await screen.findAllByRole('button', { name: /new terminal/i })).length)
      .toBeGreaterThan(0);
  });

  it('opens a terminal tile showing its folder', async () => {
    render(<HomePage />);
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);

    await waitFor(() => {
      expect(screen.getByTestId('terminal-pane')).toHaveTextContent('term:1');
    });
    // Folder name prominent, full path alongside it.
    expect(screen.getByText('api')).toBeInTheDocument();
    expect(screen.getByText('C:/proj/api')).toBeInTheDocument();
  });

  it('does not open a tile when the folder dialog is cancelled', async () => {
    bridge.pty.createTerminal.mockResolvedValue(null as never);
    render(<HomePage />);
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);
    await waitFor(() => {
      expect(screen.queryByTestId('terminal-pane')).not.toBeInTheDocument();
    });
  });

  it('kills the shell when its tile is closed', async () => {
    render(<HomePage />);
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);
    await screen.findByTestId('terminal-pane');

    await userEvent.click(screen.getByTitle(/close terminal/i));
    expect(bridge.pty.kill).toHaveBeenCalledWith('term:1');
    await waitFor(() => {
      expect(screen.queryByTestId('terminal-pane')).not.toBeInTheDocument();
    });
  });

  it('recovers terminals main still holds after a window reload', async () => {
    bridge.pty.list.mockResolvedValue([
      { sessionId: 'term:9', state: 'live', cwd: 'C:/proj/web', isTerminal: true, kind: 'local' },
      { sessionId: 'sess-1', state: 'live', cwd: 'C:/proj/api', isTerminal: false, kind: 'local' },
    ]);
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-pane')).toHaveTextContent('term:9');
    });
    // The session shell is not a terminal tile — it belongs to a session card.
    expect(screen.queryByText('C:/proj/api')).not.toBeInTheDocument();
  });

  it('does not adopt a remote SSH shell into the Terminals tab as an orphan', async () => {
    bridge.pty.list.mockResolvedValue([
      { sessionId: 'term:9', state: 'live', cwd: 'C:/proj/web', isTerminal: true, kind: 'local' },
      { sessionId: 'ssh:1', state: 'live', cwd: '', isTerminal: true, kind: 'ssh' },
    ]);
    render(<HomePage />);
    // The remote shell belongs to the Connection tab. That tab stays mounted so
    // its pane is not torn down, but it must not be on screen from here.
    await waitFor(() => {
      expect(visiblePaneIds()).toEqual(['term:9']);
    });
  });

  it('hides the New terminal action outside the desktop app', async () => {
    delete (window as { grizord?: unknown }).grizord;
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.queryAllByRole('button', { name: /new terminal/i })).toHaveLength(0);
    });
  });

  it('opens a terminal when main reports the Ctrl+N shortcut', async () => {
    render(<HomePage />);
    await waitFor(() => expect(shortcutHandlers.length).toBeGreaterThan(0));

    shortcutHandlers[0]('new-terminal');
    await waitFor(() => {
      expect(bridge.pty.createTerminal).toHaveBeenCalled();
    });
  });

  it('opens a tab when main reports the Ctrl+T shortcut', async () => {
    render(<HomePage />);
    await waitFor(() => expect(shortcutHandlers.length).toBeGreaterThan(0));

    // The default layout already has one Terminal tab; + and Ctrl+T add more
    // of the same kind, so the next one is numbered.
    expect(screen.queryByRole('button', { name: /^Terminal 2/ })).not.toBeInTheDocument();
    shortcutHandlers[0]('new-tab');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Terminal 2/ })).toBeInTheDocument();
    });
  });

  it('adds a tab when + is clicked, with no menu to get clipped', async () => {
    render(<HomePage />);
    await screen.findByRole('button', { name: /^Agent/ });
    await userEvent.click(screen.getByRole('button', { name: /new tab/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Terminal 2/ })).toBeInTheDocument();
    });
  });

  it('keeps each tab holding its own terminals', async () => {
    bridge.pty.createTerminal
      .mockResolvedValueOnce({ terminalId: 'term:a', cwd: 'C:/proj/one' })
      .mockResolvedValueOnce({ terminalId: 'term:b', cwd: 'C:/proj/two' });

    render(<HomePage />);
    // Two terminals in the first tab.
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);
    await screen.findByText('one');
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);
    await screen.findByText('two');

    // A second tab starts empty — the first tab's terminals stay with it.
    await userEvent.click(screen.getByRole('button', { name: /new tab/i }));
    await waitFor(() => {
      expect(screen.getByText('one')).not.toBeVisible();
      expect(screen.getByText('two')).not.toBeVisible();
    });

    // Back to the first tab: both are still there.
    await userEvent.click(screen.getByRole('button', { name: /^Agent/ }));
    await waitFor(() => {
      expect(screen.getByText('one')).toBeInTheDocument();
      expect(screen.getByText('two')).toBeInTheDocument();
    });
  });

  /**
   * The regression behind a tile coming back black.
   *
   * Switching tabs used to unmount the inactive tab, which disposed every xterm
   * in it. Coming back rebuilt the terminal and replayed the scrollback into it
   * — raw TUI bytes, absolute cursor moves and all, re-run against a fresh grid.
   * The tile came back black, or without a prompt. Keeping the pane mounted is
   * the fix, so a pane must never unmount on a tab switch.
   */
  it('never unmounts a terminal when the operator switches tabs and comes back', async () => {
    bridge.pty.createTerminal.mockResolvedValueOnce({ terminalId: 'term:a', cwd: 'C:/proj/one' });

    render(<HomePage />);
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);
    await screen.findByText('one');
    paneUnmounts.length = 0;
    const mountedOnce = [...paneMounts];

    // Agent -> Connection -> Agent, the round trip that left the tile black.
    await userEvent.click(screen.getByRole('button', { name: /^Connection/ }));
    await waitFor(() => expect(screen.getByText('one')).not.toBeVisible());
    await userEvent.click(screen.getByRole('button', { name: /^Agent/ }));
    await waitFor(() => expect(screen.getByText('one')).toBeVisible());

    // Still the same xterm it was before the trip: never torn down, never
    // rebuilt from a replay.
    expect(paneUnmounts).toEqual([]);
    expect(paneMounts).toEqual(mountedOnce);
  });

  it('keeps the panes of a hidden tab in the document so they are not rebuilt', async () => {
    bridge.pty.createTerminal.mockResolvedValueOnce({ terminalId: 'term:a', cwd: 'C:/proj/one' });

    render(<HomePage />);
    await userEvent.click((await screen.findAllByRole('button', { name: /new terminal/i }))[0]);
    await screen.findByText('one');

    await userEvent.click(screen.getByRole('button', { name: /^Connection/ }));

    // Present but not on screen — the distinction the whole fix rests on.
    await waitFor(() => {
      expect(screen.getByTestId('terminal-pane')).toBeInTheDocument();
      expect(visiblePaneIds()).toEqual([]);
    });
  });

  it('offers no control to reopen the Connection tab while one is already open', async () => {
    render(<HomePage />);
    await screen.findByRole('button', { name: /^Connection/ });
    expect(screen.queryByRole('button', { name: /reopen.*connection/i })).not.toBeInTheDocument();
  });

  it('kills every open remote shell when the Connection tab is closed', async () => {
    // The Connection tab keeps its remote panes in component state, not in tab
    // state (terminalIds is always [] for it), so closing it cannot rely on
    // the terminalIds cleanup path local tabs use. Without this, a closed
    // Connection tab leaves ssh shells registered against the 12-shell cap
    // with nothing able to show or close them.
    bridge.pty.list.mockResolvedValue([
      { sessionId: 'ssh:1', state: 'live', cwd: '', isTerminal: true, kind: 'ssh' },
      { sessionId: 'term:9', state: 'live', cwd: 'C:/proj', isTerminal: true, kind: 'local' },
    ]);
    render(<HomePage />);
    await screen.findByRole('button', { name: /^Connection/ });

    await userEvent.click(closeConnectionTab());

    await waitFor(() => expect(bridge.pty.kill).toHaveBeenCalledWith('ssh:1'));
    expect(bridge.pty.kill).not.toHaveBeenCalledWith('term:9');
  });

  it('recreates the Connection tab through a control that appears only once it is gone', async () => {
    render(<HomePage />);
    await screen.findByRole('button', { name: /^Connection/ });

    await userEvent.click(closeConnectionTab());
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /^Connection/ })).not.toBeInTheDocument();
    });

    const reopen = await reopenConnectionTab();
    await userEvent.click(reopen);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Connection/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /reopen.*connection/i })).not.toBeInTheDocument();
    });
  });
});
