# Grid Agent — Claude Code–style app shell

Date: 2026-11-19 · Branch: `grid-agent-rename` · Status: draft for approval

## Intent

Make the Grid Agent desktop window look and feel like the Claude Code desktop/web
app: a quiet, warm sidebar led by **New chat**, chats grouped by project, a
centred Home screen where you type the task, and the workspace tools (Editor,
Terminal) as a compact toggle rather than a row of tabs. The owner chose this
direction from mockups (option "B", kept in `.superpowers/brainstorm/617-*/`).

The chat itself does not change: it is still the Claude Code CLI running in a
terminal tile. This is about the frame around it, plus one new behaviour: the
first message is typed on Home instead of inside the terminal.

## Goals

1. Sidebar in the Claude Code style:
   - top: logo + "Grid Agent", then a prominent **+ New chat** button;
   - a **Chats / Servers** segmented switch;
   - **Chats** view: "Search chats" box, then chats grouped under their
     project name, live dot per chat, "+ Open folder" at the end of the list;
   - **Servers** view: the saved SSH connections (today's `ConnectionsList`)
     with live dots, their open shells listed under each, "+ Add connection";
   - **nothing pinned at the bottom** — no user/account row, no theme pickers.
2. Top bar of the main area: breadcrumb `project / chat title`, a segmented
   **Chat | Editor | Terminal** toggle, and a **⚙** button at the far right.
3. ⚙ menu (popover): Theme (submenu of themes), Terminal colour scheme
   (today's `SchemePicker`), and **Agents (SDK)** (navigates to the agents view).
4. **Home / New chat screen**: a centred greeting ("What should we work on?"),
   a rounded prompt box (multi-line textarea) with a **folder chip** (project
   picker incl. "Open folder…") and an **agent dropdown** (from
   `listChatAgents`), a send button, and project chips underneath for quick
   folder choice.
5. **Send** starts the agent CLI in the chosen project (as today) and delivers
   the typed text to it as its first message (see "First message" below).
6. A new **"Claude" warm theme** — warm dark neutrals (bg ≈ `#262624`, sidebar ≈
   `#1f1e1d`, panel ≈ `#30302e`, border ≈ `#3a3936`, text ≈ `#e8e6dc`, muted ≈
   `#a3a198`, accent clay ≈ `#d97757`) — becomes the **default** for new
   installs and for anyone who never picked a theme (design call:
  `DEFAULT_THEME_ID` simply changes, so the current single user, who chose
  this look, moves to it; an explicitly saved theme in `grid-agent.theme.v1`
  is still honoured). Rounded corners (8–14px) and softer spacing apply in every theme.

## Non-goals

- No change to how a chat renders (it stays an xterm running the CLI); no
  rendered transcript view.
- No accounts, avatars, or user identity anywhere.
- No chat persistence across app restarts (unchanged: chats are gone on quit).
- No full-text search of chat contents — search filters by chat title only.
- No new features in the browser (non-desktop) build. Design call for its
  layout: same sidebar component with the desktop-only parts hidden — logo, and
  a single "Agents (SDK)" row in place of New chat / switch / chats (an empty
  sidebar would be useless). Its Agents view gets the new top bar, so ⚙ (theme
  and scheme) lives there in both builds.
- No change to Editor, Terminal, ConnectionsPanes or Agents (SDK) internals.

## Anti-goals (failure even if it "works")

- Any text typed in the UI reaching a shell's command line. `chat-agents.ts`
  guarantees only a fixed program name is ever typed into a shell; that rule
  stays.
- Losing a typed task silently (e.g. pasted into a CLI that wasn't ready).
- Unmounting hidden chat/terminal panes or editors on a view switch (see the
  long comment in `web/src/app/page.tsx` — it breaks xterm scrollback and loses
  unsaved edits).
- Breaking existing users' stored workspace (`grid-agent.workspace.v1`) or
  saved theme choice.

## Constraints

- Electron desktop app + Next.js 15 renderer; Tailwind tokens in
  `web/src/app/globals.css`, themes in `web/src/lib/themes.ts` applied at
  runtime by writing CSS variables on `:root`.
- Read localStorage in effects, not render (hydration #418 — see memory notes
  and `ThemeButton.tsx`).
- `startChat` in `desktop/src/workspace-service.ts` validates the project and
  agent before spawning; refusals must still happen before anything spawns.
- IPC goes through `channels.ts` / `preload.ts` / `web/src/lib/bridge.ts`.

## Approaches considered

**Shell restyle** — only one sensible way: rework `Sidebar.tsx`,
`ProjectView.tsx`'s top bar and `NewChatScreen.tsx` in place on top of the
existing `WorkspaceState`. A parallel set of "new shell" components would
duplicate state wiring for no gain.

**Connections placement** (decided by owner):
- A — own section under the chats (one list, servers can get pushed down).
- **B — Chats / Servers switch at the top of the sidebar. Chosen.** Each list
  gets full height; only one visible at a time.
- (Under the ⚙ menu was rejected: connections are used daily.)

**Home box behaviour** (decided by owner):
- **(1) Type the task first; it becomes the CLI's first message. Chosen.**
- (2) Folder/agent picker + Start button only (pure restyle) — rejected as not
  feeling like Claude Code.

**How the first message reaches the CLI** (decided by owner):
- **A — Start `claude` as today, wait until its prompt is ready, then paste the
  task into the CLI and press Enter. Chosen.** Text goes to the CLI's input, not
  the shell's command line; same on PowerShell, cmd and bash.
- B — `claude "task"` typed into the shell: rejected, shell quoting/injection
  differs per shell and reverses a deliberate safety rule.
- C — spawn `claude` directly without a shell, task as argv: rejected, changes
  every chat's lifecycle (tile closes when Claude exits) and Windows `.cmd`
  spawning quirks.

## First message (desktop)

- `startChat(projectId, agentId, firstMessage?)` — optional third argument
  through bridge → preload → channel → `workspace-service` → `PtyManager`.
  All validation stays before spawn. Empty/whitespace `firstMessage` = today's
  behaviour.
- After `createChat` types the program name, `PtyManager` watches that pty's
  output. **Ready is a positive match, never timing alone** (design call): the
  shell's own banner, echo and prompt also arrive after launch and go quiet,
  and pasting then would put the task on the shell's command line — the first
  anti-goal. Ready = Claude Code's input box has been recognised in the output
  (ANSI-stripped; builder picks the marker, e.g. the prompt box's `>` row or
  the "? for shortcuts" hint, kept in one constant per agent in
  `chat-agents.ts`), followed by a short quiet window (~500 ms). Then write the
  text wrapped in **bracketed paste** (`ESC[200~ … ESC[201~`) so newlines don't
  submit early, followed by `\r`.
- **Dialogs** (folder-trust prompt, login, update notices): they never match the
  input-box marker, so nothing is pasted while they show — Enter can never
  answer "Yes, proceed" on the user's behalf. Detection keeps watching, so if
  the user clears the dialog within the timeout, delivery still happens.
- If Claude Code's UI changes and the marker stops matching, every chat simply
  falls back to the banner below — degraded, never unsafe.
- **Timeout** (~20 s with no ready match, or the shell exits first): don't
  write anything. The chat still opens; the renderer shows a small banner
  above the tile — "Couldn't hand your task to Claude" — with the task text,
  **Copy** and **Send now** (Send now does the same bracketed-paste write).
  Main reports the outcome (`delivered` / `timed-out`) back to the renderer
  via an event or the `startChat` result's follow-up; builder's choice of
  mechanism.
- The first message also becomes the chat's **title** (first line, trimmed to
  ~40 chars) instead of "Claude · Chat N". Rename still works.

## Navigation model

- `Selection` keeps `home | project | connections | agents`. Sidebar's
  Chats/Servers switch is UI state (persist alongside the workspace, default
  Chats). Choosing **Servers** shows `ConnectionsList` in the sidebar; clicking
  a server opens a shell as today and selects `connections` in the main area.
- **+ New chat** → Home screen, folder chip preselected to the project of the
  currently selected chat/project (else the most recent project).
- A project's group header in Chats: click selects that project with its active
  chat (or Home preselected to it if it has none); hover shows a **+** to start
  a new chat there; right-click keeps "Remove from sidebar". Groups can
  collapse (reuse `expanded`). Projects with no chats still show their header.
- Double-click a chat to rename and ✕ on hover to close both stay.
- **Per-project new-chat screen stays, restyled** (design call). A project
  with `activeChatId === null` keeps showing a project page — top bar,
  breadcrumb, Chat | Editor | Terminal toggle — and its Chat pane renders the
  same prompt-box component as Home, with the folder chip fixed to that
  project. So closing the active chat, Ctrl+N (`showNewChat`), "Open folder",
  and clicking a project header with no chats all land on that project's page,
  and its Editor/Terminal stay reachable without a chat. Only the sidebar's
  **+ New chat** button goes to the global Home (folder chip preselected as
  above). `NewChatScreen.tsx` is replaced by this shared `PromptBox` component;
  `workspace.ts` semantics of `showNewChat` / `activeChatId === null` are
  unchanged.
- Home's scratch terminals (`homeTerminalIds`) remain: the Home screen's top
  bar shows the same segmented toggle with **New chat | Terminal**, Terminal
  showing today's Home `TerminalsTab`.

## Left to the builder

- Exact spacing, font sizes, icon glyphs/SVGs; whether the greeting uses a
  serif face.
- Ready-detection tuning and the main→renderer delivery-status mechanism.
- How the ⚙ popover is built (no new UI library required; existing pattern of
  `ProjectMenu` is fine).
- Keyboard: Enter sends, Shift+Enter newline in the Home box (Claude Code
  convention) — builder's call if it conflicts with anything.
- Test strategy following the repo's existing vitest suites
  (`web/test`, `desktop/test`); ready-detection should be unit-tested with a
  fake pty and fake timers.
