# Grid Agent SSH Connections — Design

**Date:** 2026-09-17
**Status:** approved, ready for planning
**Depends on:** the desktop shell (tabs, `PtyManager`, IPC bridge) as built through commit `bc71612`

## Goal

Give Grid Agent a third kind of tab that holds **saved SSH connections**. You store a
connection once — name, username, host, port, password — and from then on one
click opens a remote shell in the same terminal grid the local shells use.

## Why this shape

Three facts about the existing code decide most of the design:

1. `PtyManager` hides a shell behind `PtyLike` (`onData` / `onExit` / `write` /
   `resize` / `kill`). An SSH channel satisfies that interface, so remote shells
   reuse the existing registry, the 12-shell cap, the scrollback ring, the
   subscription plumbing and the xterm pane without any of them learning what
   SSH is.
2. The renderer never names a directory or a program — main resolves them. SSH
   extends that rule rather than bending it: the renderer sends a **connection
   id**, and main owns the host, the user and the secret.
3. Tab layout lives in `localStorage` because it is disposable per-machine UI
   state. Connections are neither disposable nor UI state, so they go in
   `grid-agent.db` beside sessions and agents.

## Decisions taken

| Question | Decision |
|---|---|
| Password at rest | Encrypted by Electron `safeStorage` (Windows DPAPI), stored as a BLOB |
| Transport | `ssh2` (npm), pure-JS; its only native dependency (`cpu-features`) is optional |
| Auth methods | Password only. Private keys are out of scope for this spec |
| Host keys | Trust on first use: prompt once, store the fingerprint, refuse on change |
| Where remote panes appear | Inside the Connection tab, in the same grid as local terminals |

`ssh2` was chosen over spawning `ssh.exe` for one reason: `ssh.exe` reads its
password from its own console, so a saved password could only ever be something
you copy and paste. `ssh2` authenticates programmatically, which is what "saved
connection" has to mean to be worth building.

## Global constraints

These are not negotiable and every task inherits them:

- **A plaintext password is never written to disk.** It exists in main's memory
  for the duration of a connect and nowhere else.
- **A password never crosses IPC to the renderer** — not in a list response, not
  masked, not on the edit form. `Connection` as the renderer sees it has a
  `hasPassword: boolean` and no secret field.
- **If `safeStorage` reports encryption unavailable, saving a password fails**
  with a clear message. There is no plaintext fallback.
- The renderer identifies a connection by **id only**. It never sends a host,
  a username, a port or a command to be executed.
- Nothing under `~/.claude/` is read or written.
- The agent permission path is untouched: no change to `settingSources`,
  `allowedTools`, or the permission modes.
- Existing tab layouts, terminals and sessions survive the upgrade.

## 1. Tab model

`TabKind` becomes `'terminals' | 'agents' | 'connections'`.

The default layout is three tabs:

| Title | Kind | `promptForCwd` | Behaviour |
|---|---|---|---|
| Agent | `terminals` | `true` | Opening a terminal asks for a folder |
| Connection | `connections` | `false` | The SSH manager |
| Terminal | `terminals` | `false` | Opens in the home directory |

`+` adds a **terminals** tab titled `Terminal`, then `Terminal 2`, `Terminal 3`.
A `connections` tab is created only by the default layout and by migration;
there is exactly one. Closing it is allowed — the existing rule that the last
remaining tab cannot be closed still applies, and nothing else depends on it.

### Migration

The storage key moves from `grid-agent.tabs.v1` to `grid-agent.tabs.v2`. On first load
under v2:

1. If `grid-agent.tabs.v2` exists, use it.
2. Otherwise read `grid-agent.tabs.v1`. If it parses as a valid v1 state:
   - keep every tab, its title, its `terminalIds` and the active tab;
   - rename any `terminals` tab whose title is an old auto-assigned connection
     name (`Connection`, or `Connection <n>`) to `Terminal` / `Terminal <n>` —
     those names were machine-assigned and the word now means something else.
     A title the operator typed themselves is never touched;
   - insert a `connections` tab titled `Connection` after the first tab;
   - write the result to v2.
3. Otherwise return the fresh three-tab default.

