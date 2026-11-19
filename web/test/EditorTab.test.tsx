import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EditorEntry } from '@grid-agent/shared';

/**
 * Monaco does not run in jsdom. The fake keeps one text per open path, shows
 * the active one in a textarea, and reports dirtiness the way the real view
 * does: once, on the transition.
 */
vi.mock('@/components/MonacoView', () => {
  const React = require('react') as typeof import('react');
  const MonacoView = React.forwardRef(function FakeMonaco(
    props: { onDirtyChange: (p: string, d: boolean) => void; onSave: () => void },
    ref: React.Ref<unknown>,
  ) {
    const texts = React.useRef(new Map<string, { value: string; saved: string }>());
    const [active, setActive] = React.useState<string | null>(null);
    const [, bump] = React.useState(0);
    React.useImperativeHandle(ref, () => ({
      open(path: string, content: string) {
        if (!texts.current.has(path)) texts.current.set(path, { value: content, saved: content });
        setActive(path);
      },
      close(path: string) { texts.current.delete(path); setActive((a) => (a === path ? null : a)); },
      replace(path: string, content: string) {
        texts.current.set(path, { value: content, saved: content });
        props.onDirtyChange(path, false);
        bump((n) => n + 1);
      },
      rename(from: string, to: string) {
        const t = texts.current.get(from);
        if (!t) return;
        texts.current.delete(from);
        texts.current.set(to, t);
        setActive((a) => (a === from ? to : a));
      },
      getValue: (path: string) => texts.current.get(path)?.value ?? null,
      markSaved(path: string) {
        const t = texts.current.get(path);
        if (t) t.saved = t.value;
        props.onDirtyChange(path, false);
      },
      focus() {},
      reveal: (...args: unknown[]) => { revealed.push(args); },
    }));
    const t = active ? texts.current.get(active) : undefined;
    return (
      <textarea
        aria-label="code"
        value={t?.value ?? ''}
        onChange={(e) => {
          if (!active || !t) return;
          t.value = e.target.value;
          props.onDirtyChange(active, t.value !== t.saved);
          bump((n) => n + 1);
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key === 's') { e.preventDefault(); e.stopPropagation(); props.onSave(); }
        }}
      />
    );
  });
  return { MonacoView };
});

import { EditorTab } from '@/components/EditorTab';

const revealed: unknown[][] = [];

const tree: Record<string, EditorEntry[]> = {
  '': [
    { path: 'src', name: 'src', isDir: true },
    { path: 'README.md', name: 'README.md', isDir: false },
  ],
  src: [{ path: 'src/main.ts', name: 'main.ts', isDir: false }],
};

function fakeEditor() {
  return {
    openFolder: vi.fn(async () => null),
    root: vi.fn(async (id: string) => ({ id, path: 'C:\\work\\api', exists: true })),
    list: vi.fn(async (_id: string, dir: string) => tree[dir] ?? []),
    listAll: vi.fn(async () => ['README.md', 'src/main.ts']),
    read: vi.fn(async (_id: string, path: string) => {
      if (path.endsWith('.png')) throw new Error(`${path} is a binary file`);
      return { content: `content of ${path}`, mtimeMs: 100, eol: '\n' as const };
    }),
    write: vi.fn(async () => ({ conflict: false as const, mtimeMs: 200 })),
    createFile: vi.fn(async () => {}),
    createDir: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    openInOS: vi.fn(async () => {}),
    stat: vi.fn(async (): Promise<Record<string, number | null>> => ({})),
    search: vi.fn(async (..._args: unknown[]) => ({
      files: [{ path: 'src/main.ts', hits: [{ line: 3, column: 5, length: 4, preview: 'let todo = 1;', previewOffset: 4 }] }],
      truncated: false,
    })),
    replace: vi.fn(async (..._args: unknown[]) => ({ replaced: 1, files: 1, skipped: [] as Array<{ path: string; reason: string }> })),
  };
}

let editor: ReturnType<typeof fakeEditor>;
let dirtyCounts: number[];

