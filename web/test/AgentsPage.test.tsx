import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Agent } from '@grid-agent/shared';

const { listAgents, deleteAgent } = vi.hoisted(() => ({
  listAgents: vi.fn(),
  deleteAgent: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { ...actual.api, listAgents, deleteAgent } };
});

import AgentsPage from '@/app/agents/page';
import { ApiError } from '@/lib/api';

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a1',
    name: 'demo agent',
    description: null,
    cwd: '/proj',
    systemPrompt: null,
    model: 'claude-opus-5',
    disallowedTools: [],
    permissionMode: 'default',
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
      <AgentsPage />
    </QueryClientProvider>,
  );
}

describe('AgentsPage', () => {
  beforeEach(() => {
    listAgents.mockReset();
    deleteAgent.mockReset();
  });

  it('shows a friendly message instead of a raw error when delete 409s', async () => {
    listAgents.mockResolvedValue([agent()]);
    deleteAgent.mockRejectedValue(new ApiError(409, 'agent still has sessions'));
    renderPage();

    await screen.findByText('demo agent');
    await userEvent.click(screen.getByRole('button', { name: /delete/i }));

    await waitFor(() => {
      expect(
        screen.getByText('That agent has sessions, so it cannot be deleted.'),
      ).toBeInTheDocument();
    });
  });
});
