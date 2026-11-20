import { contextBridge, ipcRenderer } from 'electron';
import type {
  ChatAgent, EditorEntry, EditorFile, EditorReplaceResult, EditorReplaceTarget, EditorRoot,
  EditorSearchFile, EditorSearchOptions, EditorSearchResult, EditorWriteResult, Project,
} from '@grid-agent/shared';
import { CHANNELS, type DataOp } from './channels.js';

/**
 * The entire surface the renderer gets.
 *
 * Two deliberate limits. The pty side names a SESSION, never a directory or a
 * program — main resolves the rest, so a renderer bug cannot become arbitrary
 * process spawning. The data side goes through one `call` channel with a closed
 * set of operation names, so adding a channel is a deliberate act rather than a
 * side effect of adding a feature.
 */
const api = {
  pty: {
    create: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.ptyCreate, sessionId),
    write: (sessionId: string, data: string): void => {
      ipcRenderer.send(CHANNELS.ptyWrite, sessionId, data);
    },
    /** Reports bytes xterm has finished parsing, so main can unpause the shell. */
    ack: (sessionId: string, bytes: number): void => {
      ipcRenderer.send(CHANNELS.ptyAck, sessionId, bytes);
    },
    resize: (sessionId: string, cols: number, rows: number): void => {
      ipcRenderer.send(CHANNELS.ptyResize, sessionId, cols, rows);
    },
    kill: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.ptyKill, sessionId),
    restart: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.ptyRestart, sessionId),
    markSessionEnded: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.ptyEnded, sessionId),
    list: (): Promise<Array<{
      sessionId: string; state: string; cwd: string; isTerminal: boolean;
      label: string; kind: 'local' | 'ssh';
    }>> => ipcRenderer.invoke(CHANNELS.ptyList),

    /**
     * Takes a flag, never a path. Main resolves the directory itself — the
     * folder dialog when asked, otherwise the home directory — so the renderer
     * still cannot name one. Resolves null if the operator cancels the dialog.
     */
    createTerminal: (promptForCwd: boolean): Promise<{ terminalId: string; cwd: string } | null> =>
      ipcRenderer.invoke(CHANNELS.ptyCreateTerminal, promptForCwd),

    subscribe(
      sessionId: string,
      onData: (chunk: string) => void,
      onExit: (code: number) => void,
    ): () => void {
      const data = (_e: unknown, id: string, chunk: string) => {
        if (id === sessionId) onData(chunk);
      };
      const exit = (_e: unknown, id: string, code: number) => {
        if (id === sessionId) onExit(code);
      };
      ipcRenderer.on(CHANNELS.ptyData, data);
      ipcRenderer.on(CHANNELS.ptyExit, exit);
      void ipcRenderer.invoke(CHANNELS.ptySubscribe, sessionId);
      return () => {
        ipcRenderer.removeListener(CHANNELS.ptyData, data);
        ipcRenderer.removeListener(CHANNELS.ptyExit, exit);
        // Main has to hear about this. It counts bytes sent but not yet parsed
        // and pauses the shell when the terminal falls behind — with the tile
        // gone nothing would ever acknowledge them again, and the shell would
        // stay paused for good.
        ipcRenderer.send(CHANNELS.ptyUnsubscribe, sessionId);
      };
    },
  },

  data: {
    /** Rejects with the backend's message, which the UI maps like an HTTP error. */
    call: (op: DataOp, ...args: unknown[]): Promise<unknown> =>
      ipcRenderer.invoke(CHANNELS.call, op, ...args),

    /** Replaces the dashboard SSE stream. */
    onSummary(cb: (summary: unknown) => void): () => void {
      const fn = (_e: unknown, s: unknown) => cb(s);
      ipcRenderer.on(CHANNELS.summary, fn);
      void ipcRenderer.invoke(CHANNELS.subSummaries);
      return () => { ipcRenderer.removeListener(CHANNELS.summary, fn); };
    },

    /** Replaces the per-session SSE stream, replay included. */
    onSessionEvent(sessionId: string, cb: (event: unknown) => void): () => void {
      const fn = (_e: unknown, id: string, ev: unknown) => {
        if (id === sessionId) cb(ev);
      };
      ipcRenderer.on(CHANNELS.sessionEvent, fn);
      void ipcRenderer.invoke(CHANNELS.subSession, sessionId);
      return () => { ipcRenderer.removeListener(CHANNELS.sessionEvent, fn); };
    },
  },

  app: {
    /** Fires for Ctrl+N / Ctrl+T, caught in main before the terminal sees them. */
    onShortcut(cb: (action: 'new-terminal' | 'new-tab') => void): () => void {
      const fn = (_e: unknown, action: 'new-terminal' | 'new-tab') => cb(action);
      ipcRenderer.on(CHANNELS.shortcut, fn);
      return () => { ipcRenderer.removeListener(CHANNELS.shortcut, fn); };
    },
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CHANNELS.pickFolder),
    /** Terminal panes handle Ctrl+V/Ctrl+C themselves; xterm has no bindings for them. */
    readClipboard: (): Promise<string> => ipcRenderer.invoke(CHANNELS.readClipboard),
    writeClipboard: (text: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.writeClipboard, text),
    openInOS: (cwd: string): Promise<void> => ipcRenderer.invoke(CHANNELS.openInOS, cwd),
  },

  ssh: {
    list: (): Promise<unknown[]> => ipcRenderer.invoke(CHANNELS.sshList),
    create: (input: unknown): Promise<unknown> =>
      ipcRenderer.invoke(CHANNELS.sshCreate, input),
    update: (id: string, input: unknown): Promise<unknown> =>
      ipcRenderer.invoke(CHANNELS.sshUpdate, id, input),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(CHANNELS.sshDelete, id),
    /**
     * The id names the connection; main holds the host and the secret. The
     * optional password is one the operator just typed for a connection that has
     * none saved — it is used once and never stored.
     */
    connect: (id: string, password?: string): Promise<{ terminalId: string; label: string }> =>
      ipcRenderer.invoke(CHANNELS.sshConnect, id, password),
  },

  /**
   * A root id names a folder main picked in its own dialog; every path after
   * that is relative to it, and main refuses any that would leave it.
   */
  editor: {
    /** Resolves null if the operator cancels the dialog. */
    openFolder: (): Promise<EditorRoot | null> => ipcRenderer.invoke(CHANNELS.editorOpenFolder),
    root: (rootId: string): Promise<EditorRoot | null> =>
      ipcRenderer.invoke(CHANNELS.editorRoot, rootId),
    list: (rootId: string, dir: string): Promise<EditorEntry[]> =>
      ipcRenderer.invoke(CHANNELS.editorList, rootId, dir),
    listAll: (rootId: string): Promise<string[]> =>
      ipcRenderer.invoke(CHANNELS.editorListAll, rootId),
    /**
     * Resolves with every hit; `onProgress` gets the files with hits while the
     * search is still running, in the order the final result lists them.
     */
    search: async (
      rootId: string, query: string, opts: EditorSearchOptions,
      onProgress?: (files: EditorSearchFile[]) => void,
    ): Promise<EditorSearchResult> => {
      if (!onProgress) return ipcRenderer.invoke(CHANNELS.editorSearch, rootId, query, opts);
      const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const fn = (_e: unknown, t: string, files: EditorSearchFile[]) => { if (t === token) onProgress(files); };
      ipcRenderer.on(CHANNELS.editorSearchProgress, fn);
      try {
        return await ipcRenderer.invoke(CHANNELS.editorSearch, rootId, query, opts, token);
      } finally {
        ipcRenderer.removeListener(CHANNELS.editorSearchProgress, fn);
      }
    },
    replace: (
      rootId: string, query: string, opts: EditorSearchOptions, replace: string, preserveCase: boolean,
      targets: EditorReplaceTarget[],
    ): Promise<EditorReplaceResult> =>
      ipcRenderer.invoke(CHANNELS.editorReplace, rootId, query, opts, replace, preserveCase, targets),
    stat: (rootId: string, files: string[]): Promise<Record<string, number | null>> =>
      ipcRenderer.invoke(CHANNELS.editorStat, rootId, files),
    read: (rootId: string, file: string): Promise<EditorFile> =>
      ipcRenderer.invoke(CHANNELS.editorRead, rootId, file),
    write: (
      rootId: string, file: string, content: string, expectedMtimeMs: number | null, force: boolean,
    ): Promise<EditorWriteResult> =>
      ipcRenderer.invoke(CHANNELS.editorWrite, rootId, file, content, expectedMtimeMs, force),
    createFile: (rootId: string, file: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.editorCreateFile, rootId, file),
    createDir: (rootId: string, dir: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.editorCreateDir, rootId, dir),
    rename: (rootId: string, from: string, to: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.editorRename, rootId, from, to),
    remove: (rootId: string, path: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.editorDelete, rootId, path),
    openInOS: (rootId: string, path: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.editorOpenInOS, rootId, path),
    /** Unsaved files across every Editor tab; main asks before closing over them. */
    reportUnsaved: (count: number): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.editorUnsaved, count),
  },

  /**
   * Takes ids only. A project id names a folder main picked in its own dialog,
   * an agent id names a CLI main knows about — the renderer never passes a path
   * or a command.
   */
  projects: {
    list: (): Promise<Project[]> => ipcRenderer.invoke(CHANNELS.projectsList),
    /** Shows the folder dialog. Resolves null if the operator cancels. */
    open: (): Promise<Project | null> => ipcRenderer.invoke(CHANNELS.projectsOpen),
    /** Pins an already-known editor root (migration). Null for an unknown root. */
    adopt: (rootId: string): Promise<Project | null> =>
      ipcRenderer.invoke(CHANNELS.projectsAdopt, rootId),
    remove: (id: string): Promise<void> => ipcRenderer.invoke(CHANNELS.projectsRemove, id),
    agents: (): Promise<ChatAgent[]> => ipcRenderer.invoke(CHANNELS.chatAgentsList),
    startChat: (projectId: string, agentId: string): Promise<{ chatId: string; cwd: string }> =>
      ipcRenderer.invoke(CHANNELS.chatStart, projectId, agentId),
    deliverFirstMessage: (chatId: string, agentId: string, text: string): Promise<'delivered' | 'timed-out'> =>
      ipcRenderer.invoke(CHANNELS.chatDeliver, chatId, agentId, text),
    pasteIntoChat: (chatId: string, agentId: string, text: string): Promise<'pasted' | 'not-ready'> =>
      ipcRenderer.invoke(CHANNELS.chatPaste, chatId, agentId, text),
    createTerminal: (projectId: string): Promise<{ terminalId: string; cwd: string }> =>
      ipcRenderer.invoke(CHANNELS.ptyCreateProjectTerminal, projectId),
  },
};

contextBridge.exposeInMainWorld('gridAgent', api);

export type GridAgentBridge = typeof api;
