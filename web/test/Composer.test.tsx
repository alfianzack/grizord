import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Composer } from '@/components/Composer';

describe('Composer', () => {
  it('sends the typed text and clears the box', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByPlaceholderText(/say something/i);
    await userEvent.type(box, 'use jest instead');
    await userEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(onSend).toHaveBeenCalledWith('use jest instead');
    expect(box).toHaveValue('');
  });

  it('refuses to send whitespace', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    await userEvent.type(screen.getByPlaceholderText(/say something/i), '   ');
    await userEvent.click(screen.getByRole('button', { name: /send/i }));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('is disabled for an ended session', () => {
    render(<Composer onSend={vi.fn()} status="ended" />);
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled();
    expect(screen.getByPlaceholderText(/ended/i)).toBeDisabled();
  });

  it('says it is loading, not that the session ended, while the summary is unknown', () => {
    render(<Composer onSend={vi.fn()} status="loading" />);
    expect(screen.queryByPlaceholderText(/ended/i)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/loading/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled();
  });

  it('keeps the live placeholder while an action is merely in flight', () => {
    render(<Composer onSend={vi.fn()} disabled />);
    expect(screen.getByPlaceholderText(/say something/i)).toBeDisabled();
    expect(screen.queryByPlaceholderText(/ended/i)).not.toBeInTheDocument();
  });
});
