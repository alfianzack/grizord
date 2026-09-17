'use client';

/**
 * Access to the Electron preload bridge. Undefined in a plain browser, which is
 * the supported degraded mode — the grid still shows agent activity, just no
 * shells. Every caller must handle `null`.
 */

import type { Connection, ConnectionInput } from '@rowan/shared';

export interface RowanBridge {
  pty: {
    create(sessionId: string): Promise<void>;
    write(sessionId: string, data: string): void;
    resize(sessionId: string, cols: number, rows: number): void;
    kill(sessionId: string): Promise<void>;
    restart(sessionId: string): Promise<void>;
    markSessionEnded(sessionId: string): Promise<void>;
    list(): Promise<Array<{
      sessionId: string; state: string; cwd: string; isTerminal: boolean;
      label: string; kind: 'local' | 'ssh';
    }>>;
    /** Main resolves the folder — dialog when asked, home directory otherwise. */
    createTerminal(promptForCwd: boolean): Promise<{ terminalId: string; cwd: string } | null>;
    subscribe(
      sessionId: string,
      onData: (chunk: string) => void,
      onExit: (code: number) => void,
    ): () => void;
  };
  data: {
    call(op: string, ...args: unknown[]): Promise<unknown>;
    onSummary(cb: (summary: unknown) => void): () => void;
    onSessionEvent(sessionId: string, cb: (event: unknown) => void): () => void;
  };
  app: {
    onShortcut(cb: (action: 'new-terminal' | 'new-tab') => void): () => void;
    pickFolder(): Promise<string | null>;
    openInOS(cwd: string): Promise<void>;
  };
  /** Present only in the desktop app; the browser build has no SSH. */
  ssh?: {
    list(): Promise<Connection[]>;
    create(input: ConnectionInput): Promise<Connection>;
    update(id: string, input: ConnectionInput): Promise<Connection>;
    remove(id: string): Promise<void>;
    connect(id: string, password?: string): Promise<{ terminalId: string; label: string }>;
  };
}

declare global {
  interface Window {
    rowan?: RowanBridge;
  }
}

export function getBridge(): RowanBridge | null {
  if (typeof window === 'undefined') return null;
  return window.rowan ?? null;
}

/** True only inside the desktop app. */
export function isDesktop(): boolean {
  return getBridge() !== null;
}
