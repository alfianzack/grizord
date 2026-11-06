# Grid Agent

A local control room for Claude Agent SDK sessions. Start agent sessions, watch
what they are doing right now across a dashboard, and approve or deny each tool
call before it runs.

## Requirements

- Node 24+ and npm 11+
- Claude credentials on this machine (`ANTHROPIC_API_KEY`, or `ant auth login`)

## Install

```bash
npm install
```

## Run

```bash
npm run dev:server   # API + session supervisor on http://localhost:8787
npm run dev:web      # UI on http://localhost:3000
```

Open http://localhost:3000, create an agent, and launch a session.

Launching a session spawns a real Claude agent under your credentials and
consumes API credit for every turn it takes, so only launch one when you
actually mean to run it.

## Test

```bash
npm test                              # both workspaces
npm run smoke --workspace server      # drives a REAL Claude session; spends credit
```

## Desktop app

The desktop app runs everything in one process: the session supervisor lives
inside Electron main and the UI talks to it over IPC. There is no HTTP server
and no localhost port.

```bash
npm run desktop     # builds the UI + main bundle, selects the Electron ABI, launches
```

The window is a sidebar plus a work area, like VS Code's Agents view. The
sidebar has four parts:

- **Home** — scratch shells that start in your home folder, for things that
  belong to no project.
- **Projects** — **Open folder** adds one. Each project lists its chats
  ("Claude · Chat N"; double-click to rename, ✕ to close) and a **+ New chat**
  button. Right-click a project → **Remove from sidebar** forgets it; it never
  touches the folder on disk.
- **Connections** — saved SSH connections (see below). Click one to open a
  remote shell.
- **Agents (SDK)** — the original dashboard of Agent SDK sessions and their
  permission approvals, unchanged.

A **chat** is the `claude` CLI started in a shell in the project folder. When
`claude` exits you are left at a prompt in that same folder, so you can inspect
the work (`git diff`, run the tests yourself) — close the chat to kill the shell.
Chats are not saved: they are gone when you quit. Projects are kept in
`grid-agent.db`. The new-chat screen has an agent picker; only Claude exists today,
and it is greyed out with "not found on PATH" if `claude` isn't installed.
Starting a chat runs `claude` under your own credentials, so it spends credit
exactly as if you had typed it yourself.

Each project has a top bar with **Chat**, **Editor** and **Terminal** views of
that folder. **Ctrl+T** opens the new-chat screen for the current project; **Ctrl+N**
opens a new terminal in the current project (or in Home when there is none).

Every chat and terminal is a real shell, tiled so several can be supervised at
once. Up to 24 shells stay open at once — chats, local terminals and remote
Connection panes share that one pool — and ended-session shells are reaped
oldest-first beyond that.

The browser build still works and still uses HTTP — `api.ts` and both stream
hooks pick their transport from whether the Electron bridge is present:

```bash
npm run dev:server && npm run dev:web    # browser, no terminals
```

### Connections

The **Connections** section of the sidebar holds saved SSH connections. Each one
stores a name, a username, a host, a port and a password; clicking it opens a
new remote shell in the same grid as local terminals, with the same big mode.
Hover a connection (or right-click it) for ✎ edit and ✕ delete.

Passwords are encrypted with Windows DPAPI (Electron's `safeStorage`) before
they reach `grid-agent.db`, and are unsealed only inside the main process — never
written back to disk, logged, or sent to the renderer, which sends a
connection id and nothing else. The plaintext does outlive the connect
attempt itself, though: `ssh2`'s `Client` keeps the config object it was
given, password included, for as long as that client is open, and Grid Agent holds
the client open for the life of the remote shell so closing its tile can end
it. That is inherent to the `ssh2` library, not something worth working
around — the password still never leaves main's process memory.

A connection is kept alive for you. Grid Agent asks the server for a sign of life
every 30 seconds, so a session you leave sitting is not closed by an idle timer
on the server or on a firewall in between — there is no need for the usual
trick of leaving `top` running in a spare shell. The same setting is how a
connection that has genuinely died gets noticed: after about 90 seconds of
silence the pane goes dead and offers **Reconnect**, rather than looking fine
and doing nothing. Note this reaches the connection, not the login — a server
that logs you out on its own (bash's `TMOUT`, or `sshd`'s `ClientAliveInterval`)
is a different mechanism that no client keepalive prevents.

Host keys are trusted on first use: the first connection to a host shows its
fingerprint and asks. If a fingerprint later changes, the connection is refused
rather than prompted — that is the case where continuing would hand your
password to whoever is in the middle. If you genuinely rebuilt the server,
delete the connection and add it again.

### Editor

A project's **Editor** view is a VS Code-style editor over its folder (Monaco, bundled — it
works offline). The explorer on the left creates, renames and deletes files;
deletes go to the Recycle Bin. Open files sit in a strip above the editor, with
● marking unsaved ones. **Ctrl+S** saves, **Ctrl+P** finds a file by name,
**Ctrl+F** searches the open file.

