# Grid Agent Desktop — a shell per session, tiled

**Date:** 2026-09-17
**Status:** Implemented. Revised after building it — the process model in the
first draft did not survive contact with Electron; see *Why not three processes*.
**Builds on:** `2026-09-17-grid-agent-agent-monitoring-design.md` (backend + web UI, both shipped)

## Purpose

Grid Agent began as two servers and a browser tab. This turns it into a desktop
application whose main screen is a **tiled grid of live sessions, each with a real
shell open in that session's folder**.

The shell is the point. Watching an agent edit files is useful; being able to run
`git diff`, `npm test` or `git checkout .` *in that same directory, while the
agent is still working*, without leaving the window or hunting for the right
terminal, is what makes supervising several agents practical.

## Scope

**In scope**

- An Electron application that runs the supervisor itself, so Grid Agent is one
  double-click rather than two terminals and two ports.
- A real PTY per session, in that session's working directory, that the operator
  can type into.
- A tiled grid showing several sessions at once, each tile carrying its agent's
  activity, its shell, and — when parked — its approve/deny controls.
- Shells that outlive their session, so the work can be inspected after the agent
  stops.

**Out of scope**

- Replacing the existing web UI. It keeps working in a browser, over HTTP,
  without terminals.
- Letting the agent drive the operator's shell. The agent has its own `Bash` tool,
  gated by permission cards; the operator's shell is the operator's.
- Remote or multi-machine use, session sharing, or terminal recording/playback.
- Splitting, detaching or re-arranging panes by hand. The grid auto-fits.

## Constraints

1. **`node-pty` runs in the main process only.** It is a native module with
   filesystem and process-spawning reach. The renderer keeps `contextIsolation:
   true` and `nodeIntegration: false`; terminal bytes cross to the renderer as
   data over IPC, never as a module handle.
2. **Windows uses ConPTY**, which requires Windows 10 1809 or later. The target
   machine is Windows 11.
3. **Native modules and the ABI split.** `node-pty` loads unchanged under both
   runtimes — no rebuild needed, contrary to the original assumption. But
   `better-sqlite3` needs ABI 130 for Electron 33 while Node 24 needs 137, and
   the backend *is* in-process now, so both are required. One `node_modules`
   cannot hold both binaries: they live in `.abi/` and `npm test` /
   `npm run desktop` select the right one.
4. **The backend source is reused, not modified.** `Backend` wraps the same
   repositories and the same `Supervisor` the HTTP routes use, and both call
   `summariesWithPending` rather than building summaries themselves — two paths
   growing separate copies of that is what broke the dashboard once already.
5. **The permission path is untouchable.** Nothing in this design may auto-approve,
   pre-approve, or hide a tool call. A tile for a parked session shows the same
   full-input approve/deny card as the dashboard.

## Architecture

**One process. No HTTP, no localhost.** The session supervisor runs inside
Electron main; the renderer reaches it over IPC.

```
Electron main (Node, ESM bundle)
├── Backend        Supervisor + repositories + SQLite, in-process
├── PtyManager     Map<sessionId, LiveShell>  (node-pty, ConPTY)
├── app:// handler serves the static UI export from disk
└── BrowserWindow  contextIsolation on, nodeIntegration off
```

The browser build still exists and still speaks HTTP to `server/`. `api.ts` and
both stream hooks choose their transport from whether the Electron bridge is
present, so one UI serves both without a fork.

### Why not three processes

The first attempt spawned the backend and a Next server as children. Running it
killed that design in three steps, each worth recording:

- `process.execPath` inside Electron is `electron.exe`, not node, so the backend
  launched as a second Electron app and silently served nothing.
- Electron 33 bundles Node 20, which rejects `--experimental-strip-types`. The
  backend runs TypeScript directly, so Electron could not start it at all.
- The server's imports carry explicit `.ts` extensions, which `tsc` only accepts
  under `noEmit` — so compiling it to plain JS was not the quick fix either.

esbuild bundles the server source into main and resolves all three.

### The UI is a static export served over `app://`

`output: 'export'`, loaded from disk. `file://` cannot resolve the absolute asset
paths an export emits (`/_next/...`), so a custom privileged scheme gives them a
real origin and the app behaves like the browser build it was tested as.

A static export cannot enumerate session ids, so the session screen takes its id
from a query parameter: `/session?id=…` rather than `/sessions/[id]`.

### Errors cross IPC as an envelope, not a throw

IPC serializes only `Error.message`, and the UI branches on `status === 409`
("already resolved", "already ended") to keep those calm rather than alarming.
Main therefore returns `{ok:false, status, message}` and maps its error messages
onto the same statuses the HTTP routes return.

### The database

`app.getPath('userData')/grid-agent.db`. The development database at
`server/grid-agent.db` is not migrated; the README notes how to copy it across.

## PTY manager

Lives in main. One entry per session:

```ts
interface LiveShell {
  sessionId: string;
  pty: IPty;
  cwd: string;
  scrollback: RingBuffer;      // bounded, ~200KB
  state: 'live' | 'exited';
  sessionEnded: boolean;
}
```

**Spawn** happens when a session starts, with `cwd` taken from the session row in
the database — never from the renderer. The shell is resolved from `SHELL` /
`COMSPEC`, defaulting to `powershell.exe` on Windows.

