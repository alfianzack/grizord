import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import * as nodePty from 'node-pty';
import { Launcher, type ChildHandle, type SpawnChildArgs } from './launcher.js';
import { PtyManager } from './pty-manager.js';
import { CHANNELS } from './channels.js';

const REPO_ROOT = join(__dirname, '..', '..');

let launcher: Launcher | null = null;
let ptys: PtyManager | null = null;
let win: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;

/** Session directories, learned from the backend before a shell is spawned. */
const cwdBySession = new Map<string, string>();
let apiUrl = '';

// ---------------------------------------------------------------- adapters

function realSpawnChild(args: SpawnChildArgs): ChildHandle {
  const child = spawn(args.command, args.args, {
    cwd: args.cwd,
    // ELECTRON_RUN_AS_NODE is load-bearing: `process.execPath` inside Electron is
    // electron.exe, not node. Without it the backend launches as a second
    // Electron app and silently never serves anything.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...args.env },
    windowsHide: true,
  });
  const handle: ChildHandle = {
    stderr: '',
    kill() { child.kill(); },
    onExit(cb) { child.on('exit', (code) => cb(code)); },
  };
  child.stderr?.on('data', (d: Buffer) => {
    handle.stderr = (handle.stderr + d.toString()).slice(-8000);
  });
  child.stdout?.on('data', (d: Buffer) => process.stdout.write(`[${args.cwd}] ${d}`));
  return handle;
}

async function probe(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { method: 'GET' });
    return res.ok;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Ask the OS for a free port. Hardcoding 8787/3000 risks silently attaching to a
 * different Rowan's backend — showing one instance's sessions while typing into
 * another's folders.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC || 'powershell.exe';
  return process.env.SHELL || '/bin/bash';
}

// ---------------------------------------------------------------- windows

