'use client';

/**
 * Access to the Electron preload bridge. Undefined in a plain browser, which is
 * the supported degraded mode — the grid still shows agent activity, just no
 * shells. Every caller must handle `null`.
 */

import type {
  ChatAgent, Connection, ConnectionInput, EditorEntry, EditorFile, EditorReplaceResult,
  EditorReplaceTarget, EditorRoot, EditorSearchFile, EditorSearchOptions,
  EditorSearchResult, EditorWriteResult, Project,
} from '@grid-agent/shared';

export interface GridAgentBridge {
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
  /**
   * Present only in the desktop app. Paths are relative to the root; main
   * refuses any that would leave it.
   */
  editor?: {
    /** Main's folder dialog. Null when the operator cancels. */
    openFolder(): Promise<EditorRoot | null>;
    root(rootId: string): Promise<EditorRoot | null>;
    list(rootId: string, dir: string): Promise<EditorEntry[]>;
    listAll(rootId: string): Promise<string[]>;
    /**
     * Text search across the folder; rejects with the message of an invalid
     * regex. `onProgress` gets files with hits while it is still running.
     */
    search(
      rootId: string, query: string, opts: EditorSearchOptions,
      onProgress?: (files: EditorSearchFile[]) => void,
    ): Promise<EditorSearchResult>;
    /** Replaces the query's matches in the targets, on disk. */
    replace(
      rootId: string, query: string, opts: EditorSearchOptions, replace: string, preserveCase: boolean,
      targets: EditorReplaceTarget[],
    ): Promise<EditorReplaceResult>;
    /** mtime of each file, null when gone. Polled to auto-reload files changed on disk. */
    stat(rootId: string, files: string[]): Promise<Record<string, number | null>>;
    read(rootId: string, file: string): Promise<EditorFile>;
    write(
      rootId: string, file: string, content: string, expectedMtimeMs: number | null, force: boolean,
    ): Promise<EditorWriteResult>;
    createFile(rootId: string, file: string): Promise<void>;
    createDir(rootId: string, dir: string): Promise<void>;
    rename(rootId: string, from: string, to: string): Promise<void>;
    remove(rootId: string, path: string): Promise<void>;
    openInOS(rootId: string, path: string): Promise<void>;
    /** Total unsaved files across Editor tabs; main asks before quitting over them. */
    reportUnsaved(count: number): Promise<void>;
  };
  /**
   * Present only in the desktop app. Takes ids only: a project id names a folder
   * main picked in its own dialog, an agent id names a CLI main knows about.
   */
  projects?: {
    list(): Promise<Project[]>;
    /** Shows the folder dialog. Null when the operator cancels. */
    open(): Promise<Project | null>;
    /** Pins an already-known editor root (migration). Null for an unknown root. */
    adopt(rootId: string): Promise<Project | null>;
    remove(id: string): Promise<void>;
    agents(): Promise<ChatAgent[]>;
    startChat(projectId: string, agentId: string): Promise<{ chatId: string; cwd: string }>;
    deliverFirstMessage(chatId: string, agentId: string, text: string): Promise<'delivered' | 'timed-out'>;
    /** Pastes only if the CLI's input box is on screen now; 'not-ready' means nothing was written. */
    pasteIntoChat(chatId: string, agentId: string, text: string): Promise<'pasted' | 'not-ready'>;
    createTerminal(projectId: string): Promise<{ terminalId: string; cwd: string }>;
  };
}

declare global {
  interface Window {
    gridAgent?: GridAgentBridge;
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
function wrapSsh(ssh: NonNullable<GridAgentBridge['ssh']>): NonNullable<GridAgentBridge['ssh']> {
  return {
    list: stripIpcFraming(ssh.list),
    create: stripIpcFraming(ssh.create),
    update: stripIpcFraming(ssh.update),
    remove: stripIpcFraming(ssh.remove),
    connect: stripIpcFraming(ssh.connect),
  };
}

type Editor = NonNullable<GridAgentBridge['editor']>;

/** The editor channels bypass the `data.call` envelope too; same treatment. */
function wrapEditor(editor: Editor): Editor {
  return Object.fromEntries(
    Object.entries(editor).map(([name, fn]) => [name, stripIpcFraming(fn as never)]),
  ) as unknown as Editor;
}

type Projects = NonNullable<GridAgentBridge['projects']>;

/** Project and chat errors ("folder no longer exists", "not found on PATH") reach the operator verbatim. */
function wrapProjects(projects: Projects): Projects {
  return Object.fromEntries(
    Object.entries(projects).map(([name, fn]) => [name, stripIpcFraming(fn as never)]),
  ) as unknown as Projects;
}

export function getBridge(): GridAgentBridge | null {
  if (typeof window === 'undefined') return null;
  const raw = window.gridAgent;
  if (!raw) return null;
  return {
    ...raw,
    ...(raw.ssh ? { ssh: wrapSsh(raw.ssh) } : {}),
    ...(raw.editor ? { editor: wrapEditor(raw.editor) } : {}),
    ...(raw.projects ? { projects: wrapProjects(raw.projects) } : {}),
  };
}

/** True only inside the desktop app. */
export function isDesktop(): boolean {
  return getBridge() !== null;
}
