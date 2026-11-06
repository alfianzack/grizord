# Grid Agent — Project workspace layout

Rework the desktop window from a row of top-level tabs (Agent / Connection /
Terminal / Editor) into a VS Code Agents-style layout: a sidebar of projects
with their chats, and a per-project top bar of Chat / Editor / Terminal.
Every current feature stays; it moves into the new layout.

## Intent

The operator works per project. Today a project's pieces are scattered across
unrelated top-level tabs — the agent terminal in one, its editor in another, a
shell in a third — and nothing ties them to the folder they share. The new
layout makes the project the unit: pick it in the sidebar and everything in
the main area is about that folder.

The model is the VS Code Agents window (operator's screenshot: sidebar of
chats, a centred "start" box with folder and agent pickers above it).

Decided with the operator (2026-10-16):

- **Sidebar lists projects** (folders). Each project shows its chats under it.
- **A chat is an agent CLI running in a terminal in the project's folder** —
  not Grid Agent's SDK chat view. The CLI's own prompts and permissions happen in
  the terminal.
- **Agent picker on the new-chat screen.** Only **Claude** (`claude` CLI) now;
  Codex, Cursor, Copilot CLIs are expected later, so the picker is a list from
  day one.
- **Top bar per project: Chat / Editor / Terminal.** Editor is the existing
  Monaco editor on the project folder; Terminal is plain shells in that folder.
- **Chats do not survive quitting.** Projects do.
- **Connections behave as today**: clicking one opens its remote shell in the
  main area, same grid and big mode. A connection is not a project — no chat
  or editor on the remote.
- New-chat screen layout: mockup **B** (`.superpowers/brainstorm/…/layout.html`).

## Goals

- Sidebar: Projects (with chats), Connections, link to the SDK Agents view.
- New-chat screen with project + agent pickers and a Start button.
- Several concurrent chats per project, switchable from the sidebar.
- Per-project Editor and Terminal, kept mounted across switches (same reason
  as today: xterm buffers and unsaved Monaco models must not be torn down).
- Agents are an extensible, main-side table.

## Non-goals

- Resuming chats across restarts (`claude --resume`). Explicitly not wanted.
- Remote projects (chat/editor over SSH).
- Driving the CLI from Grid Agent (sending prompts, parsing its output).
- Adding Codex/Cursor/Copilot now — only the slot for them.

## Anti-goals

- **The renderer must never send a command line to main.** It sends
  "start agent `<agentId>` in project `<projectId>`". Main maps `agentId` to a
  fixed program and `projectId` to a stored path. This keeps the rule in
  `pty-manager.ts` (no `{command, cwd}` contract) intact.
- Losing a feature that exists today: SDK agent sessions with permission
  approvals, terminals, SSH connections, the editor, theme and scheme pickers,
  Ctrl+N / Ctrl+T shortcuts, the 24-shell cap, unsaved-file guard on close.
- Unmounting a live terminal or editor on switch (re-introduces the black-tile
  replay bug documented in `page.tsx`).

## Layout

```
┌ Sidebar ──────────────┬ grid-agent   [Chat 1] [Editor] [Terminal] ─────────┐
│ PROJECTS  + Open folder│                                                │
│ ▾ grid-agent              │   (active tab content)                         │
│    ● Claude · Chat 1   │                                                │
│    ● Claude · Chat 2   │                                                │
│    + New chat          │                                                │
│ ▸ dxnspa_yii2          │                                                │
│                        │                                                │
│ CONNECTIONS  +         │                                                │
│   prod-server          │                                                │
│ Agents (SDK) ›         │                                                │
└────────────────────────┴────────────────────────────────────────────────┘
```

- **Projects.** "Open folder" uses main's folder dialog (as the editor does
  now). Clicking a project expands it and shows its last-used tab. Right-click
  → Remove from sidebar (does not touch the folder on disk; refuses or confirms
  if the project has live chats/shells or unsaved files).
- **Chats** listed under their project as `<Agent> · Chat N`, with a dot:
  running vs. exited. Click → main area shows it; the top bar's first tab
  becomes that chat's name. ✕ on hover kills it.
- **New chat** → screen B: project pill, agent pill (dropdown), short text
  "Opens the claude CLI in <path>", Start. Start spawns the agent and the new
  chat replaces the new-chat screen and appears in the sidebar.
- **Editor tab**: existing `EditorTab` with the project's root id. One per
  project.
