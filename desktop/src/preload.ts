import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from './channels.js';

/**
 * The entire surface the renderer gets. Note what is absent: no command, no
 * shell, no directory. The renderer names a SESSION and main resolves the rest,
 * so a renderer bug cannot become arbitrary process spawning.
 */
const api = {
  pty: {
    create: (sessionId: string): Promise<void> =>
      ipcRenderer.invoke(CHANNELS.ptyCreate, sessionId),
    write: (sessionId: string, data: string): void => {
      ipcRenderer.send(CHANNELS.ptyWrite, sessionId, data);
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
    list: (): Promise<Array<{ sessionId: string; state: string; cwd: string }>> =>
      ipcRenderer.invoke(CHANNELS.ptyList),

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
  app: {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CHANNELS.pickFolder),
    openInOS: (cwd: string): Promise<void> => ipcRenderer.invoke(CHANNELS.openInOS, cwd),
  },
};

contextBridge.exposeInMainWorld('rowan', api);

export type RowanBridge = typeof api;