function renderTab() {
  dirtyCounts = [];
  return render(
    <EditorTab
      scope="tab-1"
      rootId="root-1"
      editor={editor as never}
      onDirtyCount={(n) => dirtyCounts.push(n)}
      onPickAnotherFolder={vi.fn()}
    />,
  );
}

async function openReadme() {
  await userEvent.click(await screen.findByRole('button', { name: 'README.md' }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'code' })).toHaveValue('content of README.md'));
}

beforeEach(() => {
  editor = fakeEditor();
});

describe('EditorTab', () => {
  it('without a folder picker, a missing root offers no dead "Choose another folder" button', async () => {
    editor.root.mockResolvedValue({ id: 'root-1', path: 'C:\work\api', exists: false });
    render(
      <EditorTab scope="tab-1" rootId="root-1" editor={editor as never} onDirtyCount={() => {}} />,
    );
    expect(await screen.findByText(/no longer exists/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose another folder' })).toBeNull();
    expect(screen.getByText(/Remove from sidebar/)).toBeInTheDocument();
  });

  it('lists the folder, and expands a subfolder on click', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'src' }));
    expect(await screen.findByRole('button', { name: 'main.ts' })).toBeInTheDocument();
    expect(editor.list).toHaveBeenCalledWith('root-1', 'src');
  });

  it('opens a file into the strip of open files', async () => {
    renderTab();
    await openReadme();
    const strip = screen.getByRole('tablist', { name: 'open files' });
    expect(within(strip).getByRole('tab', { name: 'README.md' })).toHaveAttribute('aria-selected', 'true');
  });

  it('marks an edited file dirty and saves it with the mtime it was read at', async () => {
    renderTab();
    await openReadme();
    await userEvent.type(screen.getByRole('textbox', { name: 'code' }), '!');
    expect(screen.getByRole('button', { name: 'close README.md' })).toHaveTextContent('●');
    expect(dirtyCounts.at(-1)).toBe(1);

    await userEvent.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(editor.write).toHaveBeenCalledWith(
      'root-1', 'README.md', 'content of README.md!', 100, false,
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'close README.md' })).toHaveTextContent('✕'));
    expect(dirtyCounts.at(-1)).toBe(0);
  });

  it('on a conflict, writes nothing and offers reload or overwrite', async () => {
    editor.write.mockResolvedValueOnce({ conflict: true } as never);
    renderTab();
    await openReadme();
    await userEvent.type(screen.getByRole('textbox', { name: 'code' }), '!');
    await userEvent.keyboard('{Control>}s{/Control}');

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent(/changed on disk/);

    await userEvent.click(within(banner).getByRole('button', { name: 'Overwrite' }));
    await waitFor(() => expect(editor.write).toHaveBeenLastCalledWith(
      'root-1', 'README.md', 'content of README.md!', 100, true,
    ));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('reload from disk replaces the text and clears the dirty mark', async () => {
    editor.write.mockResolvedValueOnce({ conflict: true } as never);
    renderTab();
    await openReadme();
    await userEvent.type(screen.getByRole('textbox', { name: 'code' }), '!');
    await userEvent.keyboard('{Control>}s{/Control}');
    editor.read.mockResolvedValueOnce({ content: 'agent version', mtimeMs: 300, eol: '\n' });

    await userEvent.click(await screen.findByRole('button', { name: 'Reload from disk' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'code' })).toHaveValue('agent version'));
    expect(screen.getByRole('button', { name: 'close README.md' })).toHaveTextContent('✕');
  });

  it('asks before closing a file with unsaved changes', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderTab();
    await openReadme();
    await userEvent.type(screen.getByRole('textbox', { name: 'code' }), '!');

    await userEvent.click(screen.getByRole('button', { name: 'close README.md' }));
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: 'README.md' })).toBeInTheDocument();
    confirm.mockRestore();
  });

  it('shows a file it refuses to open, with a way to open it elsewhere', async () => {
    tree[''].push({ path: 'logo.png', name: 'logo.png', isDir: false });
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'logo.png' }));
    expect(await screen.findByText(/binary file/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open with the system app' }));
    expect(editor.openInOS).toHaveBeenCalledWith('root-1', 'logo.png');
    tree[''].pop();
  });

  it('creates a file inside the selected folder and opens it', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('button', { name: 'src' }));
    await userEvent.click(screen.getByRole('button', { name: 'new file' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'name' }), 'util.ts{Enter}');

    expect(editor.createFile).toHaveBeenCalledWith('root-1', 'src/util.ts');
    await waitFor(() => expect(editor.read).toHaveBeenCalledWith('root-1', 'src/util.ts'));
  });

  it('renames an open file and keeps it open under the new name', async () => {
    renderTab();
    await openReadme();
    await userEvent.click(screen.getByRole('button', { name: 'rename README.md' }));
    const box = screen.getByRole('textbox', { name: 'name' });
    await userEvent.clear(box);
    await userEvent.type(box, 'NOTES.md{Enter}');

    expect(editor.rename).toHaveBeenCalledWith('root-1', 'README.md', 'NOTES.md');
    expect(await screen.findByRole('tab', { name: 'NOTES.md' })).toBeInTheDocument();
  });

  it('moves a file to the recycle bin after confirming, closing it if open', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderTab();
    await openReadme();
    await userEvent.click(screen.getByRole('button', { name: 'delete README.md' }));

    expect(editor.remove).toHaveBeenCalledWith('root-1', 'README.md');
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'README.md' })).not.toBeInTheDocument());
    confirm.mockRestore();
  });

  it('Ctrl+P finds a file by part of its path', async () => {
    renderTab();
    await screen.findByRole('button', { name: 'README.md' });
    screen.getByRole('button', { name: 'refresh' }).focus();
    await userEvent.keyboard('{Control>}p{/Control}');
    await userEvent.type(await screen.findByRole('textbox', { name: 'go to file' }), 'main');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(editor.read).toHaveBeenCalledWith('root-1', 'src/main.ts'));
    expect(await screen.findByRole('tab', { name: 'main.ts' })).toBeInTheDocument();
  });

  it('offers another folder when this one is gone', async () => {
    editor.root.mockResolvedValueOnce({ id: 'root-1', path: 'C:\\gone', exists: false });
    renderTab();
    expect(await screen.findByText(/no longer exists/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose another folder' })).toBeInTheDocument();
  });
});

