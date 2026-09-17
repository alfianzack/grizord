import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QuestionCard } from '@/components/QuestionCard';
import type { PendingRequest } from '@rowan/shared';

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
    since: 0,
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
    since: 0,
  };
}

describe('QuestionCard', () => {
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
