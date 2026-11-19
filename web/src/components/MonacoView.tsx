'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type * as Monaco from 'monaco-editor';

/**
 * The only file that touches Monaco.
 *
 * Monaco is imported dynamically, on the client, after mount. It reads `window`
 * the moment it is evaluated, and the UI is a static export — a top-level import
 * would run it during prerender. Tests mock this component whole.
 *
 * It keeps one Monaco model per open file, so switching files keeps each one's
 * undo history, cursor and scroll. The owner drives it imperatively through the
 * handle and learns about edits only as dirty / clean transitions: pushing the
 * whole text through React state on every keystroke would copy a 5 MB file per
 * key press, for nothing.
 */

export interface MonacoViewHandle {
  /** Creates the file's model if needed and shows it. */
  open(path: string, content: string, eol: '\n' | '\r\n'): void;
  close(path: string): void;
  /** Replaces the text (a reload from disk) and marks it clean. */
  replace(path: string, content: string, eol: '\n' | '\r\n'): void;
  /** Moves an open file's model to a new path, unsaved edits included. */
  rename(from: string, to: string): void;
  getValue(path: string): string | null;
  /** Records the current text as saved; dirty again only on the next edit. */
  markSaved(path: string): void;
  focus(): void;
  /** Selects a range in the shown file and scrolls it into the middle. 1-based. */
  reveal(line: number, column: number, length: number): void;
}

interface Props {
  /** Keeps models apart when two Editor tabs have the same file open. */
  scope: string;
  onDirtyChange: (path: string, dirty: boolean) => void;
  onSave: () => void;
  onQuickOpen: () => void;
  onSearch: () => void;
  /** Ctrl+Shift+H: search with Replace open. */
  onReplace: () => void;
}

type MonacoNs = typeof Monaco;

interface Entry {
  model: Monaco.editor.ITextModel;
  /** The alternative version id at the last load or save. */
  savedVersion: number;
  dirty: boolean;
  view: Monaco.editor.ICodeEditorViewState | null;
}

let loading: Promise<MonacoNs> | null = null;

/** Loaded once for the whole window, however many Editor tabs there are. */
function loadMonaco(): Promise<MonacoNs> {
  loading ??= (async () => {
    // Each language service runs in its own worker. Bundled by webpack from
    // these `new URL` expressions — nothing may come from a CDN: the desktop
    // app serves the UI from disk over app://.
    (self as unknown as { MonacoEnvironment: Monaco.Environment }).MonacoEnvironment = {
      getWorker(_id, label) {
        switch (label) {
          case 'json':
            return new Worker(new URL('monaco-editor/language/json/json.worker', import.meta.url));
          case 'css': case 'scss': case 'less':
            return new Worker(new URL('monaco-editor/language/css/css.worker', import.meta.url));
          case 'html': case 'handlebars': case 'razor':
            return new Worker(new URL('monaco-editor/language/html/html.worker', import.meta.url));
          case 'typescript': case 'javascript':
            return new Worker(new URL('monaco-editor/language/typescript/ts.worker', import.meta.url));
          default:
            return new Worker(new URL('monaco-editor/editor/editor.worker', import.meta.url));
        }
      },
    };
    const monaco = await import('monaco-editor');
    // A file opened on its own has no tsconfig and no node_modules, so every
    // import would be flagged. Syntax errors are still worth showing.
    for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
      defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
    }
    return monaco;
  })();
  return loading;
}

/** Grid Agent's panel colour behind the text, so the editor matches the chosen theme. */
function applyTheme(monaco: MonacoNs) {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const light = color('--color-scheme', 'dark') === 'light';
  monaco.editor.defineTheme('grid-agent', {
    base: light ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': color('--color-panel', '#1e2f4f'),
      'editorGutter.background': color('--color-panel', '#1e2f4f'),
    },
  });
  monaco.editor.setTheme('grid-agent');
}

