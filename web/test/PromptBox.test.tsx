import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatAgent, Project } from '@grid-agent/shared';
import { PromptBox } from '@/components/PromptBox';

const projects: Project[] = [
  { id: 'p1', name: 'grid-agent', path: 'C:/code/grid-agent', exists: true },
  { id: 'p2', name: 'other', path: 'C:/code/other', exists: true },
];
const agents: ChatAgent[] = [
  { id: 'claude', label: 'Claude', installed: true },
  { id: 'codex', label: 'Codex', installed: false },
];

function setup(over: Partial<React.ComponentProps<typeof PromptBox>> = {}) {
  const props = {
    projects, projectId: 'p1' as string | null, agents, busy: false, error: null as string | null,
    onPickProject: vi.fn(), onOpenFolder: vi.fn(), onSend: vi.fn(),
    ...over,
  };
  const utils = render(<PromptBox {...props} />);
  return { ...props, ...utils };
}

const task = () => screen.getByLabelText('task') as HTMLTextAreaElement;

describe('PromptBox', () => {
  it('sends folder, agent and text on Enter', async () => {
    const { onSend } = setup();
    await userEvent.type(task(), 'fix it{Enter}');
    expect(onSend).toHaveBeenCalledWith('p1', 'claude', 'fix it');
  });

  it('Shift+Enter inserts a newline instead of sending', async () => {
    const { onSend } = setup();
    await userEvent.type(task(), 'a{Shift>}{Enter}{/Shift}b');
    expect(onSend).not.toHaveBeenCalled();
    expect(task().value).toBe('a\nb');
  });

  it('does not send while an IME composition is active', () => {
    const { onSend } = setup();
    fireEvent.change(task(), { target: { value: 'にほん' } });
    fireEvent.keyDown(task(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(task(), { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('sends blank text too: an empty task starts a chat with nothing to deliver', async () => {
    const blank = setup();
    await userEvent.type(task(), '   {Enter}');
    expect(blank.onSend).toHaveBeenCalledWith('p1', 'claude', '   ');
    blank.unmount();

    const empty = setup();
    expect((screen.getByLabelText('send') as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(screen.getByLabelText('send'));
    expect(empty.onSend).toHaveBeenCalledWith('p1', 'claude', '');
  });

  it('does not send while busy, nor without a project', async () => {
    const busy = setup({ busy: true });
    await userEvent.type(task(), 'x{Enter}');
    expect(busy.onSend).not.toHaveBeenCalled();
    busy.unmount();

    const none = setup({ projectId: null });
    await userEvent.type(task(), 'x{Enter}');
    expect(none.onSend).not.toHaveBeenCalled();
    expect((screen.getByLabelText('send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables send when no agent is installed and marks missing agents', async () => {
    const none = agents.map((a) => ({ ...a, installed: false }));
    const { onSend } = setup({ agents: none });
    expect((screen.getByLabelText('send') as HTMLButtonElement).disabled).toBe(true);
    const opt = screen.getByRole('option', { name: /Codex — not found on PATH/ }) as HTMLOptionElement;
    expect(opt.disabled).toBe(true);
    await userEvent.type(task(), 'x{Enter}');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('send button sends the text', async () => {
    const { onSend } = setup();
    await userEvent.type(task(), 'go');
    await userEvent.click(screen.getByLabelText('send'));
    expect(onSend).toHaveBeenCalledWith('p1', 'claude', 'go');
  });

  it('Open folder… calls onOpenFolder and leaves the selection unchanged', async () => {
    const { onOpenFolder, onPickProject } = setup();
    const folder = screen.getByLabelText('folder') as HTMLSelectElement;
    await userEvent.selectOptions(folder, screen.getByRole('option', { name: 'Open folder…' }));
    expect(onOpenFolder).toHaveBeenCalledTimes(1);
    expect(onPickProject).not.toHaveBeenCalled();
    expect(folder.value).toBe('p1');
  });

  it('picking a project from the select or a chip calls onPickProject', async () => {
    const { onPickProject } = setup();
    await userEvent.selectOptions(screen.getByLabelText('folder'), 'p2');
    expect(onPickProject).toHaveBeenCalledWith('p2');
    await userEvent.click(screen.getByRole('button', { name: 'other' }));
    expect(onPickProject).toHaveBeenCalledTimes(2);
  });

  it('a fixed project shows its name and no picker or chips', () => {
    setup({ fixedProject: true });
    expect(screen.getByLabelText('folder').tagName).not.toBe('SELECT');
    expect(screen.getByLabelText('folder').textContent).toContain('grid-agent');
    expect(screen.queryByRole('button', { name: 'other' })).toBeNull();
  });

  it('clears the text after a successful send, keeps it on error', () => {
    const ok = setup({ busy: true });
    fireEvent.change(task(), { target: { value: 'hello' } });
    ok.rerender(<PromptBox {...ok} busy={false} error={null} />);
    expect(task().value).toBe('');
    ok.unmount();

    const bad = setup({ busy: true });
    fireEvent.change(task(), { target: { value: 'hello' } });
    bad.rerender(<PromptBox {...bad} busy={false} error="boom" />);
    expect(task().value).toBe('hello');
  });

  it('shows the error', () => {
    setup({ error: 'boom' });
    expect(screen.getByText('boom')).toBeTruthy();
  });
});
