import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DeliveryBanner } from '@/components/DeliveryBanner';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DeliveryBanner', () => {
  it('shows the task that was not delivered', () => {
    render(<DeliveryBanner text="fix the resize bug" onSendNow={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText("Couldn't hand your task to Claude.")).toBeTruthy();
    expect(screen.getByText('fix the resize bug')).toBeTruthy();
  });

  it('Send now and dismiss call back', () => {
    const onSendNow = vi.fn();
    const onDismiss = vi.fn();
    render(<DeliveryBanner text="task" onSendNow={onSendNow} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(onSendNow).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('shows a note when one is given, and none otherwise', () => {
    const { rerender } = render(<DeliveryBanner text="task" onSendNow={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.queryByText(/doesn't look ready/)).toBeNull();
    rerender(<DeliveryBanner text="task" note="Claude doesn't look ready yet." onSendNow={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText("Claude doesn't look ready yet.")).toBeTruthy();
  });

  it('disables Send now while a send is in flight', () => {
    const onSendNow = vi.fn();
    render(<DeliveryBanner text="task" sending onSendNow={onSendNow} onDismiss={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Send now' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onSendNow).not.toHaveBeenCalled();
  });

  it('Copy writes the task to the clipboard', () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<DeliveryBanner text={'line one\nline two'} onSendNow={vi.fn()} onDismiss={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('line one\nline two');
  });
});
