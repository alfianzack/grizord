import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { PendingRequest } from '@grid-agent/shared';
import { ChatTranscript } from '@/components/chat/ChatTranscript';
import type { ChatItem } from '@/lib/chat-items';

const perm = (over: Partial<PendingRequest> = {}): PendingRequest => ({
  requestId: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'npm test' },
  questions: null, since: 0, canAlwaysAllow: true, alwaysLabel: 'Allow always', ...over,
});

function show(items: ChatItem[], extra: Partial<Parameters<typeof ChatTranscript>[0]> = {}) {
  const onDecide = vi.fn();
  const onAnswer = vi.fn();
  render(<ChatTranscript items={items} liveText="" pending={null} busy={false} onDecide={onDecide} onAnswer={onAnswer} {...extra} />);
  return { onDecide, onAnswer };
}

describe('ChatTranscript', () => {
  it('renders the user as a bubble and Claude as markdown', () => {
    show([
      { kind: 'user', key: 'u', text: 'add a toggle' },
      { kind: 'assistant', key: 'a', text: '## Plan\n\nUse `SettingsMenu`' },
    ]);
    expect(screen.getByTestId('user-bubble')).toHaveTextContent('add a toggle');
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeInTheDocument();
  });

  it('shows streaming text while Claude is typing', () => {
    show([], { liveText: 'Thinking out loud' });
    expect(screen.getByText('Thinking out loud')).toBeInTheDocument();
  });

  it('hides Allow always when the SDK offered no rule', () => {
    show([], { pending: perm({ canAlwaysAllow: false, alwaysLabel: null }) });
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow always' })).toBeNull();
  });

  it('Allow always decides allow with always set', () => {
    const { onDecide } = show([], { pending: perm() });
    fireEvent.click(screen.getByRole('button', { name: 'Allow always' }));
    expect(onDecide).toHaveBeenCalledWith('r1', 'allow', undefined, true);
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecide).toHaveBeenLastCalledWith('r1', 'deny', undefined, false);
  });

  it('names the button for what it does when it allows every edit this session', () => {
    show([], { pending: perm({ alwaysLabel: 'Allow all edits this session' }) });
    expect(screen.getByRole('button', { name: 'Allow all edits this session' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow always' })).toBeNull();
  });

  it('caps a huge tool result at 20 000 characters', () => {
    show([{ kind: 'tool', key: 't', toolName: 'Read', input: { file_path: 'big.txt' }, result: { isError: false, content: 'x'.repeat(30_000) } }]);
    fireEvent.click(screen.getByRole('button', { name: /Read/ }));
    const shown = screen.getByTestId('tool-result').textContent ?? '';
    expect(shown.length).toBeLessThan(20_100);
    expect(shown.endsWith('… (truncated)')).toBe(true);
  });

  it('marks a tool with no result as running', () => {
    show([{ kind: 'tool', key: 't', toolName: 'Bash', input: { command: 'ls' }, result: null }]);
    expect(screen.getByText(/running/)).toBeInTheDocument();
  });

  it('shows a resumed divider and where an earlier chat started', () => {
    show([
      { kind: 'from', key: 'f', source: 'terminal', at: null },
      { kind: 'divider', key: 'd', at: Date.now() },
    ]);
    expect(screen.getByText(/Started in the terminal/)).toBeInTheDocument();
    expect(screen.getByText(/resumed/)).toBeInTheDocument();
  });
});
