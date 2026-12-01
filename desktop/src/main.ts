import {
  app, BrowserWindow, ipcMain, dialog, shell, protocol, net, safeStorage, clipboard,
} from 'electron';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import * as nodePty from 'node-pty';
import { Backend } from './backend.js';
import { PtyManager } from './pty-manager.js';
import { CHANNELS, type DataOp } from './channels.js';
import { statusFor } from './status.js';
import { actionFor } from './shortcuts.js';
import { SubscriptionRegistry } from './subscriptions.js';
import { openPtyTrace } from './pty-trace.js';
import { electronSecrets } from './secrets.js';
import {
  ensureConnectionTable, listConnections, createConnection,
  updateConnection, deleteConnection,
} from './db/connections.js';
import { ensureEditorRootTable, addEditorRoot, getEditorRoot } from './db/editor-roots.js';
import { ensureProjectTable, listProjects, addProject, removeProject } from './db/projects.js';
import { listChatAgents } from './chat-agents.js';
import * as workspace from './workspace-service.js';
import * as editorFs from './fs-service.js';
import { UnsavedGuard } from './unsaved-guard.js';
import { connectSsh } from './ssh.js';
import { connectConnection } from './ssh-service.js';
import {
  migrateUserData, renameStorageKeys, storageWriteScript, DB_FILE, ORIGIN, LEGACY_ORIGIN,
} from './legacy-migration.js';
import type {
  ConnectionInput, EditorReplaceTarget, EditorSearchFile, EditorSearchOptions,
} from '@grid-agent/shared';

const __dir = dirname(fileURLToPath(import.meta.url));

let backend: Backend | null = null;
let ptys: PtyManager | null = null;
let win: BrowserWindow | null = null;

/** Session directories, resolved by main. The renderer never supplies one. */
const cwdBySession = new Map<string, string>();

/**
 * Every stream main holds open for a renderer, keyed by webContents and topic.
 *
 * A renderer resubscribes freely — panes remount on tab switches and resizes —
 * and each resubscribe must REPLACE its predecessor. Letting them pile up sends
 * each shell byte down the wire once per past mount, which is what turned
 * terminal output into runs of repeated characters and starved the renderer of
 * the time it needed to handle typing and the clipboard.
 */
const subs = new SubscriptionRegistry();

/** Unsaved Editor files, as the renderer last reported them. */
const unsaved = new UnsavedGuard();

/** Set only when GRID_AGENT_TRACE_PTY is on. See `pty-trace.ts`. */
let trace: ReturnType<typeof openPtyTrace> = null;

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC || 'powershell.exe';
  return process.env.SHELL || '/bin/bash';
}

/** The exported UI directory. */
function uiRoot(): string {
  const candidates = [
    join(__dir, 'ui'),                     // packaged
    join(__dir, '..', '..', 'web', 'out'), // dev
  ];
  const found = candidates.find((p) => existsSync(join(p, 'index.html')));
  if (!found) {
    throw new Error(
      `UI build not found. Run \`npm run build --workspace web\` first.\nLooked in:\n  ${candidates.join('\n  ')}`,
    );
  }
  return found;
}

/**
 * Serves the exported UI over app:// rather than file://.
 *
 * A static export references its assets with absolute paths (/_next/...), which
 * file:// resolves against the drive root and fails to find. A custom scheme
 * gives them a real origin, so the app behaves like the browser build it was
 * tested as.
 */
function registerUiProtocol(root: string) {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    // An empty page, used only to reach an origin's localStorage. See carryLocalStorage.
    if (url.pathname === '/__blank') {
      return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    }
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    if (!rel.includes('.')) rel = `${rel}.html`; // /grid -> grid.html
    const target = join(root, rel);
    if (!target.startsWith(root)) return new Response('forbidden', { status: 403 });
    if (!existsSync(target)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(target).href);
  });
}

/**
 * Moves the old app://grizord localStorage (theme, terminal colours, workspace)
 * to app://grid-agent under the renamed keys. Origins cannot read each other's
 * storage, so the window visits each one in turn on a blank page.
 * Best effort: a failure costs only those preferences, never the boot.
 */