- **Terminal tab**: existing `TerminalsTab` grid, every new shell opens in the
  project folder (no folder prompt).
- **Connections**: behaves exactly as today, just with the saved list moved
  into the sidebar. Clicking a saved connection **opens a new remote shell**
  (same as clicking it in today's Connection tab, password prompt included)
  and shows the single shared grid of **all** open remote panes in the main
  area; the top bar reads "Connections". No per-connection views, so
  `ConnectionsTab`'s grid and pane-matching logic are reused as they are.
  `+` adds a connection (existing `ConnectionForm`); edit / delete move to a
  right-click menu on the sidebar row. *My call, from "like it does today".*
- **Home** (top of the sidebar, above Projects): a fixed entry with only a
  Terminal view — scratch shells in the home folder, as today's Terminal tab.
  Main keeps the existing `createTerminal` for it. Ctrl+N with Home,
  Connections or Agents selected (or no projects at all) opens a Home shell.
  Leftover unclaimed shells are adopted here too. *My call — scratch shells
  are an existing feature, so they stay.*
- **Renaming**: double-click a chat in the sidebar to rename it (as tab
  titles can be renamed today); the name lives in the workspace state.
  Projects are named after their folder and are not renameable in v1.
  *My call.*
- **Agents (SDK)**: shows the existing `AgentsTab` / dashboard and the
  "new agent session" link in the main area. *Builder's note — this placement
  was my call (shown in the mockup, not objected to).*
- **Theme / scheme pickers**: bottom of the sidebar. *My call.*

## Main process

- **Projects** persist in `grid-agent.db`. Reuse `editor_root` for the folder →
  id mapping (so the Editor gets its root id for free) and add a `project`
  table (`root_id`, `position`, `added_at`) for what the sidebar lists.
  *My call; the builder may fold it differently as long as the renderer only
  ever holds ids.*
- **Agents table** in main, e.g. `{ id: 'claude', label: 'Claude', program: 'claude' }`.
  Exposed to the renderer as `{ id, label, installed }` only. `installed` is a
  lookup on PATH at list time; an uninstalled agent shows disabled with
  "not found on PATH".
- **New IPC**: `projects:list/add/remove`, `agents:list`,
  `chat:start(projectId, agentId) → { chatId }`, and
  `pty:createTerminal` gains a project-scoped variant
  (`createProjectTerminal(projectId)`) that resolves the cwd from the id.
- **How the agent runs** is the builder's call. Recommended: spawn the normal
  shell in the project folder and write the agent's program name into it, so
  when the CLI exits the operator is left at a prompt in that folder rather
  than a dead tile. Either way, chats are ordinary shells to `PtyManager` and
  count against the 24-shell cap; the reaper must not reap a running chat.
- Chats are killed with the app, like other shells. No persistence.

## Renderer state

- Replace the `tabs.ts` model with a workspace model: `selected` (project +
  view, connection, or agents), per-project `{ activeView, chats[], terminalIds[] }`,
  last-used view per project. Layout UI state stays in localStorage
  (`grid-agent.workspace.v1`); projects themselves come from main.
- **Migration from `grid-agent.tabs.v2`**: each Editor tab's root becomes a
  project; everything else in the old layout is dropped (its shells are gone
  after a restart anyway). Leave the old key in place, as v1 → v2 did.
- Live-shell reconciliation (`reconcileTerminals`) still applies: any shell
  main holds that no project claims is adopted somewhere visible, otherwise it
  occupies the cap invisibly. Unclaimed local shells → Home's Terminal view.
  *My call.*
- Unsaved-file guard: unchanged; keyed per project instead of per tab.
- Shortcuts: Ctrl+N = new terminal in the current project's Terminal tab
  (Home shell when no project is selected); Ctrl+T = new-chat screen for the
  current project. *My call.*

## Browser build

No terminals or editor exist there. The sidebar shows only Agents (SDK); the
main area is today's dashboard. Projects/Connections sections are hidden.

## Left to the builder

- Visual styling details (match the existing theme tokens; dark like the mockup).
- Exact component split (`Sidebar`, `ProjectView`, `NewChatScreen`, …).
- Whether "running vs exited" for a chat comes from the shell's exit event or
  from the agent process — exit event is enough for v1.
- A "waiting for you" dot (orange in the mockup) is **not** required in v1;
  detecting it from CLI output is fragile.
