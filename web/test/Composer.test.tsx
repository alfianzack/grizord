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
    render(<Composer onSend={vi.fn()} disabled />);
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled();
    expect(screen.getByPlaceholderText(/ended/i)).toBeDisabled();
  });
});
