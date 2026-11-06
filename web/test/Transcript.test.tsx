import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Transcript } from '@/components/Transcript';
import type { GridAgentEvent } from '@grid-agent/shared';

const ev = (seq: number, type: GridAgentEvent['type'], payload: Record<string, unknown>): GridAgentEvent =>
  ({ seq, ts: 0, type, payload });

describe('Transcript', () => {
  it('renders assistant prose', () => {
    render(<Transcript events={[ev(1, 'assistant_text', { text: 'Running the suite.' })]} liveText="" />);
    expect(screen.getByText('Running the suite.')).toBeInTheDocument();
  });

  it('renders a tool call collapsed, showing a one-line summary', () => {
    render(
      <Transcript
        events={[ev(1, 'tool_use', { toolUseId: 't1', toolName: 'Bash', input: { command: 'npm test' } })]}
        liveText=""
      />,
    );
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByText(/npm test/)).toBeInTheDocument();
  });

  it('pairs a tool result with its call and reveals output on expand', async () => {
    render(
      <Transcript
        events={[
          ev(1, 'tool_use', { toolUseId: 't1', toolName: 'Bash', input: { command: 'npm test' } }),
          ev(2, 'tool_result', { toolUseId: 't1', isError: true, content: 'FAIL src/auth.test.ts' }),
        ]}
        liveText=""
      />,
    );
    expect(screen.queryByText(/FAIL src\/auth.test.ts/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Bash/ }));
    expect(screen.getByText(/FAIL src\/auth.test.ts/)).toBeInTheDocument();
  });

  it('does not render a tool_result as its own entry', () => {
    render(
      <Transcript
        events={[
          ev(1, 'tool_use', { toolUseId: 't1', toolName: 'Bash', input: { command: 'x' } }),
          ev(2, 'tool_result', { toolUseId: 't1', isError: false, content: 'ok' }),
        ]}
        liveText=""
      />,
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows a resolved permission inline so the transcript records the decision', () => {
    render(
      <Transcript
        events={[ev(1, 'permission_resolved', {
          requestId: 'r1', toolName: 'Bash', decision: 'deny', message: 'too risky',
        })]}
        liveText=""
      />,
    );
    expect(screen.getByText(/denied/i)).toBeInTheDocument();
    expect(screen.getByText(/too risky/)).toBeInTheDocument();
  });

  it('renders nothing for a permission_request or question_request', () => {
    // The live, actionable card is rendered by the page from pendingRequest.
    // A second card from the replayed request event would be un-actionable:
    // it carries no decision handler and its id may already be settled.
    const { container } = render(
      <Transcript
        events={[
          ev(1, 'permission_request', {
            requestId: 'r1', toolName: 'Bash', input: { command: 'rm -rf /' },
          }),
          ev(2, 'question_request', {
            requestId: 'r2',
            questions: [{
              question: 'Which runner?', header: 'Runner',
              options: [{ label: 'vitest', description: '' }], multiSelect: false,
            }],
          }),
        ]}
        liveText=""
      />,
    );
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/rm -rf \//)).not.toBeInTheDocument();
    expect(screen.queryByText(/Which runner\?/)).not.toBeInTheDocument();
  });

  it('appends live text as it streams', () => {
    render(<Transcript events={[]} liveText="thinking out lou" />);
    expect(screen.getByText('thinking out lou')).toBeInTheDocument();
  });
});
