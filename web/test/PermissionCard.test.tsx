import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PermissionCard } from '@/components/PermissionCard';
import type { PendingRequest } from '@grid-agent/shared';

const req: PendingRequest = {
  requestId: 'req-7', kind: 'permission', toolName: 'Bash',
  input: { command: 'rm -rf build/', description: 'Remove stale artifacts' },
  questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
};

describe('PermissionCard', () => {
  it('shows the tool name and the full command, never a summary', () => {
    render(<PermissionCard request={req} onDecide={vi.fn()} />);
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText(/rm -rf build\//)).toBeInTheDocument();
  });

  it('renders every input field so nothing is hidden before a decision', () => {
    render(<PermissionCard request={req} onDecide={vi.fn()} />);
    expect(screen.getByText(/Remove stale artifacts/)).toBeInTheDocument();
  });

  it('renders a non-string command and other non-string fields, never dropping them', () => {
    const nonStringReq: PendingRequest = {
      requestId: 'req-8', kind: 'permission', toolName: 'Bash',
      input: { command: ['git', 'push', '--force'], retries: 3 },
      questions: null, since: 0, canAlwaysAllow: false, alwaysLabel: null,
    };
    render(<PermissionCard request={nonStringReq} onDecide={vi.fn()} />);
    expect(screen.getByText(/git.*push.*--force/)).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('passes the requestId when approving', async () => {
    const onDecide = vi.fn();
    render(<PermissionCard request={req} onDecide={onDecide} />);
    await userEvent.click(screen.getByRole('button', { name: /approve/i }));
    expect(onDecide).toHaveBeenCalledWith('req-7', 'allow', undefined);
  });

  it('passes the requestId and the typed reason when denying', async () => {
    const onDecide = vi.fn();
    render(<PermissionCard request={req} onDecide={onDecide} />);
    await userEvent.type(screen.getByPlaceholderText(/reason/i), 'use the clean script');
    await userEvent.click(screen.getByRole('button', { name: /deny/i }));
    expect(onDecide).toHaveBeenCalledWith('req-7', 'deny', 'use the clean script');
  });

  it('disables both buttons while a decision is in flight', () => {
    render(<PermissionCard request={req} onDecide={vi.fn()} busy />);
    expect(screen.getByRole('button', { name: /approve/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /deny/i })).toBeDisabled();
  });
});