export const MonacoView = forwardRef<MonacoViewHandle, Props>(function MonacoView(
  { scope, onDirtyChange, onSave, onQuickOpen, onSearch, onReplace },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const monacoRef = useRef<MonacoNs | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const models = useRef(new Map<string, Entry>());
  const active = useRef<string | null>(null);
  /** Calls made before Monaco finished loading, replayed in order once it has. */
  const pending = useRef<Array<() => void>>([]);

  // The callbacks change identity every render; Monaco's listeners are set up once.
  const handlers = useRef({ onDirtyChange, onSave, onQuickOpen, onSearch, onReplace });
  handlers.current = { onDirtyChange, onSave, onQuickOpen, onSearch, onReplace };

  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void> = [];

    void loadMonaco().then((monaco) => {
      if (disposed || !host.current) return;
      monacoRef.current = monaco;
      applyTheme(monaco);

      const editor = monaco.editor.create(host.current, {
        model: null,
        automaticLayout: true,
        fontSize: 13,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        tabSize: 2,
      });
      editorRef.current = editor;

      // addAction, not addCommand: addCommand binds the key for EVERY editor in
      // the window, the last one created wins, and the binding outlives the
      // editor. With two projects open, Ctrl+S saved the other project's file —
      // or, once that editor was gone, nothing at all. Actions are scoped to
      // this editor's id and go away with it.
      const actions: Array<[string, number, () => void]> = [
        ['grid-agent.save', monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => handlers.current.onSave()],
        ['grid-agent.quickOpen', monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => handlers.current.onQuickOpen()],
        ['grid-agent.search', monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF,
          () => handlers.current.onSearch()],
        ['grid-agent.replaceInFiles', monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyH,
          () => handlers.current.onReplace()],
      ];
      for (const [id, key, run] of actions) {
        editor.addAction({ id, label: id, keybindings: [key], run });
      }

      // The theme button rewrites the colour tokens on :root.
      const observer = new MutationObserver(() => applyTheme(monaco));
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
      cleanups.push(() => observer.disconnect());

      for (const call of pending.current.splice(0)) call();
    });

    return () => {
      disposed = true;
      for (const c of cleanups) c();
      for (const { model } of models.current.values()) model.dispose();
      models.current.clear();
      editorRef.current?.dispose();
      editorRef.current = null;
    };
  }, []);

  useImperativeHandle(ref, () => {
    /** Runs now if Monaco is ready, otherwise as soon as it is. */
    const whenReady = (fn: () => void) => {
      if (editorRef.current) fn(); else pending.current.push(fn);
    };

    const show = (path: string) => {
      const editor = editorRef.current!;
      const prev = active.current ? models.current.get(active.current) : undefined;
      if (prev) prev.view = editor.saveViewState();
      const next = models.current.get(path);
      if (!next) return;
      editor.setModel(next.model);
      if (next.view) editor.restoreViewState(next.view);
      active.current = path;
      editor.focus();
    };

    const create = (path: string, content: string, eol: '\n' | '\r\n') => {
      const monaco = monacoRef.current!;
      const uri = monaco.Uri.from({ scheme: 'grid-agent', authority: scope, path: `/${path}` });
      const model = monaco.editor.createModel(content, undefined, uri);
      model.setEOL(eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      const entry: Entry = { model, savedVersion: model.getAlternativeVersionId(), dirty: false, view: null };
      // The alternative version id returns to its saved value when an edit is
      // undone, which is what makes "type, then undo" count as clean again.
      // Looked up by model, not by path: a rename moves the path, not the model.
      model.onDidChangeContent(() => {
        const dirty = model.getAlternativeVersionId() !== entry.savedVersion;
        if (dirty === entry.dirty) return;
        entry.dirty = dirty;
        const path = [...models.current].find(([, e]) => e === entry)?.[0];
        if (path) handlers.current.onDirtyChange(path, dirty);
      });
      models.current.set(path, entry);
      return entry;
    };

    return {
      open(path, content, eol) {
        whenReady(() => {
          if (!models.current.has(path)) create(path, content, eol);
          show(path);
        });
      },
      close(path) {
        whenReady(() => {
          const entry = models.current.get(path);
          if (!entry) return;
          if (active.current === path) {
            editorRef.current!.setModel(null);
            active.current = null;
          }
          entry.model.dispose();
          models.current.delete(path);
        });
      },
      replace(path, content, eol) {
        whenReady(() => {
          const entry = models.current.get(path);
          if (!entry) return;
          const monaco = monacoRef.current!;
          // A reload — often an automatic one — must not throw the reader back to line 1.
          const editor = editorRef.current!;
          const view = active.current === path ? editor.saveViewState() : null;
          entry.model.setValue(content);
          if (view) editor.restoreViewState(view);
          entry.model.setEOL(eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
          entry.savedVersion = entry.model.getAlternativeVersionId();
          if (entry.dirty) { entry.dirty = false; handlers.current.onDirtyChange(path, false); }
        });
      },
      rename(from, to) {
        whenReady(() => {
          const old = models.current.get(from);
          if (!old || models.current.has(to)) return;
          const wasActive = active.current === from;
          const eol = old.model.getEOL() as '\n' | '\r\n';
          const next = create(to, old.model.getValue(), eol);
          // Carries the state across: an unsaved edit stays unsaved (-1 matches
          // no version, so only a save or a reload makes it clean again).
          next.dirty = old.dirty;
          if (old.dirty) next.savedVersion = -1;
          if (wasActive) { active.current = null; show(to); }
          old.model.dispose();
          models.current.delete(from);
        });
      },
      getValue(path) {
        return models.current.get(path)?.model.getValue() ?? null;
      },
      markSaved(path) {
        const entry = models.current.get(path);
        if (!entry) return;
        entry.savedVersion = entry.model.getAlternativeVersionId();
        if (entry.dirty) { entry.dirty = false; handlers.current.onDirtyChange(path, false); }
      },
      focus() {
        editorRef.current?.focus();
      },
      reveal(line, column, length) {
        // Queued behind the open() that showed the file, so it lands on the right model.
        whenReady(() => {
          const editor = editorRef.current!;
          const range = {
            startLineNumber: line, startColumn: column,
            endLineNumber: line, endColumn: column + length,
          };
          editor.setSelection(range);
          editor.revealRangeInCenter(range);
          editor.focus();
        });
      },
    };
  }, [scope]);

  return <div ref={host} className="h-full w-full" data-testid="monaco-host" />;
});
