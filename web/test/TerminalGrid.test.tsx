import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/components/TerminalPane', () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="terminal-pane">{sessionId}</div>
  ),
}));

import { TerminalGrid } from '@/components/TerminalGrid';

const items = [
  { id: 'a', title: 'api', subtitle: 'C:/proj/api' },
  { id: 'b', title: 'web', subtitle: 'C:/proj/web' },
];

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
    await userEvent.click(screen.getByLabelText('big mode for api'));
    // Both panes must survive: remounting one tears down xterm and blanks it.
    expect(screen.getAllByTestId('terminal-pane')).toHaveLength(2);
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
});
