import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatAgent, Project } from '@grid-agent/shared';
import { NewChatScreen } from '@/components/NewChatScreen';

const project: Project = { id: 'p1', name: 'grid-agent', path: 'C:/code/grid-agent', exists: true };
const agents: ChatAgent[] = [
  { id: 'claude', label: 'Claude', installed: true },
  { id: 'codex', label: 'Codex', installed: false },
];

describe('NewChatScreen', () => {
  it('starts the selected agent', async () => {
    const onStart = vi.fn();
    render(<NewChatScreen project={project} agents={agents} busy={false} error={null} onStart={onStart} />);
    expect(screen.getByText('grid-agent')).toBeTruthy();
    expect(screen.getByText('Opens the Claude CLI in C:/code/grid-agent')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Start chat' }));
    expect(onStart).toHaveBeenCalledWith('claude');
  });

  it('disables an uninstalled agent and Start when none is installed', () => {
    const none = agents.map((a) => ({ ...a, installed: false }));
    render(<NewChatScreen project={project} agents={none} busy={false} error={null} onStart={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Start chat' }) as HTMLButtonElement).disabled).toBe(true);
    const opt = screen.getByRole('option', { name: /Codex — not found on PATH/ }) as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
  });

  it('shows the error', () => {
    render(<NewChatScreen project={project} agents={agents} busy={false} error="boom" onStart={vi.fn()} />);
    expect(screen.getByText('boom')).toBeTruthy();
  });
});
