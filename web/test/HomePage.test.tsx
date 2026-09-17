import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SessionSummary } from '@rowan/shared';

/** The home screen is the terminal grid. Agent sessions appear alongside. */

const summaries: SessionSummary[] = [];

vi.mock('@/lib/useDashboardStream', () => ({
  useDashboardStream: () => ({ summaries, connected: true }),
}));

// xterm touches the DOM in ways jsdom does not model; the pane is covered
// separately by the PtyManager tests in the desktop workspace.
vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="terminal-pane">{sessionId}</div>
  ),
}));

import HomePage from '@/app/page';

const bridge = {
  pty: {
    list: vi.fn(async () => [] as Array<{ sessionId: string; state: string; cwd: string; isTerminal: boolean }>),
    createTerminal: vi.fn(async () => ({ terminalId: 'term:1', cwd: 'C:/proj/api' })),
    kill: vi.fn(async () => {}),
    markSessionEnded: vi.fn(async () => {}),
  },
};

beforeEach(() => {
  summaries.length = 0;
  bridge.pty.list.mockResolvedValue([]);
  bridge.pty.createTerminal.mockResolvedValue({ terminalId: 'term:1', cwd: 'C:/proj/api' });
  vi.stubGlobal('window', Object.assign(window, { rowan: bridge }));
});

afterEach(() => {
  delete (window as { rowan?: unknown }).rowan;
  vi.clearAllMocks();
});

describe('HomePage', () => {
  it('offers New terminal in the desktop app', async () => {
    render(<HomePage />);
    expect(await screen.findByRole('button', { name: /new terminal/i })).toBeInTheDocument();
  });

  it('opens a terminal tile showing its folder', async () => {
    render(<HomePage />);
    await userEvent.click(await screen.findByRole('button', { name: /new terminal/i }));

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
    await userEvent.click(await screen.findByRole('button', { name: /new terminal/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('terminal-pane')).not.toBeInTheDocument();
    });
  });

  it('kills the shell when its tile is closed', async () => {
    render(<HomePage />);
    await userEvent.click(await screen.findByRole('button', { name: /new terminal/i }));
    await screen.findByTestId('terminal-pane');

    await userEvent.click(screen.getByTitle(/close terminal/i));
    expect(bridge.pty.kill).toHaveBeenCalledWith('term:1');
    await waitFor(() => {
      expect(screen.queryByTestId('terminal-pane')).not.toBeInTheDocument();
    });
  });

  it('recovers terminals main still holds after a window reload', async () => {
    bridge.pty.list.mockResolvedValue([
      { sessionId: 'term:9', state: 'live', cwd: 'C:/proj/web', isTerminal: true },
      { sessionId: 'sess-1', state: 'live', cwd: 'C:/proj/api', isTerminal: false },
    ]);
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.getByTestId('terminal-pane')).toHaveTextContent('term:9');
    });
    // The session shell is not a terminal tile — it belongs to a session card.
    expect(screen.queryByText('C:/proj/api')).not.toBeInTheDocument();
  });

  it('hides the New terminal action outside the desktop app', async () => {
    delete (window as { rowan?: unknown }).rowan;
    render(<HomePage />);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /new terminal/i })).not.toBeInTheDocument();
    });
  });
});
