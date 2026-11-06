import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Agent } from '@grid-agent/shared';

const { listAgents, startSession } = vi.hoisted(() => ({
  listAgents: vi.fn(), startSession: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, listAgents, startSession } };
});

import NewSessionPage from '@/app/sessions/new/page';

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a1',
    name: 'demo agent',
    description: null,
    cwd: '/proj/dir',
    systemPrompt: null,
    model: 'claude-opus-5',
    disallowedTools: ['WebFetch'],
    permissionMode: 'plan',
    maxTurns: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function renderPage() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <NewSessionPage />
    </QueryClientProvider>,
  );
}

describe('NewSessionPage', () => {
  beforeEach(() => {
    listAgents.mockReset();
    startSession.mockReset();
  });

  it('shows the chosen agent\'s model, permission mode, blocked tools and cwd before launch', async () => {
    listAgents.mockResolvedValue([agent()]);
    const { container } = renderPage();

    await screen.findByText('demo agent');
    // Nothing about the agent is shown until one is actually selected.
    expect(container.textContent).not.toContain('claude-opus-5');

    await userEvent.selectOptions(screen.getByLabelText(/agent/i), 'a1');

    expect(container.textContent).toContain('claude-opus-5');
    expect(container.textContent).toContain('plan');
    expect(container.textContent).toContain('blocked: WebFetch');
    expect(container.textContent).toContain('/proj/dir');
  });

  it('keeps Launch disabled until an agent is selected and the prompt is non-empty', async () => {
    listAgents.mockResolvedValue([agent()]);
    renderPage();
    await screen.findByText('demo agent');

    const launch = screen.getByRole('button', { name: /launch/i });
    expect(launch).toBeDisabled();

    await userEvent.selectOptions(screen.getByLabelText(/agent/i), 'a1');
    expect(launch).toBeDisabled();

    // A whitespace-only prompt is not a real prompt: .trim() must gate this,
    // not a bare truthiness check on the string.
    await userEvent.type(screen.getByLabelText(/prompt/i), '   ');
    expect(launch).toBeDisabled();

    await userEvent.type(screen.getByLabelText(/prompt/i), 'do the thing');
    expect(launch).not.toBeDisabled();
  });

  it('launches only one session when the button is double-clicked', async () => {
    // startSession spawns a REAL Claude session and spends the user's credit.
    listAgents.mockResolvedValue([agent()]);
    let release!: (s: { id: string }) => void;
    startSession.mockReturnValue(new Promise((r) => { release = r; }));
    renderPage();
    await screen.findByText('demo agent');

    await userEvent.selectOptions(screen.getByLabelText(/agent/i), 'a1');
    await userEvent.type(screen.getByLabelText(/prompt/i), 'do the thing');

    const launch = screen.getByRole('button', { name: /launch/i });
    await userEvent.click(launch);
    expect(launch).toBeDisabled();
    await userEvent.click(launch);

    expect(startSession).toHaveBeenCalledTimes(1);
    release({ id: 's9' });
  });
});