describe('EditorTab search in files', () => {
  it('searches the folder with the include filter, and opens a hit at its line', async () => {
    revealed.length = 0;
    renderTab();
    await userEvent.click(await screen.findByRole('tab', { name: 'Search' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'files to include' }), '*.ts');
    await userEvent.type(screen.getByRole('textbox', { name: 'search text' }), 'todo');
    await waitFor(() => expect(editor.search).toHaveBeenLastCalledWith(
      'root-1', 'todo', expect.objectContaining({ include: '*.ts', matchCase: false }), expect.any(Function),
    ));
    expect(await screen.findByText('1 result in 1 file')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /let todo = 1;/ }));
    await waitFor(() => expect(revealed).toEqual([[3, 5, 4]]));
    expect(editor.read).toHaveBeenCalledWith('root-1', 'src/main.ts');
  });
});

describe('EditorTab search streaming and replace', () => {
  it('shows files as they stream in, before the search finishes', async () => {
    let finish: (r: unknown) => void = () => {};
    editor.search.mockImplementationOnce((...args: unknown[]) => {
      const onProgress = args[3] as (files: unknown[]) => void;
      onProgress([{ path: 'src/early.ts', hits: [{ line: 1, column: 1, length: 4, preview: 'todo first', previewOffset: 0 }] }]);
      return new Promise((res) => { finish = res as (r: unknown) => void; }) as never;
    });
    renderTab();
    await userEvent.click(await screen.findByRole('tab', { name: 'Search' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'search text' }), 'todo');
    expect(await screen.findByText('early.ts')).toBeInTheDocument();
    expect(screen.getByText('Searching… 1 result in 1 file')).toBeInTheDocument();
    finish({ files: [{ path: 'src/early.ts', hits: [{ line: 1, column: 1, length: 4, preview: 'todo first', previewOffset: 0 }] }], truncated: false });
    expect(await screen.findByText('1 result in 1 file')).toBeInTheDocument();
  });

  it('previews the replacement and replaces all after confirming', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderTab();
    await userEvent.click(await screen.findByRole('tab', { name: 'Search' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'search text' }), 'todo');
    expect(await screen.findByText('1 result in 1 file')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'toggle replace' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'replace text' }), 'done');
    expect(screen.getByText('done', { selector: 'ins' })).toBeInTheDocument();
    expect(screen.getByText('todo', { selector: 'del' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'replace all' }));
    expect(confirm).toHaveBeenCalledWith('Replace 1 occurrence across 1 file with "done"?');
    await waitFor(() => expect(editor.replace).toHaveBeenCalledWith(
      'root-1', 'todo', expect.objectContaining({ matchCase: false }), 'done', false, [{ path: 'src/main.ts' }],
    ));
    expect(await screen.findByText('Replaced 1 occurrence across 1 file.')).toBeInTheDocument();
    // The results are searched again to show what is left.
    await waitFor(() => expect(editor.search.mock.calls.length).toBeGreaterThanOrEqual(2));
    confirm.mockRestore();
  });

  it('replaces one hit by its position, and leaves a file with unsaved edits alone', async () => {
    renderTab();
    await userEvent.click(await screen.findByRole('tab', { name: 'Search' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'search text' }), 'todo');
    expect(await screen.findByText('1 result in 1 file')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'toggle replace' }));
    await userEvent.click(screen.getByRole('button', { name: 'replace src/main.ts:3:5' }));
    await waitFor(() => expect(editor.replace).toHaveBeenLastCalledWith(
      'root-1', 'todo', expect.anything(), '', false,
      [{ path: 'src/main.ts', hits: [{ line: 3, column: 5, length: 4 }] }],
    ));

    // The search runs again after a replace; actions wait for it.
    expect(await screen.findByText('1 result in 1 file')).toBeInTheDocument();

    // Now with main.ts open and edited: nothing goes to disk for it.
    await userEvent.click(screen.getByRole('button', { name: /let todo = 1;/ }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'code' })).toHaveValue('content of src/main.ts'));
    await userEvent.type(screen.getByRole('textbox', { name: 'code' }), '!');
    editor.replace.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'replace all in src/main.ts' }));
    await waitFor(() => expect(editor.replace).toHaveBeenCalledWith(
      'root-1', 'todo', expect.anything(), '', false, [],
    ));
    expect(await screen.findByText(/Skipped src\/main.ts: it has unsaved changes/)).toBeInTheDocument();
  });
});

