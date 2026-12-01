import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QuestionCard } from '@/components/QuestionCard';
import type { PendingRequest } from '@grid-agent/shared';

function singleSelectReq(): PendingRequest {
  return {
    requestId: 'req-1', kind: 'question', toolName: 'AskUserQuestion', input: {},
    questions: [{
      question: 'Which runner?', header: 'Runner',
      options: [
        { label: 'vitest', description: 'fast' },
        { label: 'jest', description: 'classic' },
      ],
      multiSelect: false,
    }],
    since: 0, canAlwaysAllow: false, alwaysLabel: null,
  };
}

function multiSelectReq(): PendingRequest {
  return {
    requestId: 'req-2', kind: 'question', toolName: 'AskUserQuestion', input: {},
    questions: [{
      question: 'Which environments?', header: 'Env',
      options: [
        { label: 'dev', description: '' },
        { label: 'staging', description: '' },
        { label: 'prod', description: '' },
      ],
      multiSelect: true,
    }],
    since: 0, canAlwaysAllow: false, alwaysLabel: null,
  };
}

function degenerateReq(over: Partial<PendingRequest> = {}): PendingRequest {
  return {
    requestId: 'req-3', kind: 'question', toolName: 'AskUserQuestion',
    input: { prompt: 'pick one', questions: 'not-an-array' },
    questions: [], since: 0, canAlwaysAllow: false, alwaysLabel: null, ...over,
  };
}

describe('QuestionCard', () => {
  it('refuses to send anything when there is nothing to choose from', () => {
    // The backend emits questions: [] whenever input.questions is absent or
    // malformed. An enabled Send here submits {} in one click.
    render(<QuestionCard request={degenerateReq()} onAnswer={vi.fn()} />);
    expect(screen.getByRole('button', { name: /send answer/i })).toBeDisabled();
  });

  it('shows the raw request instead of hiding it when it cannot be answered', () => {
    const { container } = render(<QuestionCard request={degenerateReq()} onAnswer={vi.fn()} />);
    expect(container.textContent).toContain('pick one');
    expect(container.textContent).toContain('not-an-array');
  });

  it('treats a question with no options as unanswerable too', () => {
    const request = degenerateReq({
      questions: [{
        question: 'Which runner?', header: 'Runner', options: [], multiSelect: false,
      }],
    });
    render(<QuestionCard request={request} onAnswer={vi.fn()} />);
    expect(screen.getByRole('button', { name: /send answer/i })).toBeDisabled();
  });

  it('replaces the selection for a single-select question when a second option is clicked', async () => {
    const onAnswer = vi.fn();
    render(<QuestionCard request={singleSelectReq()} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole('button', { name: 'vitest' }));
    await userEvent.click(screen.getByRole('button', { name: 'jest' }));
    await userEvent.click(screen.getByRole('button', { name: /send answer/i }));
    expect(onAnswer).toHaveBeenCalledWith('req-1', { 'Which runner?': 'jest' });
  });

  it('toggles selections for a multi-select question and joins them with ", "', async () => {
    const onAnswer = vi.fn();
    render(<QuestionCard request={multiSelectReq()} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole('button', { name: 'dev' }));
    await userEvent.click(screen.getByRole('button', { name: 'prod' }));
    await userEvent.click(screen.getByRole('button', { name: /send answer/i }));
    expect(onAnswer).toHaveBeenCalledWith('req-2', { 'Which environments?': 'dev, prod' });
  });

  it('deselects a multi-select option on a second click of the same option', async () => {
    const onAnswer = vi.fn();
    render(<QuestionCard request={multiSelectReq()} onAnswer={onAnswer} />);
    const dev = screen.getByRole('button', { name: 'dev' });
    await userEvent.click(dev);
    await userEvent.click(screen.getByRole('button', { name: 'staging' }));
    await userEvent.click(dev);
    await userEvent.click(screen.getByRole('button', { name: /send answer/i }));
    expect(onAnswer).toHaveBeenCalledWith('req-2', { 'Which environments?': 'staging' });
  });
});