v1 is left in place, not deleted: a downgrade should not lose the layout.

## 2. Storage

A new table, created by `desktop/src/db/connections.ts` with
`CREATE TABLE IF NOT EXISTS` when the module is first used. It lives in the
desktop workspace, not the server's `schema.sql`, because the server — which
also runs standalone over HTTP — has no business knowing about SSH.

```sql
CREATE TABLE IF NOT EXISTS connection (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  username        TEXT NOT NULL,
  host            TEXT NOT NULL,
  port            INTEGER NOT NULL,
  -- safeStorage ciphertext, or NULL when no password is saved.
  password_sealed BLOB,
  -- SHA256:... of the accepted host key; NULL until the first connect.
  host_key_fp     TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
```

### Types (`shared/src/types.ts`)

```ts
/** A saved connection as the renderer sees it. The password is never here. */
export interface Connection {
  id: string;
  name: string;
  username: string;
  host: string;
  port: number;
  /** Whether a password is stored. The password itself never leaves main. */
  hasPassword: boolean;
  /** The trusted host key fingerprint, or null before the first connect. */
  hostKeyFp: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionInput {
  name: string;
  username: string;
  host: string;
  port: number;
  /**
   * On create: the password to seal, or omitted for none.
   * On update: omitted keeps the stored password; '' clears it; a string
   * replaces it. There is no way to read the current one back.
   */
  password?: string;
}
```

### Secrets (`desktop/src/secrets.ts`)

```ts
export interface Secrets {
  available(): boolean;
  seal(plain: string): Buffer;
  open(sealed: Buffer): string;
}
```

`electronSecrets(safeStorage)` adapts Electron's API to it. The interface exists
so `connections.ts` is testable against a fake sealer with no Electron present —
and so a test can assert that the plaintext never appears in the database file.

`open()` throwing is expected and survivable: a database copied from another
Windows account cannot be decrypted. That surfaces as "this password can't be
read on this machine — re-enter it", not as a crash.

## 3. Transport (`desktop/src/ssh.ts`)

```ts
export interface SshTarget {
  host: string;
  port: number;
  username: string;
  password: string;
  /** The fingerprint previously trusted, or null on the first connect. */
  knownFp: string | null;
  cols: number;
  rows: number;
}

export interface SshDeps {
  /** Asks the operator to trust a fingerprint seen for the first time. */
  trustHostKey(fp: string, host: string): Promise<boolean>;
  /** Called once with the accepted fingerprint so it can be persisted. */
  rememberHostKey(fp: string): void;
}

/** Resolves once the remote shell is open; rejects with a readable message. */
export function connectSsh(t: SshTarget, deps: SshDeps): Promise<PtyLike>;
```

Host key handling, in `ssh2`'s `hostVerifier`:

- fingerprint is `SHA256:` + base64 of the SHA-256 of the key blob, matching what
  OpenSSH prints;
- `knownFp === null` → call `trustHostKey`. On `true`, `rememberHostKey(fp)` and
  accept; on `false`, reject with `host key not trusted`;
- `knownFp !== fp` → reject with `host key changed for <host> — refusing to
  connect`. This is not overridable from the UI; it is the case where accepting
  hands your password to whoever is in the middle;
- `knownFp === fp` → accept.

Failures are translated to messages a person can act on: authentication failed,
host not found, connection refused, timed out. The raw `ssh2` error text is not
put in front of the operator.

## 4. Manager changes (`desktop/src/pty-manager.ts`)

An SSH connect is asynchronous; `PtyManager` is synchronous and should stay that
way. So main performs the connect and hands the ready object over:

```ts
/** Throws if the cap is reached and nothing is reapable. Call before connecting. */
ensureRoom(): void;

/** Registers an already-open PtyLike — a remote shell — under an id. */
adopt(id: string, pty: PtyLike, label: string): void;
```

`ensureRoom()` is the existing private `#makeRoom` promoted, so a remote shell
counts against the same 12-shell cap. Main calls it *before* dialing, so the cap
is refused without first opening a connection to somebody's server.

`ShellInfo` gains `label: string` — for a local shell the directory, for a
remote one `user@host:port`. The UI prefers `label` for the tile title and keeps
using `cwd` for the subtitle (empty on remote shells).

