import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { SessionSummary } from '@grid-agent/shared';
import type { Chat } from '@/lib/workspace';

const api = vi.hoisted(() => ({
  say: vi.fn(), startChatSession: vi.fn(), interrupt: vi.fn(), decidePermission: vi.fn(),
  answerQuestion: vi.fn(), chatHistory: vi.fn(), earlierHistory: vi.fn(),
}));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<typeof import('@/lib/api')>()), api }));
vi.mock('@/lib/useSessionStream', () => ({
  useSessionStream: () => ({ events: [], liveText: '', connected: true }),
}));

import { ChatView } from '@/components/chat/ChatView';

const chat = (over: Partial<Chat> = {}): Chat => ({
  id: 'sdk:1', agentId: 'claude-chat', agentLabel: 'Claude (chat)', title: 't', kind: 'sdk', sessionId: null, ...over,
});
const running: SessionSummary = {
  id: 's1', agentId: 'grid-agent-chat', agentName: 'Claude (chat)', state: 'running', currentActivity: null,
  turns: 0, costUsd: 0, startedAt: 1, endedAt: null, origin: 'new', parentSessionId: null, pendingRequest: null,
};

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.chatHistory.mockResolvedValue([]);
  api.earlierHistory.mockResolvedValue([]);
  api.interrupt.mockResolvedValue(undefined);
});

function show(props: Partial<Parameters<typeof ChatView>[0]> = {}) {
  const onSession = vi.fn();
  const onGoToTerminal = vi.fn();
  render(
    <ChatView projectId="p" chat={chat()} summary={null} inTerminal={false}
      onSession={onSession} onGoToTerminal={onGoToTerminal} {...props} />,
  );
  return { onSession, onGoToTerminal };
}

describe('ChatView', () => {
  it('sends with Enter and clears the box once it went', async () => {
    api.startChatSession.mockResolvedValue({ id: 's1' });
    const { onSession } = show();
    const box = screen.getByRole('textbox', { name: 'message' });
    fireEvent.change(box, { target: { value: 'hello' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(api.startChatSession).toHaveBeenCalledWith('p', { prompt: 'hello' });
    expect(onSession).toHaveBeenCalledWith('s1');
    expect(box).toHaveValue('');
  });

  it('keeps the text and shows the error when a send fails', async () => {
    api.startChatSession.mockRejectedValue(new Error('nope'));
    show();
    const box = screen.getByRole('textbox', { name: 'message' });
    fireEvent.change(box, { target: { value: 'keep me' } });
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
    expect(box).toHaveValue('keep me');
    expect(screen.getByText('nope')).toBeInTheDocument();
  });

  it('Shift+Enter does not send', () => {
    show();
    const box = screen.getByRole('textbox', { name: 'message' });
    fireEvent.change(box, { target: { value: 'line' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(api.startChatSession).not.toHaveBeenCalled();
  });

  it('shows Stop while Claude is working, and Stop interrupts', async () => {
    show({ chat: chat({ sessionId: 's1' }), summary: running });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop' })); });
    expect(api.interrupt).toHaveBeenCalledWith('s1');
  });

  it('a chat open in a terminal shows Go to terminal and no text box', () => {
    const { onGoToTerminal } = show({ chat: chat({ resumeSdkSessionId: 'ext' }), inTerminal: true });
    expect(screen.queryByRole('textbox', { name: 'message' })).toBeNull();
    expect(screen.getByText('This chat is open in a terminal.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to terminal' }));
    expect(onGoToTerminal).toHaveBeenCalled();
  });

  it('an earlier chat with no history left says so and still lets you type', async () => {
    show({ chat: chat({ resumeSdkSessionId: 'gone' }) });
    expect(await screen.findByText("This chat's history could not be found.")).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'message' })).toBeEnabled();
  });
});
