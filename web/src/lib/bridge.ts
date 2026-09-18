'use client';

/**
 * Access to the Electron preload bridge. Undefined in a plain browser, which is
 * the supported degraded mode — the grid still shows agent activity, just no
 * shells. Every caller must handle `null`.
 */

import type { Connection, ConnectionInput } from '@grizord/shared';

export interface GrizordBridge {
  pty: {
    create(sessionId: string): Promise<void>;
    write(sessionId: string, data: string): void;
    /** Reports bytes xterm has parsed, so main can unpause a throttled shell. */
    ack(sessionId: string, bytes: number): void;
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
    /** Terminal panes drive the clipboard by hand — xterm has no bindings for it. */
    readClipboard(): Promise<string>;
    writeClipboard(text: string): Promise<void>;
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
    grizord?: GrizordBridge;
  }
}

/**
 * `ipcRenderer.invoke` rejects with its own framing wrapped around whatever
 * main actually threw: `Error invoking remote method '<channel>': Error:
 * <message>`. The ssh channels are not part of the `data.call` envelope (see
 * `channels.ts` — deliberately, since that union is shared with the HTTP
 * transport), so nothing else strips it, and a carefully written message like
 * "host key for X has changed — refusing to connect" would otherwise reach
 * the operator behind 50 characters of framework text.
 */
const IPC_INVOKE_PREFIX = /^Error invoking remote method '[^']*': (?:Error: )?/;

function cleanIpcError(e: unknown): Error {
  const message = e instanceof Error ? e.message : String(e);
  return new Error(message.replace(IPC_INVOKE_PREFIX, ''));
}

function stripIpcFraming<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args: A) => fn(...args).catch((e: unknown) => { throw cleanIpcError(e); });
}

/** Wraps every ssh method so its rejection carries only the message main wrote. */
function wrapSsh(ssh: NonNullable<GrizordBridge['ssh']>): NonNullable<GrizordBridge['ssh']> {
  return {
    list: stripIpcFraming(ssh.list),
    create: stripIpcFraming(ssh.create),
    update: stripIpcFraming(ssh.update),
    remove: stripIpcFraming(ssh.remove),
    connect: stripIpcFraming(ssh.connect),
  };
}

export function getBridge(): GrizordBridge | null {
  if (typeof window === 'undefined') return null;
  const raw = window.grizord;
  if (!raw) return null;
  return raw.ssh ? { ...raw, ssh: wrapSsh(raw.ssh) } : raw;
}

/** True only inside the desktop app. */
export function isDesktop(): boolean {
  return getBridge() !== null;
}
