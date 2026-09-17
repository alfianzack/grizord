import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentForm } from '@/components/AgentForm';

describe('AgentForm', () => {
  it('submits a complete NewAgent', async () => {
    const onSubmit = vi.fn();
    render(<AgentForm onSubmit={onSubmit} submitLabel="Create" />);
    await userEvent.type(screen.getByLabelText(/name/i), 'test-fixer');
    await userEvent.type(screen.getByLabelText(/directory/i), 'C:/proj');
    await userEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      name: 'test-fixer', cwd: 'C:/proj', model: 'claude-opus-5',
      permissionMode: 'default', disallowedTools: [],
    }));
  });

  it('offers only the permission modes that keep approval prompts alive', () => {
    render(<AgentForm onSubmit={vi.fn()} submitLabel="Create" />);
    const select = screen.getByLabelText(/permission mode/i) as HTMLSelectElement;
    const values = [...select.options].map((o) => o.value);
    expect(values).toEqual(['default', 'plan']);
  });

  it('splits the disallowed tools field into an array', async () => {
    const onSubmit = vi.fn();
    render(<AgentForm onSubmit={onSubmit} submitLabel="Create" />);
    await userEvent.type(screen.getByLabelText(/name/i), 'a');
    await userEvent.type(screen.getByLabelText(/directory/i), 'c');
    await userEvent.type(screen.getByLabelText(/disallowed/i), 'WebFetch, WebSearch');
    await userEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      disallowedTools: ['WebFetch', 'WebSearch'],
    }));
  });
});