`restart()` does not apply to an adopted shell: there is no command to re-run.
Adopted shells record no respawn, `restart()` returns without doing anything,
and the UI offers **Reconnect**, which calls `connect(connectionId)` again.

## 5. IPC

Connections are a desktop-only concern, so they do **not** join the `DataOp`
union — that union is shared with the HTTP transport used by the browser build.
They get their own channels:

```
sshList     'grid-agent:ssh:list'      → Connection[]
sshCreate   'grid-agent:ssh:create'    (ConnectionInput) → Connection
sshUpdate   'grid-agent:ssh:update'    (id, ConnectionInput) → Connection
sshDelete   'grid-agent:ssh:delete'    (id) → void
sshConnect  'grid-agent:ssh:connect'   (id, password?) → { terminalId: string; label: string }
```

`preload.ts` exposes them as `window.gridAgent.ssh`. `sshConnect` is the only one
that spawns anything, and it takes an id — never a host, a port or a command.

Its optional second argument is the one place a password crosses IPC, and it
travels in the safe direction: it is what the operator just typed for a
connection that has none saved. Main uses it for that connect and drops it. It
is never sealed, never written, and never sent back. When the argument is
absent, main unseals the stored password; when both are absent the connect
fails with "no password for this connection".

Errors follow the existing envelope: a rejected invoke surfaces in the renderer
as a message string, which the tab renders as an error line.

## 6. UI

**`TerminalGrid.tsx` (new, extracted).** The tiling, big/small mode, Escape
handling and close buttons currently live inside `TerminalsTab`. Both tabs need
them, so the grid moves to its own component taking `items`, `onClose` and an
optional footer control. `TerminalsTab` becomes a thin caller. This is the one
refactor in scope, and it exists because the alternative is duplicating the big
mode logic that was built and reviewed two rounds ago.

**`ConnectionsTab.tsx` (new).** A bar of saved connections above the grid:

- each connection is a chip showing its name and `user@host`; clicking it
  connects, and a spinner sits on the chip until the pane appears;
- `+ New connection` and, per chip, edit and delete (delete confirms by name);
- an error line for a failed connect, replaced on the next attempt;
- when a connection has no saved password, connecting asks for one in a prompt
  and uses it for that session only;
- outside the desktop app the tab renders "Connections are only available in
  the desktop app", matching what `TerminalsTab` already does.

**`ConnectionForm.tsx` (new).** Name, username, host, port (default 22),
password. On edit the password field is empty with the helper text "leave blank
to keep the saved password". Validation: name, username and host non-empty; port
an integer in 1–65535.

**`web/src/lib/connections.ts` (new).** The client-side wrapper and the
validation above, pure and unit-testable.

## 7. Testing

| Area | What is proven |
|---|---|
| `db/connections.ts` | CRUD round-trips; `password_sealed` holds ciphertext and the plaintext appears nowhere in the file; update without a password keeps the old one; update with `''` clears it; delete removes the row |
| `secrets.ts` | The fake-sealer contract; a create with a password is refused when `available()` is false |
| `ssh.ts` | First connect prompts and remembers; a matching fingerprint connects without prompting; a changed fingerprint rejects and does not connect; a declined prompt rejects; each error class maps to its message — all against a fake `ssh2` client |
| `pty-manager.ts` | `adopt` registers a shell that `list`, `onData`, `kill` and the cap treat like any other; `restart` on an adopted shell is inert; `ensureRoom` throws at the cap with nothing reapable |
| `tabs.ts` | The three-tab default; `+` adds `Terminal`; v1 → v2 migration keeps tabs, terminals and the active id; auto-named `Connection` tabs are renamed and hand-typed titles are not; a v2 state is used as-is |
| `ConnectionsTab` / `ConnectionForm` | Chips render; connect calls the bridge with the id and nothing else; a failed connect shows the message; validation rejects a bad port; the non-desktop fallback renders |

The existing 311 tests must stay green.

## Out of scope

- Private key authentication, agent forwarding, jump hosts, port forwarding.
- SFTP or file transfer.
- A Git tab (still its own future sub-project).
- Syncing connections between machines.