async function carryLocalStorage(w: BrowserWindow) {
  try {
    await w.loadURL(`${LEGACY_ORIGIN}/__blank`);
    const old = JSON.parse(await w.webContents.executeJavaScript(
      'JSON.stringify(Object.entries(localStorage))',
    )) as [string, string][];
    const renamed = renameStorageKeys(old);
    if (renamed.length === 0) return;
    await w.loadURL(`${ORIGIN}/__blank`);
    await w.webContents.executeJavaScript(storageWriteScript(renamed));
    console.log('[grid-agent] carried over', renamed.length, 'localStorage entries');
  } catch (err) {
    console.warn('[grid-agent] could not carry over localStorage:', err);
  }
}

// ---------------------------------------------------------------- ipc

function registerIpc() {
  // ---- data: one channel, a closed set of operations ----------------------
  ipcMain.handle(CHANNELS.call, async (_e, op: DataOp, ...args: unknown[]) => {
    try {
      return { ok: true as const, value: await dispatch(op, args) };
    } catch (err) {
      // An envelope, not a throw: IPC serializes only Error.message, and the UI
      // branches on status (409 means "already resolved / already ended", which
      // is normal). Losing the status would turn a calm message into a crash.
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false as const, status: statusFor(message), message };
    }
  });

  async function dispatch(op: DataOp, args: unknown[]): Promise<unknown> {
    if (!backend) throw new Error('backend not ready');
    const b = backend;
    switch (op) {
      case 'listAgents': return b.listAgents();
      case 'createAgent': return b.createAgent(args[0] as never);
      case 'updateAgent': return b.updateAgent(args[0] as string, args[1] as never);
      case 'deleteAgent': return b.deleteAgent(args[0] as string);
      case 'listSessions': return b.listSessions();
      case 'getSession': return b.getSession(args[0] as string);
      case 'startSession': return b.startSession(args[0] as never);
      case 'say': return b.say(args[0] as string, args[1] as string);
      case 'stop': return b.stop(args[0] as string);
      case 'decidePermission':
        return b.decidePermission(
          args[0] as string, args[1] as string, args[2] as 'allow' | 'deny', args[3] as string,
          args[4] === true,
        );
      case 'interrupt': return b.interrupt(args[0] as string);
      // The folder always comes from the project id, so the renderer can never
      // point an agent at a path main did not hand out.
      case 'startChatSession': {
        const input = (args[1] ?? {}) as {
          prompt?: string; parentSessionId?: string; resumeSdkSessionId?: string;
        };
        return b.startChatSession({
          cwd: workspace.projectCwd({ db: b.db }, args[0] as string),
          prompt: String(input.prompt ?? ''),
          parentSessionId: input.parentSessionId,
          resumeSdkSessionId: input.resumeSdkSessionId,
        });
      }
      case 'chatHistory': return b.chatHistory(args[0] as string);
      case 'listEarlierChats':
        return b.listEarlierChats(workspace.projectCwd({ db: b.db }, args[0] as string));
      case 'earlierHistory':
        return b.earlierHistory(
          args[1] as string, workspace.projectCwd({ db: b.db }, args[0] as string),
          (args[2] as string | null | undefined) ?? null,
        );
      case 'answerQuestion':
        return b.answerQuestion(args[0] as string, args[1] as string, args[2] as never);
      case 'eventsAfter': return b.eventsAfter(args[0] as string, args[1] as number);
      default: throw new Error(`unknown operation: ${String(op)}`);
    }
  }

  ipcMain.handle(CHANNELS.subSummaries, (e) => {
    const b = backend;
    if (!b) return;
    subs.add(e.sender.id, 'summaries', () => {
      const send = (s: unknown) => {
        if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.summary, s);
      };
      // Snapshot first, then live — the same contract the SSE endpoint had, and
      // the same reason: a dashboard opened while sessions are already parked must
      // show their approve/deny controls immediately.
      for (const s of b.listSessions()) send(s);
      return b.onSummary(send);
    });
  });

  ipcMain.handle(CHANNELS.subSession, (e, sessionId: string) => {
    const b = backend;
    if (!b) return;
    subs.add(e.sender.id, `session:${sessionId}`, () => {
      const send = (ev: unknown) => {
        if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.sessionEvent, sessionId, ev);
      };
      for (const ev of b.eventsAfter(sessionId, 0)) send(ev);
      return b.onSessionEvent(sessionId, send);
    });
  });

  // ---- terminals ----------------------------------------------------------
  ipcMain.handle(CHANNELS.ptyCreate, async (_e, sessionId: string) => {
    if (!ptys || !backend) throw new Error('not ready');
    // Already running — a remounted tile, or a free terminal main created when
    // the operator picked its folder. Either way there is no session to look up.
    if (ptys.list().some((s) => s.sessionId === sessionId)) return;
    if (!cwdBySession.has(sessionId)) {
      const { session } = backend.getSession(sessionId);
      if (!session.cwd || !existsSync(session.cwd)) {
        throw new Error(`session directory no longer exists: ${session.cwd}`);
      }
      cwdBySession.set(sessionId, session.cwd);
    }
    ptys.create(sessionId);
  });

  ipcMain.on(CHANNELS.ptyWrite, (_e, id: string, data: string) => {
    trace?.note(id, `input ${data.length}B${ptys?.isPaused(id) ? ' (shell PAUSED)' : ''}`);
    ptys?.write(id, data);
  });
  // The renderer reporting that xterm finished parsing that many bytes. Without
  // it a shell out-running the terminal fills xterm's write buffer until it
  // throws and the tile stops rendering for good.
  ipcMain.on(CHANNELS.ptyAck, (_e, id: string, bytes: number) => ptys?.ack(id, bytes));
  // The tile is gone. Releasing the subscription drops main's data callback,
  // which resets the shell's outstanding-byte count and unpauses it.
  ipcMain.on(CHANNELS.ptyUnsubscribe, (e, id: string) => {
    trace?.note(id, 'renderer unsubscribed');
    subs.release(e.sender.id, `pty:${id}`);
  });
  ipcMain.on(CHANNELS.ptyResize, (_e, id: string, c: number, r: number) => {
    trace?.note(id, `resize -> ${c}x${r}`);
    ptys?.resize(id, c, r);
  });
  ipcMain.handle(CHANNELS.ptyKill, (e, id: string) => {
    ptys?.kill(id);
    cwdBySession.delete(id);
    // The tile is gone for good; nothing will resubscribe to release this.
    subs.release(e.sender.id, `pty:${id}`);
  });
  ipcMain.handle(CHANNELS.ptyRestart, (_e, id: string) => { ptys?.restart(id); });
  ipcMain.handle(CHANNELS.ptyEnded, (_e, id: string) => { ptys?.markSessionEnded(id); });
  ipcMain.handle(CHANNELS.ptyList, () => ptys?.list() ?? []);

  /**
   * The renderer passes a flag, never a path: main still decides the directory,
   * either from the folder dialog or from the home directory. Only the first tab
   * asks — later tabs are for connections and odd jobs, where being prompted
   * every time is friction with no payoff.
   */
  ipcMain.handle(CHANNELS.ptyCreateTerminal, async (_e, promptForCwd: boolean) => {
    if (!ptys) throw new Error('not ready');
    let cwd = homedir();
    if (promptForCwd) {
      const picked = await dialog.showOpenDialog({
        title: 'Open a terminal in…',
        properties: ['openDirectory'],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      cwd = picked.filePaths[0];
    }
    const terminalId = `term:${randomUUID()}`;
    ptys.createTerminal(terminalId, cwd);
    return { terminalId, cwd };
  });

  ipcMain.handle(CHANNELS.ptySubscribe, (e, sessionId: string) => {
    const p = ptys;
    if (!p) return;
    // Replaces this renderer's previous subscription to the same shell. The old
    // one cannot be released from the renderer — its cleanup only drops its own
    // ipcRenderer listener, which main never sees — so the release has to be
    // driven from this side, on resubscribe.
    const known = p.list().some((s) => s.sessionId === sessionId);
    trace?.note(sessionId, `renderer subscribed (shell ${known ? 'known' : 'UNKNOWN'})`);
    subs.add(e.sender.id, `pty:${sessionId}`, () => {
      const send = (channel: string, ...args: unknown[]) => {
        if (!e.sender.isDestroyed()) e.sender.send(channel, ...args);
      };
      let sent = 0;
      const offData = p.onData(sessionId, (chunk) => {
        sent += chunk.length;
        send(CHANNELS.ptyData, sessionId, chunk);
      });
      trace?.note(sessionId, `replayed ${sent}B of scrollback to the renderer`);
      const offExit = p.onExit(sessionId, (code) => send(CHANNELS.ptyExit, sessionId, code));
      return () => { offData(); offExit(); };
    });
  });

  // ---- app ----------------------------------------------------------------
  ipcMain.handle(CHANNELS.pickFolder, async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle(CHANNELS.openInOS, async (_e, cwd: string) => {
    if (existsSync(cwd)) await shell.openPath(cwd);
  });

  // The clipboard lives in main because a terminal has to drive it by hand:
  // xterm turns Ctrl+V into a 0x16 byte and cancels the keydown, so the
  // browser's own paste never fires and there is nothing to fall back on.
  ipcMain.handle(CHANNELS.readClipboard, () => clipboard.readText());
  ipcMain.handle(CHANNELS.writeClipboard, (_e, text: string) => {
    // Never blank the clipboard from a copy with nothing selected.
    if (text) clipboard.writeText(text);
  });

  // ---- ssh connections -----------------------------------------------------
  if (!backend) throw new Error('backend not ready');
  const db = backend.db;
  const secrets = electronSecrets(safeStorage);
  ensureConnectionTable(db);

  ipcMain.handle(CHANNELS.sshList, () => listConnections(db));
  ipcMain.handle(CHANNELS.sshCreate, (_e, input: ConnectionInput) =>
    createConnection(db, secrets, input));
  ipcMain.handle(CHANNELS.sshUpdate, (_e, id: string, input: ConnectionInput) =>
    updateConnection(db, secrets, id, input));
  ipcMain.handle(CHANNELS.sshDelete, (_e, id: string) => { deleteConnection(db, id); });

  ipcMain.handle(CHANNELS.sshConnect, async (_e, id: string, password?: string) => {
    if (!ptys) throw new Error('terminals are not available');
    return connectConnection({
      db,
      secrets,
      ptys,
      connect: connectSsh,
      // A fingerprint seen for the first time is shown to the operator, in
      // main, where it cannot be faked by renderer code.
      trustHostKey: async (fp, host) => {
        const opts = {
          type: 'question' as const,
          buttons: ['Connect', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'Unknown host',
          message: `First connection to ${host}`,
          detail:
            `Host key fingerprint:\n${fp}\n\n`
            + 'Connect only if this matches the fingerprint your server shows.',
        };
        // Modal to its parent window: without it, the edit form stays usable
        // underneath while a trust decision — the one prompt that must never
        // be answered on autopilot — is pending.
        const { response } = win
          ? await dialog.showMessageBox(win, opts)
          : await dialog.showMessageBox(opts);
        return response === 0;
      },
    }, id, password);
  });

  // ---- editor ---------------------------------------------------------------
  ensureEditorRootTable(db);
  ensureProjectTable(db);

  /** The folder behind a root id. The renderer never supplies the path itself. */
  const rootPath = (id: string): string => {
    const root = getEditorRoot(db, id);
    if (!root) throw new Error('this folder is no longer known — open it again');
    if (!root.exists) throw new Error(`folder no longer exists: ${root.path}`);
    return root.path;
  };

  ipcMain.handle(CHANNELS.editorOpenFolder, async () => {
    const opts = { title: 'Open a folder in the editor', properties: ['openDirectory' as const] };
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (picked.canceled || !picked.filePaths[0]) return null;
    return addEditorRoot(db, picked.filePaths[0]);
  });

  // ---- projects and chats ----------------------------------------------------
  const workspaceDeps = (): workspace.WorkspaceDeps => {
    if (!ptys) throw new Error('not ready');
    return {
      db, ptys, env: process.env, platform: process.platform, exists: existsSync,
      newId: randomUUID,
    };
  };
  ipcMain.handle(CHANNELS.projectsList, () => listProjects(db));
  ipcMain.handle(CHANNELS.projectsOpen, async () => {
    const opts = { title: 'Add a project folder', properties: ['openDirectory' as const] };
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (picked.canceled || !picked.filePaths[0]) return null;
    return addProject(db, addEditorRoot(db, picked.filePaths[0]).id);
  });
  ipcMain.handle(CHANNELS.projectsAdopt, (_e, rootId: string) =>
    getEditorRoot(db, rootId) ? addProject(db, rootId) : null);
  ipcMain.handle(CHANNELS.projectsRemove, (_e, id: string) => { removeProject(db, id); });
  ipcMain.handle(CHANNELS.chatAgentsList, () =>
    listChatAgents(process.env, process.platform, existsSync));
  ipcMain.handle(CHANNELS.chatStart, (_e, projectId: string, agentId: string) =>
    workspace.startChat(workspaceDeps(), projectId, agentId));
  ipcMain.handle(CHANNELS.chatDeliver, (_e, chatId: string, agentId: string, text: string) =>
    workspace.deliverFirstMessage(workspaceDeps(), chatId, agentId, text));
  ipcMain.handle(CHANNELS.chatPaste, (_e, chatId: string, agentId: string, text: string) =>
    workspace.pasteIntoChat(workspaceDeps(), chatId, agentId, text));
  ipcMain.handle(CHANNELS.ptyCreateProjectTerminal, (_e, projectId: string) =>
    workspace.createProjectTerminal(workspaceDeps(), projectId));

  ipcMain.handle(CHANNELS.editorRoot, (_e, id: string) => getEditorRoot(db, id));
  ipcMain.handle(CHANNELS.editorList, (_e, id: string, rel: string) =>
    editorFs.listDir(rootPath(id), rel));
  ipcMain.handle(CHANNELS.editorListAll, (_e, id: string) => editorFs.listAllFiles(rootPath(id)));
  // The panel searches as the operator types: a newer search for the same
  // folder abandons the one before it instead of queueing behind it.
  const runningSearches = new Map<string, AbortController>();
  ipcMain.handle(CHANNELS.editorSearch, async (
    e, id: string, query: string, opts: EditorSearchOptions, token?: string,
  ) => {
    const key = `${e.sender.id}:${id}`;
    runningSearches.get(key)?.abort();
    const ctrl = new AbortController();
    runningSearches.set(key, ctrl);
    // Files with hits go out as they are found, tagged with the caller's token
    // so the renderer can tell this search's batches from a stale one's.
    const onFiles = typeof token === 'string'
      ? (files: EditorSearchFile[]) => { if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.editorSearchProgress, token, files); }
      : undefined;
    try {
      return await editorFs.searchText(rootPath(id), String(query ?? ''), opts ?? {}, { signal: ctrl.signal, onFiles });
    } finally {
      if (runningSearches.get(key) === ctrl) runningSearches.delete(key);
    }
  });
  ipcMain.handle(CHANNELS.editorReplace, (
    _e, id: string, query: string, opts: EditorSearchOptions, replace: string, preserveCase: boolean,
    targets: EditorReplaceTarget[],
  ) => editorFs.replaceInFiles(
    rootPath(id), String(query ?? ''), opts ?? {}, String(replace ?? ''), preserveCase === true,
    Array.isArray(targets) ? targets : [],
  ));
  ipcMain.handle(CHANNELS.editorStat, (_e, id: string, rels: string[]) =>
    editorFs.statFiles(rootPath(id), Array.isArray(rels) ? rels : []));
  ipcMain.handle(CHANNELS.editorRead, (_e, id: string, rel: string) =>
    editorFs.readFile(rootPath(id), rel));
  ipcMain.handle(
    CHANNELS.editorWrite,
    (_e, id: string, rel: string, content: string, expectedMtimeMs: number | null, force: boolean) =>
      editorFs.writeFile(rootPath(id), rel, content, expectedMtimeMs, force === true),
  );
  ipcMain.handle(CHANNELS.editorCreateFile, (_e, id: string, rel: string) =>
    editorFs.createFile(rootPath(id), rel));
  ipcMain.handle(CHANNELS.editorCreateDir, (_e, id: string, rel: string) =>
    editorFs.createDir(rootPath(id), rel));
  ipcMain.handle(CHANNELS.editorRename, (_e, id: string, from: string, to: string) =>
    editorFs.renamePath(rootPath(id), from, to));
  ipcMain.handle(CHANNELS.editorDelete, (_e, id: string, rel: string) =>
    editorFs.removePath(rootPath(id), rel, (abs) => shell.trashItem(abs)));
  // For the files the editor refuses — binary, too large — so they are still one click away.
  ipcMain.handle(CHANNELS.editorOpenInOS, async (_e, id: string, rel: string) => {
    const abs = await editorFs.resolveInside(rootPath(id), rel);
    const failure = await shell.openPath(abs);
    if (failure) throw new Error(failure);
  });
  ipcMain.handle(CHANNELS.editorUnsaved, (_e, count: number) => { unsaved.report(count); });
}

// ---------------------------------------------------------------- boot

async function boot() {
  console.log('[grid-agent] node-pty loaded:', typeof nodePty.spawn === 'function');

  const dbPath = join(app.getPath('userData'), DB_FILE);
  backend = new Backend(dbPath);
  const recovered = backend.recover();
  console.log('[grid-agent] backend ready:', dbPath, '| recovered stale sessions:', recovered);

  // Off unless GRID_AGENT_TRACE_PTY is set. Writes every byte every shell produces
  // to a file next to the database — the only way to tell a stray control
  // sequence from the damage it did by the time it reaches the screen.
  trace = openPtyTrace(app.getPath('userData'));
  if (trace) console.log('[grid-agent] PTY TRACE ON, writing to:', trace.path);

  ptys = new PtyManager({
    spawn: ({ shell: sh, cwd, cols, rows }) =>
      nodePty.spawn(sh, [], { name: 'xterm-color', cols, rows, cwd, env: process.env as never }),
    resolveCwd: (sessionId) => cwdBySession.get(sessionId) ?? null,
    shell: defaultShell(),
    // Captured, not read through the mutable module binding: the callback
    // outlives this scope and must not depend on `trace` still being set.
    trace: ((t) => (t ? (id: string, chunk: string) => t.write(id, chunk) : undefined))(trace),
    traceNote: ((t) => (t ? (id: string, text: string) => t.note(id, text) : undefined))(trace),
  });

  registerIpc();

  const root = uiRoot();
  registerUiProtocol(root);

  win = new BrowserWindow({
    width: 1500, height: 950, backgroundColor: '#0b0d10', show: false,
    icon: join(__dir, 'icon.png'),
    webPreferences: {
      preload: join(__dir, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // xterm swallows keydown, so shortcuts are intercepted here — before the page
  // sees the key — rather than with a listener in the renderer.
  win.webContents.on('before-input-event', (event, input) => {
    const action = actionFor({
      type: input.type,
      key: input.key,
      control: input.control,
      meta: input.meta,
      alt: input.alt,
      shift: input.shift,
    });
    if (!action) return;
    event.preventDefault();
    win?.webContents.send(CHANNELS.shortcut, action);
  });

  // Unsaved editor files. See `unsaved-guard.ts` for why this is not beforeunload.
  win.on('close', (e) => {
    if (!unsaved.shouldBlockClose()) return;
    e.preventDefault();
    void unsaved.confirm(async (count) => {
      const { response } = await dialog.showMessageBox(win!, {
        type: 'warning',
        buttons: ['Quit anyway', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Unsaved changes',
        message: `${count} file${count === 1 ? ' has' : 's have'} unsaved changes`,
        detail: 'Quitting now discards them.',
      });
      return response === 0;
    }, () => win?.close());
  });

  // The renderer goes away without unmounting its panes, so nothing on that side
  // will ever release these. The id is captured now: reading it off a destroyed
  // webContents throws.
  const contentsId = win.webContents.id;
  win.webContents.on('destroyed', () => subs.releaseOwner(contentsId));

  // Nothing remote is ever loaded, and no popups are opened.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) e.preventDefault();
  });

  if (migratedFromGrizord) await carryLocalStorage(win);
  await win.loadURL(`${ORIGIN}/`);
  win.show();
  console.log('[grid-agent] window shown, ui root:', root);
}

// Otherwise userData lands in AppData/Roaming/@grid-agent/desktop — the npm package
// name leaking into a path the operator sees. Must be set before the app is ready.
app.setName('Grid Agent');

// The app used to be called Grizord. Before Chromium opens anything in the new
// userData directory, bring the old one across. See `legacy-migration.ts`.
let migratedFromGrizord = false;
try {
  migratedFromGrizord = migrateUserData(app.getPath('appData'), app.getPath('userData'));
  if (migratedFromGrizord) console.log('[grid-agent] carried over data from Grizord');
} catch (err) {
  console.error('[grid-agent] could not carry over Grizord data:', err);
}

// Must be declared before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

app.whenReady().then(boot).catch((err: unknown) => {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  console.error('[grid-agent] BOOT FAILED:', detail);
  dialog.showErrorBox('Grid Agent failed to start', detail);
  app.quit();
});

async function shutdown() {
  subs.releaseAll();
  ptys?.disposeAll();
  await backend?.dispose();
  backend = null;
}

app.on('window-all-closed', () => { void shutdown().then(() => app.quit()); });
app.on('before-quit', (e) => {
  // A quit from the menu arrives here before any window's close event. Tearing
  // the backend down now would leave the window open over a dead backend if the
  // operator then cancels — so route it through the window, which asks first.
  if (unsaved.shouldBlockClose() && win && !win.isDestroyed()) {
    e.preventDefault();
    win.close();
    return;
  }
  void shutdown();
});
