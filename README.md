# Grizord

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

Each session gets a real shell in its own working directory, tiled so several
agents can be supervised at once. A shell **outlives its session** so you can
inspect the work (`git diff`, run the tests yourself) after the agent stops;
close the tile to kill it. Up to 12 shells stay open, and ended-session shells
are reaped oldest-first beyond that.

The browser build still works and still uses HTTP — `api.ts` and both stream
hooks pick their transport from whether the Electron bridge is present:

```bash
npm run dev:server && npm run dev:web    # browser, no terminals
```

### Connections

The **Connection** tab holds saved SSH connections. Each one stores a name, a
username, a host, a port and a password; clicking it opens a remote shell in the
same grid as local terminals, with the same big mode.

Passwords are encrypted with Windows DPAPI (Electron's `safeStorage`) before
they reach `grizord.db`, and are unsealed only inside the main process — never
written back to disk, logged, or sent to the renderer, which sends a
connection id and nothing else. The plaintext does outlive the connect
attempt itself, though: `ssh2`'s `Client` keeps the config object it was
given, password included, for as long as that client is open, and Grizord holds
the client open for the life of the remote shell so closing its tile can end
it. That is inherent to the `ssh2` library, not something worth working
around — the password still never leaves main's process memory.

A connection is kept alive for you. Grizord asks the server for a sign of life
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

## Build a Windows installer

```bash
npm run pack
```

Run it from the repo root. It switches the native binary to the Electron ABI,
builds the UI and the main bundle, then runs electron-builder.

Two outputs land in `desktop/release/`:

- **`Grizord Setup <version>.exe`** — the installer  (NSIS): choose the install
  directory, get a desktop shortcut.
- **`win-unpacked/Grizord.exe`** — the same app, unpacked. Runs directly with no
  install, and is handy for checking a build before shipping it.

The app stores its database in `%APPDATA%/Grizord`, separate from the development
one under `server/`.

Two things the packaging depends on, both easy to break:

- **`npmRebuild` is off.** `node-pty` loads under Electron's ABI as shipped, and
  `better-sqlite3` is swapped to the Electron binary by `scripts/abi.mjs` before
  packaging. Letting electron-builder rebuild from source fails — winpty's build
  script needs a toolchain that is not here — and is unnecessary.
- **`@grizord/shared` is a devDependency, not a dependency.** It is types-only and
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

- Design: `docs/superpowers/specs/2026-09-17-grizord-agent-monitoring-design.md`
- Backend plan: `docs/superpowers/plans/2026-09-17-grizord-backend-control-plane.md`
- UI plan: `docs/superpowers/plans/2026-09-17-grizord-web-ui.md`
