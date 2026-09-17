import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The pane is stubbed (xterm needs a real DOM), but each instance records its
 * own mount/unmount so the tests can prove a pane is never re-created when it
 * moves between the big slot and the sidebar — a plain pane count cannot tell
 * "never unmounted" apart from "unmounted and immediately remounted".
 */
const mounts: string[] = [];
const unmounts: string[] = [];

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId, onRestart }: { sessionId: string; onRestart?: (() => void) | null }) => {
    const { useEffect } = require('react') as typeof import('react');
    useEffect(() => {
      mounts.push(sessionId);
      return () => { unmounts.push(sessionId); };
    }, [sessionId]);
    return (
      <div data-testid="terminal-pane">
        {sessionId}
        {onRestart && <button type="button" onClick={onRestart}>{`restart ${sessionId}`}</button>}
      </div>
    );
  },
}));

import { TerminalGrid } from '@/components/TerminalGrid';

const items = [
  { id: 'a', title: 'api', subtitle: 'C:/proj/api' },
  { id: 'b', title: 'web', subtitle: 'C:/proj/web' },
];

beforeEach(() => {
  mounts.length = 0;
  unmounts.length = 0;
});

describe('TerminalGrid', () => {
  it('renders a pane per item with its title', () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(2);
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText('web')).toBeTruthy();
  });

  it('closes the tile it was asked to close', async () => {
    const onClose = vi.fn();
    render(<TerminalGrid items={items} onClose={onClose} />);
    await userEvent.click(screen.getByLabelText('close api'));
    expect(onClose).toHaveBeenCalledWith('a');
  });

  it('switches a tile to big mode and back', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for api'));
    expect(screen.getByLabelText('small mode for api')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('small mode for api'));
    expect(screen.getByLabelText('big mode for api')).toBeTruthy();
  });

  it('keeps every pane mounted when big mode turns on', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    expect(mounts).toEqual(['a', 'b']);
    unmounts.length = 0;

    await userEvent.click(screen.getByLabelText('big mode for api'));

    // Both panes must survive: a remount would tear down xterm and blank it.
    // Counting DOM nodes cannot tell "never unmounted" apart from "unmounted
    // and immediately remounted" — only lifecycle tracking can.
    expect(unmounts).toEqual([]);
    expect(mounts).toEqual(['a', 'b']);
  });

  it('keeps every pane mounted when swapping which tile is big', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for api'));
    unmounts.length = 0;
    const before = [...mounts];

    // Promote the sidebar tile into the big slot.
    await userEvent.click(screen.getByLabelText('big mode for web'));

    expect(unmounts).toEqual([]);
    expect(mounts).toEqual(before);
  });

  it('leaves big mode on Escape', async () => {
    render(<TerminalGrid items={items} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for api'));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByLabelText('big mode for api')).toBeTruthy();
  });

  it('drops big mode when the focused tile disappears', () => {
    const { rerender } = render(<TerminalGrid items={items} onClose={() => {}} />);
    rerender(<TerminalGrid items={[items[1]]} onClose={() => {}} />);
    expect(screen.getByLabelText('big mode for web')).toBeTruthy();
  });

  it('shows the footer control, and hides it in big mode', async () => {
    render(
      <TerminalGrid items={items} onClose={() => {}} footer={<button type="button">+ New</button>} />,
    );
    expect(screen.getByText('+ New')).toBeTruthy();
    await userEvent.click(screen.getByLabelText('big mode for api'));
    expect(screen.queryByText('+ New')).toBeNull();
  });

  it('renders nothing but the footer when there are no items', () => {
    render(<TerminalGrid items={[]} onClose={() => {}} footer={<button type="button">+ New</button>} />);
    expect(screen.queryAllByTestId('terminal-pane')).toHaveLength(0);
    expect(screen.getByText('+ New')).toBeTruthy();
  });

  it('uses a single column for a single-item grid', () => {
    const { container } = render(<TerminalGrid items={[items[0]]} onClose={() => {}} />);
    expect(container.querySelector('.grid-cols-1')).toBeTruthy();
  });

  it('forwards a per-item onRestart override down to the pane', async () => {
    const onRestart = vi.fn();
    render(<TerminalGrid items={[{ ...items[0], onRestart }]} onClose={() => {}} />);
    await userEvent.click(screen.getByText('restart a'));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });
});
