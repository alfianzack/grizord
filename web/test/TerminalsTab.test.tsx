import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The pane is stubbed (xterm needs a real DOM), but each instance records its
 * own mount/unmount so the tests can prove a terminal is not re-created when it
 * moves between the big slot and the sidebar.
 */
const mounts: string[] = [];
const unmounts: string[] = [];

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => {
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => {
      mounts.push(sessionId);
      return () => { unmounts.push(sessionId); };
    }, [sessionId]);
    return <div data-testid={`pane-${sessionId}`} />;
  },
}));

import { TerminalsTab } from '@/components/TerminalsTab';

const cwdById = {
  't1': 'C:/proj/grid-agent',
  't2': 'C:/proj/api',
  't3': 'C:/proj/web',
};

function renderTab(ids = ['t1', 't2', 't3']) {
  return render(
    <TerminalsTab
      terminalIds={ids}
      cwdById={cwdById}
      desktop
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

beforeEach(() => {
  mounts.length = 0;
  unmounts.length = 0;
});

describe('TerminalsTab big mode', () => {
  it('offers big mode on every tile in the default grid', () => {
    renderTab();
    expect(screen.getAllByRole('button', { name: /^big mode for/i })).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /small mode/i })).not.toBeInTheDocument();
  });

  it('swaps the button to small mode on the focused tile only', async () => {
    renderTab();
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);

    expect(screen.getByRole('button', { name: 'small mode for grid-agent' })).toBeInTheDocument();
    // The other two keep offering big mode, so you can swap without leaving.
    expect(screen.getAllByRole('button', { name: /^big mode for/i })).toHaveLength(2);
  });

  it('returns to the even grid when small mode is clicked', async () => {
    renderTab();
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);
    await userEvent.click(screen.getByRole('button', { name: /small mode/i }));

    expect(screen.getAllByRole('button', { name: /^big mode for/i })).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /small mode/i })).not.toBeInTheDocument();
  });

  it('returns to the grid on Escape', async () => {
    renderTab();
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);
    await userEvent.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /small mode/i })).not.toBeInTheDocument();
    });
  });

  it('does not re-create any terminal when entering big mode', async () => {
    renderTab();
    expect(mounts).toEqual(['t1', 't2', 't3']);
    unmounts.length = 0;

    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);

    // This is the point of keeping every tile in one grid: a remount would tear
    // down xterm and blank the pane.
    expect(unmounts).toEqual([]);
    expect(mounts).toEqual(['t1', 't2', 't3']);
  });

  it('does not re-create any terminal when swapping which one is big', async () => {
    renderTab();
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);
    unmounts.length = 0;
    const before = [...mounts];

    // Promote a sidebar terminal into the big slot.
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);

    expect(unmounts).toEqual([]);
    expect(mounts).toEqual(before);
  });

  it('keeps every terminal on screen in big mode, not just the focused one', async () => {
    renderTab();
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);

    expect(screen.getByTestId('pane-t1')).toBeInTheDocument();
    expect(screen.getByTestId('pane-t2')).toBeInTheDocument();
    expect(screen.getByTestId('pane-t3')).toBeInTheDocument();
  });

  it('hides the new-terminal placeholder while focused, and restores it after', async () => {
    renderTab();
    expect(screen.getByRole('button', { name: /new terminal/i })).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);
    expect(screen.queryByRole('button', { name: /new terminal/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /small mode/i }));
    expect(screen.getByRole('button', { name: /new terminal/i })).toBeInTheDocument();
  });

  it('falls back to the grid when the focused terminal is closed', async () => {
    const { rerender } = renderTab();
    await userEvent.click(screen.getAllByRole('button', { name: /^big mode for/i })[0]);
    expect(screen.getByRole('button', { name: 'small mode for grid-agent' })).toBeInTheDocument();

    rerender(
      <TerminalsTab
        terminalIds={['t2', 't3']}
        cwdById={cwdById}
        desktop
        onOpen={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /small mode/i })).not.toBeInTheDocument();
    });
    expect(screen.getAllByRole('button', { name: /^big mode for/i })).toHaveLength(2);
  });

  it('offers no big mode outside the desktop app', () => {
    render(
      <TerminalsTab
        terminalIds={['t1']}
        cwdById={cwdById}
        desktop={false}
        onOpen={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /big mode/i })).not.toBeInTheDocument();
  });
});

describe('TerminalsTab empty state', () => {
  it('offers a clickable + New terminal with no shells open', async () => {
    const onOpen = vi.fn();
    render(<TerminalsTab terminalIds={[]} cwdById={{}} desktop onOpen={onOpen} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: '+ New terminal' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