describe('EditorTab auto-reload', () => {
  it('reloads a clean open file that changed on disk', async () => {
    renderTab();
    await openReadme();
    editor.stat.mockResolvedValue({ 'README.md': 300 });
    editor.read.mockResolvedValueOnce({ content: 'changed by an agent', mtimeMs: 300, eol: '\n' as const });
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'code' })).toHaveValue('changed by an agent'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never overwrites unsaved edits: it raises the conflict banner instead', async () => {
    renderTab();
    await openReadme();
    await userEvent.type(screen.getByRole('textbox', { name: 'code' }), '!');
    editor.stat.mockResolvedValue({ 'README.md': 300 });
    const reads = editor.read.mock.calls.length;
    window.dispatchEvent(new Event('focus'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed on disk/);
    expect(screen.getByRole('textbox', { name: 'code' })).toHaveValue('content of README.md!');
    expect(editor.read.mock.calls.length).toBe(reads);
  });

  it('leaves a file alone when its mtime has not moved', async () => {
    renderTab();
    await openReadme();
    editor.stat.mockResolvedValue({ 'README.md': 100 });
    const reads = editor.read.mock.calls.length;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(editor.stat).toHaveBeenCalled());
    expect(editor.read.mock.calls.length).toBe(reads);
  });
});