There is no file watcher. If an agent — or anything else — changed a file after
you opened it, saving does not overwrite it: you get a banner to reload the
disk version or overwrite it anyway. The explorer's ⟳ re-reads the folder.

The renderer never sends main a path: the folder is chosen in main's own dialog
and stored in `grid-agent.db` (`editor_root`), and every path after that is
relative to it and refused if it leaves the folder, symlinks included. Files over
5 MB and binary files are not opened; they get an "open with the system app"
button instead. Unsaved edits survive switching views. Removing a project or
quitting the app with unsaved files asks first.

## Build a Windows installer

```bash
npm run pack
```

Run it from the repo root. It switches the native binary to the Electron ABI,
builds the UI and the main bundle, then runs electron-builder.

Two outputs land in `desktop/release/`:

- **`Grid Agent Setup <version>.exe`** — the installer  (NSIS): choose the install
  directory, get a desktop shortcut.
- **`win-unpacked/Grid Agent.exe`** — the same app, unpacked. Runs directly with no
  install, and is handy for checking a build before shipping it.

The app stores its database in `%APPDATA%/Grid Agent`, separate from the development
one under `server/`.

Two things the packaging depends on, both easy to break:

- **`npmRebuild` is off.** `node-pty` loads under Electron's ABI as shipped, and
  `better-sqlite3` is swapped to the Electron binary by `scripts/abi.mjs` before
  packaging. Letting electron-builder rebuild from source fails — winpty's build
  script needs a toolchain that is not here — and is unnecessary.
- **`@grid-agent/shared` is a devDependency, not a dependency.** It is types-only and
  erased at build time; as a workspace link outside `desktop/` it cannot be
  packaged, and listing it as a runtime dependency breaks the build.

After packaging, `scripts/abi.mjs` has left the Node binary swapped out. Run
`npm test` (which switches it back) before expecting the suites to pass.

## Native modules

`better-sqlite3` is a native module, and Node 24 and Electron 33 need different
ABIs (137 and 130). One `node_modules` cannot hold both, so both binaries live
in `.abi/` and the scripts select the right one — `npm test` picks Node,
`npm run desktop` picks Electron. If `.abi/` is missing (a fresh clone; it is
git-ignored), rebuild them:

```bash
cp node_modules/better-sqlite3/build/Release/better_sqlite3.node .abi/better_sqlite3.node.node
cd node_modules/better-sqlite3 && npx prebuild-install --runtime=electron --target=33.4.11 --arch=x64
cd ../.. && cp node_modules/better-sqlite3/build/Release/better_sqlite3.node .abi/better_sqlite3.electron.node
```

`node-pty` needs no rebuild — it loads under both runtimes as shipped.

## How it works

`server/` owns every session. Each one holds an open `query()` from the Claude
Agent SDK, fed by a push queue that stays open for the session's life, and a map
of parked tool-permission requests keyed by request id. Events are normalized
into a small internal type, written to SQLite, and pushed to the browser over
SSE. `web/` is a pure client of that API.

## The one rule

Sessions run with `settingSources: []`, no `allowedTools`, and only the
`default` or `plan` permission modes. Every one of those exists to guarantee
that tool calls reach **you** instead of being auto-approved. Changing any of
them silently disables the approval prompts — the feature this tool exists for.
CLAUDE.md files are not loaded, which is the accepted cost of that isolation.

## Verify the permission flow

This is the one check that needs a live agent, and it costs credit:

1. `npm run dev:server` and `npm run dev:web`, then open http://localhost:3000
2. Create an agent on /agents with permission mode `default` and a real working directory
3. Launch a session with a prompt like: `List the files in this directory using ls, then stop.`
4. The dashboard card should show an approve/deny prompt with the full command visible
5. Approve it — the card clears and the tool result appears in the session transcript

If step 4 shows no card, permission gating is not working. Check that
`settingSources: []` is still set in `server/src/live-session.ts` and that the
agent's permission mode is `default` or `plan`.

## Docs

- Design: `docs/superpowers/specs/2026-09-17-grid-agent-agent-monitoring-design.md`
- Backend plan: `docs/superpowers/plans/2026-09-17-grid-agent-backend-control-plane.md`
- UI plan: `docs/superpowers/plans/2026-09-17-grid-agent-web-ui.md`
