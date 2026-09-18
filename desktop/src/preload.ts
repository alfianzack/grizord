import { contextBridge, ipcRenderer } from 'electron';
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
};

contextBridge.exposeInMainWorld('grizord', api);

export type GrizordBridge = typeof api;