function showSplash(message: string) {
  if (!splash) {
    splash = new BrowserWindow({
      width: 460, height: 190, frame: false, resizable: false,
      backgroundColor: '#0b0d10', show: true,
    });
  }
  const html = `<body style="margin:0;background:#0b0d10;color:#e6e9ee;
    font:14px ui-sans-serif,system-ui;display:flex;align-items:center;
    justify-content:center;height:100vh;text-align:center">
    <div><div style="font-weight:600;letter-spacing:-.01em">rowan</div>
    <div style="margin-top:8px;color:#8b94a3;white-space:pre-wrap">${message}</div></div></body>`;
  void splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

// ---------------------------------------------------------------- ipc

function registerIpc() {
  ipcMain.handle(CHANNELS.ptyCreate, async (_e, sessionId: string) => {
    if (!ptys) throw new Error('not ready');
    if (!cwdBySession.has(sessionId)) {
      // Main resolves the directory itself. The renderer never supplies one.
      const res = await fetch(`${apiUrl}/api/sessions/${sessionId}`);
      if (!res.ok) throw new Error(`unknown session: ${sessionId}`);
      const { session } = (await res.json()) as { session: { cwd: string } };
      if (!session?.cwd || !existsSync(session.cwd)) {
        throw new Error(`session directory no longer exists: ${session?.cwd ?? '?'}`);
      }
      cwdBySession.set(sessionId, session.cwd);
    }
    ptys.create(sessionId);
  });

  ipcMain.on(CHANNELS.ptyWrite, (_e, sessionId: string, data: string) => {
    ptys?.write(sessionId, data);
  });

  ipcMain.on(CHANNELS.ptyResize, (_e, sessionId: string, cols: number, rows: number) => {
    ptys?.resize(sessionId, cols, rows);
  });

  ipcMain.handle(CHANNELS.ptyKill, (_e, sessionId: string) => {
    ptys?.kill(sessionId);
    cwdBySession.delete(sessionId);
  });

  ipcMain.handle(CHANNELS.ptyRestart, (_e, sessionId: string) => { ptys?.restart(sessionId); });
  ipcMain.handle(CHANNELS.ptyEnded, (_e, sessionId: string) => { ptys?.markSessionEnded(sessionId); });
  ipcMain.handle(CHANNELS.ptyList, () => ptys?.list() ?? []);

  // Streaming: the renderer subscribes once per session; main pushes chunks.
  ipcMain.handle(CHANNELS.ptySubscribe, (e, sessionId: string) => {
    if (!ptys) return;
    const send = (channel: string, ...args: unknown[]) => {
      if (!e.sender.isDestroyed()) e.sender.send(channel, ...args);
    };
    ptys.onData(sessionId, (chunk) => send(CHANNELS.ptyData, sessionId, chunk));
    ptys.onExit(sessionId, (code) => send(CHANNELS.ptyExit, sessionId, code));
  });

  ipcMain.handle(CHANNELS.pickFolder, async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle(CHANNELS.openInOS, async (_e, cwd: string) => {
    if (existsSync(cwd)) await shell.openPath(cwd);
  });
}

// ---------------------------------------------------------------- boot

async function boot() {
  console.log('[rowan] electron ready; node-pty loaded:', typeof nodePty.spawn === 'function');
  showSplash('starting the session supervisor…');

  const [apiPort, webPort] = await Promise.all([freePort(), freePort()]);
  console.log('[rowan] ports', apiPort, webPort);
  apiUrl = `http://localhost:${apiPort}`;

  launcher = new Launcher({ spawnChild: realSpawnChild, probe, sleep });
  launcher.onChildCrash(({ name, code, stderr }) => {
    dialog.showErrorBox(`Rowan: the ${name} process stopped`, `exit code ${code}\n\n${stderr}`);
  });

  ptys = new PtyManager({
    spawn: ({ shell: sh, cwd, cols, rows }) =>
      nodePty.spawn(sh, [], { name: 'xterm-color', cols, rows, cwd, env: process.env as never }),
    resolveCwd: (sessionId) => cwdBySession.get(sessionId) ?? null,
    shell: defaultShell(),
  });

  console.log('[rowan] spawning children, serverDir=', join(REPO_ROOT, 'server'));
  showSplash('starting the web interface…');
  const { webUrl } = await launcher.start({
    serverDir: join(REPO_ROOT, 'server'),
    webDir: join(REPO_ROOT, 'web'),
    apiPort,
    webPort,
    dbPath: join(app.getPath('userData'), 'rowan.db'),
    // NOT process.execPath. Inside Electron that is electron.exe, whose bundled
    // Node (20.x in Electron 33) rejects --experimental-strip-types, and the
    // backend runs TypeScript directly. The system Node is used instead.
    // Packaging will need the server bundled to plain JS — its imports carry
    // explicit .ts extensions, so tsc cannot emit it without rewriting them.
    nodeExec: process.env.ROWAN_NODE ?? 'node',
  });

  console.log('[rowan] children up:', apiUrl, webUrl);
  registerIpc();

  win = new BrowserWindow({
    width: 1500, height: 950, backgroundColor: '#0b0d10', show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload needs require() for the bridge; no Node in the renderer
    },
  });

  // Never navigate anywhere we did not write, and never open popups.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(webUrl)) e.preventDefault();
  });

  await win.loadURL(`${webUrl}/grid`);
  win.show();
  console.log('[rowan] window shown at', `${webUrl}/grid`);
  splash?.close();
  splash = null;
}

app.whenReady().then(boot).catch((err: unknown) => {
  console.error('[rowan] BOOT FAILED:', err instanceof Error ? err.stack : err);
  splash?.close();
  dialog.showErrorBox('Rowan failed to start', String(err instanceof Error ? err.stack : err));
  app.quit();
});

/** Electron does not clean up children for us. Orphans would hold ports and the db. */
async function shutdown() {
  ptys?.disposeAll();
  await launcher?.stop();
}

app.on('window-all-closed', () => { void shutdown().then(() => app.quit()); });
app.on('before-quit', () => { void shutdown(); });
