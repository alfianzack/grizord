# Rowan Desktop — a shell per session, tiled

**Date:** 2026-09-17
**Status:** Approved design, ready for implementation planning
**Builds on:** `2026-09-17-rowan-agent-monitoring-design.md` (backend + web UI, both shipped)

## Purpose

Rowan today is two servers and a browser tab. This turns it into a desktop
application whose main screen is a **tiled grid of live sessions, each with a real
shell open in that session's folder**.

The shell is the point. Watching an agent edit files is useful; being able to run
`git diff`, `npm test` or `git checkout .` *in that same directory, while the
agent is still working*, without leaving the window or hunting for the right
terminal, is what makes supervising several agents practical.

## Scope

**In scope**

- An Electron application that launches the backend and the web UI itself, so
  running Rowan is one double-click rather than two terminals.
- A real PTY per session, in that session's working directory, that the operator
  can type into.
- A tiled grid showing several sessions at once, each tile carrying its agent's
  activity, its shell, and — when parked — its approve/deny controls.
- Shells that outlive their session, so the work can be inspected after the agent
  stops.

**Out of scope**

- Replacing the existing web UI. It keeps working in a browser, without terminals.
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
3. **Native modules must be rebuilt against Electron's ABI** (`@electron/rebuild`),
   not Node's. `node-pty` always; `better-sqlite3` too if the backend is ever
   moved in-process (it is not, in this design).
4. **The backend is not modified.** It already reads `PORT` and `ROWAN_DB` from
   the environment (`server/src/main.ts:8,23`), which is exactly what the desktop
   app needs to inject. Any change that requires editing the backend should be
   treated as a signal the design has drifted.
5. **The permission path is untouchable.** Nothing in this design may auto-approve,
   pre-approve, or hide a tool call. A tile for a parked session shows the same
   full-input approve/deny card as the dashboard.

## Architecture

```
Electron main (Node)
├── spawns   server/   Hono + Agent SDK + SQLite      → port A
├── spawns   web/      next start (production)         → port B
├── owns     PtyManager   Map<sessionId, LiveShell>    (node-pty / ConPTY)
└── creates  BrowserWindow → http://localhost:<B>/grid
             renderer: existing Next UI + terminal grid (xterm.js)
             contextIsolation: true, nodeIntegration: false
```

Three processes is the honest cost of leaving the shipped UI untouched. The
alternative — static-exporting the UI and dropping the Next server — requires
changing `/sessions/[id]` to a query or hash route, and is recorded below as a
deliberate later optimization rather than part of this work.

### Startup is sequenced, not raced

Main spawns the backend, polls `GET /api/agents` until it answers, then spawns
Next, polls `/`, then creates the window. A splash window names the current
stage. A stage that does not come up within 30 seconds surfaces that child's
captured stderr rather than hanging on a white screen.

Loading the window before its dependencies are up produces a failed-fetch flash
on every launch. The browser version gets away with this because the operator
starts the servers and opens the tab when ready; a desktop app has no such excuse.

### Ports are discovered, not assumed

8787 and 3000 are routinely taken on a development machine — by another Rowan, or
by anything else. Main asks the OS for two free ports and passes them to the
children as `PORT`, along with `ROWAN_DB`, and injects the backend's URL into the
renderer as `NEXT_PUBLIC_ROWAN_API`.

Hardcoding the ports risks the desktop app silently attaching to a *different*
Rowan's backend — showing one instance's sessions while typing into another's
folders. Failing to start is better than attaching to the wrong thing.

### Shutdown kills everything

On `window-all-closed` and `before-quit`, main kills every PTY, then both
children, and waits for exit before quitting. Electron does not do this: an
orphaned `next start` and a live agent supervisor holding the SQLite file would
outlive the window, and the next launch would find its ports taken and its
database locked.

### The database moves

A packaged application has no meaningful working directory, so main passes
`ROWAN_DB = <userData>/rowan.db`. The existing development database at
`server/rowan.db` is not migrated; the README gains one line on copying it across
if the operator wants their saved agents.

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
window.rowan = {
  pty: {
    create(sessionId: string): Promise<void>;
    write(sessionId: string, data: string): void;
    resize(sessionId: string, cols: number, rows: number): void;
    kill(sessionId: string): void;
    onData(sessionId: string, cb: (chunk: string) => void): () => void;
    onExit(sessionId: string, cb: (code: number) => void): () => void;
    list(): Promise<Array<{ sessionId: string; state: 'live' | 'exited' }>>;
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

**Browser degradation.** `window.rowan` is undefined outside Electron, so the grid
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
- The grid page is tested in vitest against a stubbed `window.rowan`, including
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