**The scrollback ring is not optional.** A tile remounts on navigation, on window
resize, and twice on mount under React StrictMode. Without replayable history,
every remount presents an empty pane and looks exactly like a dead shell.

**Lifetime has three end states, not one**, because shells outlive their sessions:

| State | What the tile shows |
|---|---|
| session ended, shell live | Tile stays. This is the moment `git diff` matters most. |
| shell exited (operator typed `exit`) | "shell exited" plus a restart control. |
| closed (operator dismissed the tile) | PTY killed, entry removed. |

**A cap of 12 live PTYs**, reaping ended-session shells oldest-first with a visible
notice. A day of supervising agents otherwise accumulates dozens of idle
`powershell.exe` processes that nothing ever closes.

## IPC contract

Preload exposes exactly one object through `contextBridge`:

```ts
window.gridAgent = {
  pty: {
    create(sessionId: string): Promise<void>;
    write(sessionId: string, data: string): void;
    resize(sessionId: string, cols: number, rows: number): void;
    kill(sessionId: string): void;
    onData(sessionId: string, cb: (chunk: string) => void): () => void;
    onExit(sessionId: string, cb: (code: number) => void): () => void;
    list(): Promise<Array<{ sessionId: string; state: 'live' | 'exited' }>>;
  },
  data: {
    // Replaces the HTTP API inside the desktop app. One channel, a closed set of
    // operation names, so adding a channel is a deliberate act rather than a side
    // effect of adding a feature.
    call(op: DataOp, ...args): Promise<{ok: true, value} | {ok: false, status, message}>;
    onSummary(cb): () => void;              // replaces the dashboard SSE stream
    onSessionEvent(sessionId, cb): () => void; // replaces the per-session stream
  },
  app: {
    pickFolder(): Promise<string | null>;
    openInOS(cwd: string): Promise<void>;
  },
};
```

**Note what is absent: the renderer never names a program, a shell, or a
directory.** It names a *session*, and main resolves the working directory from
the database. A contract that accepted `{command, cwd}` would convert any
UI-level injection into arbitrary process spawning; this one limits a compromised
renderer to typing into a shell it could already type into.

Main validates every call: the `sessionId` must exist in the database, and
`create` is refused for a session whose directory no longer exists.

The rest of the boundary is about never loading anything we did not write — a
strict CSP, `setWindowOpenHandler` denying all popups, and navigation restricted
to the local origin.

## The tiled grid

A new `/grid` route in the existing Next application, which Electron opens by
default and the browser can also reach.

Tiles are driven by `useDashboardStream` — the summaries the dashboard already
consumes. The grid auto-fits 1, 2, 4 or 6 panes by session count; there is no
manual splitting or dragging. Each tile is:

```
┌─ ● test-fixer · ~/proj/api ──────────── [⌄] [✕] ─┐
│ ▸ Bash: npm test                                  │  ← agent activity strip
├───────────────────────────────────────────────────┤
│ $ git status                                      │
│ M src/auth/token.ts                               │  ← xterm.js, real shell
│ $ ▋                                               │
└───────────────────────────────────────────────────┘
```

**A parked session renders its approve/deny inline in the tile**, reusing
`PermissionCard` with the full tool input visible. The grid must never be a screen
where the permission feature quietly disappears — that is the product's reason to
exist, and a tiled layout is precisely where it would be tempting to shrink it to
a badge.

Ordering matches the dashboard's: needs-attention first, then running, then idle.
Focus follows click, with a keyboard shortcut to cycle tiles.

**Browser degradation.** `window.gridAgent` is undefined outside Electron, so the grid
renders activity strips with a short note instead of terminals, and the rest of
the web UI is unaffected.

## Error handling

- A child process that exits unexpectedly is reported in the window with its
  captured stderr, and the app offers a restart of that child rather than dying.
- A PTY that dies leaves its tile in the `exited` state with a restart control;
  it never silently vanishes.
- IPC calls for an unknown session are rejected, logged, and surfaced in the tile.
- A session whose directory has been deleted since it ran gets no shell and an
  explanatory tile, not a crash.

## Testing

- **`PtyManager` takes its spawn function by injection**, exactly as the backend's
  supervisor takes `QueryFn`. The entire manager — spawn, scrollback, the three
  end states, the cap and its reaping order — is tested against a fake PTY with no
  real processes.
- IPC handlers are tested by calling them directly with a stub manager, including
  the rejection paths for unknown sessions and missing directories.
- The grid page is tested in vitest against a stubbed `window.gridAgent`, including
  the browser-degradation path where it is undefined.
- One **manual** smoke test spawns a real shell, echoes, and asserts the output —
  kept out of the default run, like the backend's live smoke test.

## Packaging

`electron-builder` producing an NSIS installer for Windows, with
`@electron/rebuild` rebuilding `node-pty` against Electron's ABI. The backend and
web builds are bundled as resources and spawned with Electron's own Node runtime.

## Deliberate deferrals

- **Static-exporting the UI** to drop the Next child process. Requires changing
  `/sessions/[id]` away from a dynamic route; worth doing once the grid is proven,
  not before.
- **Moving the backend in-process.** Saves a process but lets an unhandled throw
  in the session supervisor take down the window, and adds `better-sqlite3` to the
  native-rebuild burden.
- **macOS and Linux packaging.** The design is portable — shell resolution already
  reads `SHELL` — but only Windows is built and tested.
