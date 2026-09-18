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

  /**
   * Two columns is the ceiling. A third does not leave room for an 80-column
   * shell, so tiles past the second go onto a new row and the page scrolls.
   */
  it.each([2, 3, 4, 5, 6, 9])('keeps %i tiles at two columns, never three', (n) => {
    const list = Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `t${i}` }));
    const { container } = render(<TerminalGrid items={list} onClose={() => {}} />);
    expect(container.querySelector('.grid-cols-2')).toBeTruthy();
    expect(container.querySelector('.grid-cols-3')).toBeNull();
  });

  it('forwards a per-item onRestart override down to the pane', async () => {
    const onRestart = vi.fn();
    render(<TerminalGrid items={[{ ...items[0], onRestart }]} onClose={() => {}} />);
    await userEvent.click(screen.getByText('restart a'));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });
});

/**
 * Big mode puts one terminal in a tall left slot and stacks the rest down a
 * right-hand column. With enough tiles that column has to scroll — and it has to
 * scroll WITHOUT taking the big terminal with it, and without the tiles being
 * wrapped in a scroll box of their own, which would unmount them.
 */
describe('TerminalGrid big mode layout', () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, title: `t-${id}` }));

  async function big(list = many) {
    const view = render(<TerminalGrid items={list} onClose={() => {}} />);
    await userEvent.click(screen.getByLabelText('big mode for t-a'));
    const grid = view.container.firstChild as HTMLElement;
    const bigTile = screen.getByLabelText('small mode for t-a').closest('section') as HTMLElement;
    return { ...view, grid, bigTile };
  }

  it('scrolls the grid rather than letting the sidebar overflow the window', async () => {
    const { grid } = await big();
    expect(grid.style.overflowY).toBe('auto');
    expect(grid.style.height).toBe('calc(100vh - 9rem)');
  });

  it('gives sidebar tiles a floor height so they scroll instead of squashing', async () => {
    const { grid } = await big();
    // Five sidebar tiles, each at least 15rem — past the window height, so the
    // column scrolls instead of dividing the space into useless slivers.
    expect(grid.style.gridTemplateRows).toBe('repeat(5, minmax(15rem, 1fr))');
  });

  it('pins the big terminal so scrolling the sidebar does not carry it off', async () => {
    const { bigTile } = await big();
    expect(bigTile.style.position).toBe('sticky');
    expect(bigTile.style.top).toBe('0px');
    // Stretching would make it as tall as every row combined, which is exactly
    // what sticky is here to avoid.
    expect(bigTile.style.alignSelf).toBe('start');
    expect(bigTile.style.height).toBe('calc(100vh - 9rem)');
  });

  it('gives the sidebar a column wide enough not to wrap a prompt to pieces', async () => {
    const { grid } = await big();
    expect(grid.style.gridTemplateColumns).toBe('1fr 24rem');
  });

  it('keeps every tile a direct child of the one scrolling grid', async () => {
    const { grid } = await big();
    // A wrapper around the sidebar would unmount those panes and blank them.
    const sections = Array.from(grid.querySelectorAll('section'));
    expect(sections).toHaveLength(6);
    for (const s of sections) expect(s.parentElement).toBe(grid);
  });

  it('does not unmount a single pane when the sidebar becomes scrollable', async () => {
    mounts.length = 0;
    unmounts.length = 0;
    await big();
    expect(unmounts).toEqual([]);
    expect(mounts).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('leaves the small grid unscrolled and unsized', () => {
    const { container } = render(<TerminalGrid items={many} onClose={() => {}} />);
    const grid = container.firstChild as HTMLElement;
    expect(grid.style.overflowY).toBe('');
    expect(grid.style.height).toBe('');
  });
});
