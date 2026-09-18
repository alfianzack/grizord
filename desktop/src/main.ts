import { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, safeStorage } from 'electron';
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
import { electronSecrets } from './secrets.js';
import {
  ensureConnectionTable, listConnections, createConnection,
  updateConnection, deleteConnection,
} from './db/connections.js';
import { connectSsh } from './ssh.js';
import { connectConnection } from './ssh-service.js';
import type { ConnectionInput } from '@grizord/shared';

const __dir = dirname(fileURLToPath(import.meta.url));

let backend: Backend | null = null;
let ptys: PtyManager | null = null;
let win: BrowserWindow | null = null;

/** Session directories, resolved by main. The renderer never supplies one. */
const cwdBySession = new Map<string, string>();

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
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    if (!rel.includes('.')) rel = `${rel}.html`; // /grid -> grid.html
    const target = join(root, rel);
    if (!target.startsWith(root)) return new Response('forbidden', { status: 403 });
    if (!existsSync(target)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(target).href);
  });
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
        );
      case 'answerQuestion':
        return b.answerQuestion(args[0] as string, args[1] as string, args[2] as never);
      case 'eventsAfter': return b.eventsAfter(args[0] as string, args[1] as number);
      default: throw new Error(`unknown operation: ${String(op)}`);
    }
  }

  ipcMain.handle(CHANNELS.subSummaries, (e) => {
    if (!backend) return;
    const send = (s: unknown) => {
      if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.summary, s);
    };
    // Snapshot first, then live — the same contract the SSE endpoint had, and
    // the same reason: a dashboard opened while sessions are already parked must
    // show their approve/deny controls immediately.
    for (const s of backend.listSessions()) send(s);
    backend.onSummary(send);
  });

  ipcMain.handle(CHANNELS.subSession, (e, sessionId: string) => {
    if (!backend) return;
    const send = (ev: unknown) => {
      if (!e.sender.isDestroyed()) e.sender.send(CHANNELS.sessionEvent, sessionId, ev);
    };
    for (const ev of backend.eventsAfter(sessionId, 0)) send(ev);
    backend.onSessionEvent(sessionId, send);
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

  ipcMain.on(CHANNELS.ptyWrite, (_e, id: string, data: string) => ptys?.write(id, data));
  ipcMain.on(CHANNELS.ptyResize, (_e, id: string, c: number, r: number) => ptys?.resize(id, c, r));
  ipcMain.handle(CHANNELS.ptyKill, (_e, id: string) => {
    ptys?.kill(id);
    cwdBySession.delete(id);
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
    if (!ptys) return;
    const send = (channel: string, ...args: unknown[]) => {
      if (!e.sender.isDestroyed()) e.sender.send(channel, ...args);
    };
    ptys.onData(sessionId, (chunk) => send(CHANNELS.ptyData, sessionId, chunk));
    ptys.onExit(sessionId, (code) => send(CHANNELS.ptyExit, sessionId, code));
  });

  // ---- app ----------------------------------------------------------------
  ipcMain.handle(CHANNELS.pickFolder, async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle(CHANNELS.openInOS, async (_e, cwd: string) => {
    if (existsSync(cwd)) await shell.openPath(cwd);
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
}

// ---------------------------------------------------------------- boot

async function boot() {
  console.log('[grizord] node-pty loaded:', typeof nodePty.spawn === 'function');

  const dbPath = join(app.getPath('userData'), 'grizord.db');
  backend = new Backend(dbPath);
  const recovered = backend.recover();
  console.log('[grizord] backend ready:', dbPath, '| recovered stale sessions:', recovered);

  ptys = new PtyManager({
    spawn: ({ shell: sh, cwd, cols, rows }) =>
      nodePty.spawn(sh, [], { name: 'xterm-color', cols, rows, cwd, env: process.env as never }),
    resolveCwd: (sessionId) => cwdBySession.get(sessionId) ?? null,
    shell: defaultShell(),
  });

  registerIpc();

  const root = uiRoot();
  registerUiProtocol(root);

  win = new BrowserWindow({
    width: 1500, height: 950, backgroundColor: '#0b0d10', show: false,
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

  // Nothing remote is ever loaded, and no popups are opened.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) e.preventDefault();
  });

  await win.loadURL('app://grizord/');
  win.show();
  console.log('[grizord] window shown, ui root:', root);
}

// Otherwise userData lands in AppData/Roaming/@grizord/desktop — the npm package
// name leaking into a path the operator sees. Must be set before the app is ready.
app.setName('Grizord');

// Must be declared before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

app.whenReady().then(boot).catch((err: unknown) => {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  console.error('[grizord] BOOT FAILED:', detail);
  dialog.showErrorBox('Grizord failed to start', detail);
  app.quit();
});

async function shutdown() {
  ptys?.disposeAll();
  await backend?.dispose();
  backend = null;
}

app.on('window-all-closed', () => { void shutdown().then(() => app.quit()); });
app.on('before-quit', () => { void shutdown(); });
