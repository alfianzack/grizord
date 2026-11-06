# Project Workspace Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the desktop window's top-level tab row with a sidebar of projects (each with agent-CLI chats), a per-project Chat / Editor / Terminal bar, Home scratch shells, Connections and the SDK Agents view, without losing any current feature.

**Architecture:** Main gains a `project` table (on top of `editor_root`), a fixed table of chat agents with a PATH check, and IPC that starts a chat or a terminal from a *project id* and an *agent id* only. The renderer replaces `tabs.ts` with a pure `workspace.ts` model and splits `ConnectionsTab` into a shared hook plus a sidebar list and a main-area pane view. `page.tsx` becomes a sidebar + main-area shell that keeps every terminal and editor mounted and hidden, as today.

**Tech Stack:** Electron main (TypeScript, better-sqlite3, node-pty), Next.js static export + React, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-10-16-grid-agent-project-workspace-design.md`

## Global Constraints

- The renderer never sends a path or a command line to main. New IPC takes only `projectId` and `agentId`.
- Chats are ordinary PtyManager shells (`isTerminal: true`) and count against the existing 24-shell cap. A live chat is never reaped.
- Chats are not persisted across quitting. Projects are, in `grid-agent.db`.
- Terminals and editors stay mounted when hidden (`hidden` attribute), never unmounted on a switch.
- Only one agent ships: `{ id: 'claude', label: 'Claude', program: 'claude' }`.
- Chat titles are `<Agent label> · Chat N` (e.g. `Claude · Chat 1`), and the operator can rename them.
- The browser build (no bridge) shows only Agents (SDK).
- Precondition: the uncommitted Editor-tab work in the tree (`EditorTab`, `fs-service`, `editor-roots`, …) is the operator's. Ask them to commit it (or confirm it can be included) before Task 1. Do not commit it on their behalf as part of a task.

## Review Focus

1. **The project folder was moved or deleted.** Starting a chat or terminal shows "folder no longer exists: <path>", no row is added, and the sidebar marks the project as missing. Tested in Task 3 and Task 6.
2. **The shell cap is hit while starting a chat.** The error is shown on the new-chat screen and no chat row is added. Tested in Task 8.
3. **The window reloads (not quits) with live chats.** Chats and terminals reappear under their project. Ids main no longer holds are dropped, and live shells that no one claims go to Home. Tested in Task 4.
4. **`claude` is installed as `claude.cmd`/`claude.exe` on Windows.** The PATH check honours `PATHEXT`. A missing CLI disables Start with "not found on PATH". Tested in Task 2.
5. **A project is removed while it has live shells or unsaved files.** A confirm dialog names what will close. Confirming kills its shells, and cancelling changes nothing. Tested in Task 8.

---

### Task 1: Projects table in main

**Files:**
- Create: `desktop/src/db/projects.ts`
- Modify: `shared/src/types.ts` (add `Project`, next to `EditorRoot`)
- Test: `desktop/test/projects.test.ts`

**Interfaces:**
- Consumes: `ensureEditorRootTable`, `addEditorRoot`, `getEditorRoot` from `desktop/src/db/editor-roots.ts`.
- Produces:
  - `export interface Project { id: string; name: string; path: string; exists: boolean }`. `id` is the editor-root id, and `name` is the folder's last path segment.
  - `ensureProjectTable(db: Database): void` creates `project(root_id TEXT PRIMARY KEY REFERENCES editor_root(id), position INTEGER NOT NULL, added_at INTEGER NOT NULL)`.
  - `listProjects(db): Project[]`, ordered by `position`.
  - `addProject(db, rootId: string): Project`. It is idempotent, appends at `max(position)+1`, and throws `unknown folder` if the root id doesn't exist.
  - `removeProject(db, rootId: string): void`. It leaves the `editor_root` row in place.

- [ ] **Step 1: Write the failing tests** in `desktop/test/projects.test.ts`, using the same in-memory DB setup as `editor-roots.test.ts`:
  - `lists added projects in the order they were added`: add roots A and B. `listProjects` returns names `[basename(A), basename(B)]` with `exists: true`.
  - `adding the same root twice keeps one row and its position`.
  - `marks a project whose folder is gone`: `rmSync` the dir, then `exists` is `false`.
  - `removing a project keeps its editor root`: after `removeProject`, `getEditorRoot(db, id)` is still not null.
  - `refuses an unknown root id`: `addProject(db, 'nope')` throws `/unknown folder/`.
- [ ] **Step 2:** Run `npm test --workspace desktop -- projects`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `desktop/src/db/projects.ts` and the `Project` type. Use `path.basename` with trailing separators stripped, so `C:\work\api\` gives `api`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(desktop): projects table on top of editor roots`.

### Task 2: Chat-agent table and PATH check

**Files:**
- Create: `desktop/src/chat-agents.ts`
- Modify: `shared/src/types.ts` (add `ChatAgent`)
- Test: `desktop/test/chat-agents.test.ts`

The name is "chat agent" because `Agent` and the `listAgents` DataOp already mean SDK agents.

**Interfaces:**
- Produces:
  - `export interface ChatAgent { id: string; label: string; installed: boolean }` in shared.
  - `export const CHAT_AGENTS: ReadonlyArray<{ id: string; label: string; program: string }>` with exactly `[{ id: 'claude', label: 'Claude', program: 'claude' }]`.
  - `findOnPath(program: string, env: Record<string, string | undefined>, platform: NodeJS.Platform, exists: (p: string) => boolean): string | null`. It splits `PATH`, using `;` on win32 (`Path` is also accepted there) and `:` elsewhere. On win32 it tries each `PATHEXT` extension (default `.COM;.EXE;.BAT;.CMD`) and also the bare name.
  - `listChatAgents(env, platform, exists): ChatAgent[]`
  - `chatAgentProgram(id: string): string | null`

- [ ] **Step 1: Write the failing tests:**
  - `finds claude.cmd through PATHEXT on Windows`: env `{ Path: 'C:\\a;C:\\npm', PATHEXT: '.EXE;.CMD' }`, and `exists` true only for `C:\npm\claude.CMD` (compare case-insensitively). The result is that path.
  - `finds a bare program on POSIX`: `PATH=/usr/bin:/home/u/.local/bin`, which exists at `/home/u/.local/bin/claude`.
  - `returns null when nothing matches`
  - `lists claude as not installed when it is not on PATH`: the result is `[{ id: 'claude', label: 'Claude', installed: false }]`.
  - `maps only known ids to a program`: `chatAgentProgram('claude')` is `'claude'`, and `chatAgentProgram('rm -rf /')` is `null`.
- [ ] **Step 2:** Run `npm test --workspace desktop -- chat-agents`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(desktop): fixed table of chat agents with a PATH check`.

### Task 3: Start chats and project terminals in main

**Files:**
- Modify: `desktop/src/pty-manager.ts` (add `createChat`)
- Create: `desktop/src/workspace-service.ts`
- Modify: `desktop/src/channels.ts`, `desktop/src/main.ts`, `desktop/src/preload.ts`
- Test: `desktop/test/pty-manager.test.ts` (extend), `desktop/test/workspace-service.test.ts`

**Interfaces:**
- Consumes: Task 1 `listProjects`, `addProject`, `removeProject`, and `getEditorRoot`. Task 2 `chatAgentProgram`, `findOnPath` and `listChatAgents`.
- Produces:
  - `PtyManager.createChat(chatId: string, cwd: string, program: string): void`. It works like `createTerminal`: it calls `ensureRoom`, then spawns the normal shell with `isTerminal: true`, then calls `pty.write(program + '\r')`. Once the CLI exits, the operator is left at a shell prompt in the folder.
  - In `workspace-service.ts`, with deps `{ db, ptys: Pick<PtyManager,'createTerminal'|'createChat'>, env, platform, exists, newId: () => string }`:
    - `startChat(deps, projectId, agentId): { chatId: string; cwd: string }`. The id has the form `chat:<uuid>`.
    - `createProjectTerminal(deps, projectId): { terminalId: string; cwd: string }`. The id has the form `term:<uuid>`.
    - Both throw readable errors: `this project is no longer known`, `folder no longer exists: <path>`, `unknown agent: <id>` and `<label> was not found on PATH`.
  - The channels are `projectsList`, `projectsOpen`, `projectsAdopt`, `projectsRemove`, `chatAgentsList`, `chatStart` and `ptyCreateProjectTerminal`, all under `grid-agent:project:*` / `grid-agent:chat:*` / `grid-agent:pty:*`.
  - Preload adds a `projects` namespace:
    - `list(): Promise<Project[]>`
    - `open(): Promise<Project | null>`, which shows the folder dialog, then calls `addEditorRoot` and `addProject`.
    - `adopt(rootId): Promise<Project | null>`, used by migration. It returns null for an unknown root.
    - `remove(id): Promise<void>`
    - `agents(): Promise<ChatAgent[]>`
    - `startChat(projectId, agentId): Promise<{ chatId: string; cwd: string }>`
    - `createTerminal(projectId): Promise<{ terminalId: string; cwd: string }>`
  - The existing `pty.createTerminal(promptForCwd)` stays as it is, for Home.

- [ ] **Step 1: Write the failing tests:**
  - In `pty-manager.test.ts`, add `createChat writes the program into the new shell` (the fake pty's writes include `'claude\r'`, and `list()` shows `isTerminal: true` with that cwd). Also add `a live chat is never reaped to make room` (fill the cap with live chats, then `createChat` throws `/too many shells/`).
  - In `workspace-service.test.ts`, use an in-memory DB with a tmp dir project and a fake `ptys` that records its calls:
    - `starts claude in the project folder`: the result's cwd equals the tmp dir, and `createChat` was called with `(id, dir, 'claude')`.
    - `refuses an unknown agent and spawns nothing`
    - `refuses when the agent is not on PATH`: the message matches `/Claude was not found on PATH/`.
    - `refuses a project whose folder is gone`: the message matches `/folder no longer exists/`.
    - `refuses an unknown project`
    - `opens a project terminal in its folder`
- [ ] **Step 2:** Run `npm test --workspace desktop -- pty-manager workspace-service`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement `createChat` and `workspace-service.ts`. Wire the channels in `main.ts`: call `ensureProjectTable(db)` after `ensureEditorRootTable(db)`, use `process.env`, `process.platform` and `existsSync`, and reuse the `win`-parented dialog pattern from `editorOpenFolder`. Add the `projects` namespace in `preload.ts` with a doc comment saying it takes ids only.
- [ ] **Step 4:** Run `npm test --workspace desktop`. Expected: PASS (whole workspace).
- [ ] **Step 5: Commit** with `feat(desktop): start agent chats and project terminals by id`.

### Task 4: Workspace model (replaces `tabs.ts`)

**Files:**
- Create: `web/src/lib/workspace.ts`
- Modify: `web/src/lib/bridge.ts` (add the `projects?` namespace matching Task 3's preload, typed with `Project` and `ChatAgent`)
- Test: `web/test/workspace.test.ts`

**Interfaces:**
- Produces, as pure functions over an immutable state:
  ```ts
  export type View = 'chat' | 'editor' | 'terminal';
  export type Selection =
    | { kind: 'home' } | { kind: 'project'; projectId: string }
    | { kind: 'connections' } | { kind: 'agents' };
  export interface Chat { id: string; agentId: string; agentLabel: string; title: string }
  export interface ProjectUi {
    chats: Chat[]; terminalIds: string[]; view: View;
    /** null = the new-chat screen */ activeChatId: string | null;
  }
  export interface WorkspaceState {
    selection: Selection; projects: Record<string, ProjectUi>;
    homeTerminalIds: string[]; expanded: string[];
  }
  ```
  - The functions are `initialWorkspace()`, `select(s, sel)`, `setView(s, projectId, view)`, `showNewChat(s, projectId)`, `addChat(s, projectId, { id, agentId, agentLabel })`, `activateChat(s, projectId, chatId)`, `renameChat(s, chatId, title)`, `removeChat(s, chatId)`, `addProjectTerminal(s, projectId, id)`, `addHomeTerminal(s, id)`, `removeTerminal(s, id)`, `toggleExpanded(s, projectId)`, `dropProject(s, projectId)`, `reconcileShells(s, liveIds: string[])` and `shellsOf(s, projectId): string[]`.
  - `addChat` titles the chat `<agentLabel> · Chat N`, where N is one more than the highest N among that project's chats. It also makes the chat active, sets the view to `'chat'` and selects the project.
  - `WORKSPACE_KEY = 'grid-agent.workspace.v1'`
  - `loadWorkspace(): { state: WorkspaceState; migratedRootIds: string[] }`. `migratedRootIds` is non-empty only on the first load after `grid-agent.tabs.v2` exists and the new key does not; those are the `editorRootId`s of its Editor tabs. The old key is left in place.
  - `saveWorkspace(s): void`. It swallows storage errors, as `saveTabs` does.

- [ ] **Step 1: Write the failing tests:**
  - `initial state selects Home with nothing open`
  - `addChat names chats per agent and project`: two adds give `Claude · Chat 1` and `Claude · Chat 2`. Removing Chat 1 and adding again gives `Claude · Chat 3`.
  - `addChat selects the project and shows the chat`
  - `renameChat trims and ignores blank names`
  - `removeChat on the active chat falls back to the new-chat screen` (`activeChatId` becomes null)
  - `reconcileShells drops ids main no longer holds`
  - `reconcileShells adopts unclaimed live shells into Home`
  - `reconcileShells keeps chats under their project after a reload` (round-trip through `saveWorkspace`/`loadWorkspace`, then reconcile with the same live ids)
  - `dropProject removes its UI state and selects Home if it was selected`
  - `shellsOf lists a project's chats and terminals`
  - `migrates editor roots from tabs v2 once`: seed `grid-agent.tabs.v2` with two editor tabs and one terminals tab. The first load returns both root ids, and the second load returns `[]`.
  - `falls back to the initial state on corrupt storage`
- [ ] **Step 2:** Run `npm test --workspace web -- workspace`. Expected: FAIL.
- [ ] **Step 3:** Implement `workspace.ts` and extend `bridge.ts`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): workspace model for projects, chats and Home`.

### Task 5: Split Connections into a hook, a sidebar list and a pane view

**Files:**
- Create: `web/src/lib/useConnections.ts`, `web/src/components/ConnectionsList.tsx`, `web/src/components/ConnectionsPanes.tsx`
- Delete: `web/src/components/ConnectionsTab.tsx`
- Modify / rename: `web/test/ConnectionsTab.test.tsx` → `web/test/Connections.test.tsx`

**Interfaces:**
- Produces:
  - `useConnections(desktop: boolean, onShow: () => void): Connections`. This is all of `ConnectionsTab`'s state and callbacks moved over as they are: `connections`, `open`, `mode`, `busyId`, `error`, `start`, `connect`, `reconnect`, `reconnectable`, `save`, `remove`, `closePane`, `setMode` and `typed`/`setTyped`. `onShow` is called whenever `start`, `setMode` (to non-idle) or a connect brings something into the main area, so the page selects Connections.
  - `ConnectionsList({ c }: { c: Connections })` is the sidebar section. It has a header labelled "Connections" with a `+` button (aria-label `new connection`), and a row per connection. Clicking the row's name button (aria-label `connect to <name>`) calls `start`. Edit and delete are icon buttons shown on hover or focus, with aria-labels `edit <name>` and `delete <name>`. Right-clicking a row opens a small menu with the same two actions.
  - `ConnectionsPanes({ c }: { c: Connections })` is the main area: the forms, delete confirm, password prompt, error and `TerminalGrid` of every open remote pane, as today.

- [ ] **Step 1: Retarget the existing tests.** Render a harness: `function Harness() { const c = useConnections(true, () => {}); return <><ConnectionsList c={c}/><ConnectionsPanes c={c}/></>; }`. Keep every existing `it(...)` and its assertions. Then add `right-click on a row offers edit and delete` and `connecting calls onShow`.
- [ ] **Step 2:** Run `npm test --workspace web -- Connections`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Move the logic into the hook and the markup into the two components. Delete `ConnectionsTab.tsx`.
- [ ] **Step 4:** Run the same command. Expected: PASS, with the same number of pre-existing tests plus 2.
- [ ] **Step 5: Commit** with `refactor(web): connections as a hook with sidebar and pane views`.

### Task 6: Sidebar

**Files:**
- Create: `web/src/components/Sidebar.tsx`
- Test: `web/test/Sidebar.test.tsx`

**Interfaces:**
- Consumes: `WorkspaceState`, `Selection`, `Chat` (Task 4); `Project` (Task 1); `ConnectionsList` (Task 5).
- Produces: `Sidebar(props)` with props `{ state: WorkspaceState; projects: Project[]; desktop: boolean; connections: ReactNode /* the ConnectionsList */; liveChatIds: Set<string>; onSelect(sel: Selection): void; onToggle(projectId): void; onOpenFolder(): void; onNewChat(projectId): void; onActivateChat(projectId, chatId): void; onRenameChat(chatId, title): void; onCloseChat(chatId): void; onRemoveProject(projectId): void; footer: ReactNode /* theme + scheme pickers */ }`.
  - The sections, top to bottom, are: Home; "Projects" with "+ Open folder"; each project (a ▸/▾ toggle, then its chats with a dot that is green while the id is in `liveChatIds` and grey when it has exited, ✕ on hover, double-click to rename inline, then "+ New chat"); `connections`; "Agents (SDK)"; `footer`.
  - A project with `exists: false` shows "(missing)" in muted text.
  - Right-clicking a project offers "Remove from sidebar".
  - With `desktop` false, only "Agents (SDK)" and `footer` render.

- [ ] **Step 1: Write the failing tests:**
  - `lists projects with their chats`
  - `marks the selected chat`, using `aria-current="page"`
  - `double-click renames a chat, Enter commits and Escape cancels`
  - `shows missing projects`
  - `right-click a project offers removal`
  - `browser build shows only Agents`
- [ ] **Step 2:** Run `npm test --workspace web -- Sidebar`. Expected: FAIL.
- [ ] **Step 3:** Implement. Use the existing `--color-*` tokens, and set the width to `w-64` with its own vertical scroll.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): sidebar with projects, chats, connections and agents`.

### Task 7: New-chat screen and project view

**Files:**
- Create: `web/src/components/NewChatScreen.tsx`, `web/src/components/ProjectView.tsx`
- Test: `web/test/NewChatScreen.test.tsx`, `web/test/ProjectView.test.tsx`

**Interfaces:**
- Consumes: `ChatAgent`, `Project`, `ProjectUi`, `View`; the existing `TerminalGrid`, `TerminalsTab` and `EditorTab`.
- Produces:
  - `NewChatScreen({ project, agents, busy, error, onStart(agentId) })`. This is mockup B: a project pill showing `project.name`, an agent `<select>` (aria-label `agent`), the text `Opens the <label> CLI in <project.path>`, and a **Start chat** button.
    - The select defaults to the first installed agent.
    - An uninstalled agent's option is disabled and suffixed with ` — not found on PATH`. When none is installed, Start is disabled.
    - `error` renders in `--color-err`.
  - `ProjectView({ project, ui, hidden, editor, desktop, onView, onStart, agents, starting, startError, onNewTerminal, onCloseShell, onDirtyCount })`.
    - The top bar shows the project name, then tabs: the active chat's title (or "New chat" when `activeChatId` is null), Editor, and Terminal.
    - Every chat is rendered as a single-item `TerminalGrid`, hidden unless it is the active chat and the view is chat. The NewChatScreen shows when `activeChatId` is null.
    - The Editor is `<EditorTab scope={project.id} rootId={project.id} … />`, mounted the first time Editor is opened and then kept mounted. Its `onPickAnotherFolder` is a no-op hidden control: the folder is fixed per project.
    - The Terminal view is `TerminalsTab` over `ui.terminalIds` with `onOpen = onNewTerminal`.

- [ ] **Step 1: Write the failing tests.** Mock `TerminalPane` and `EditorTab` the way `HomePage.test.tsx` mocks `TerminalPane`. The tests are:
  - `NewChatScreen`:
    - `starts the selected agent`: `onStart` is called with `'claude'`.
    - `disables Start when no agent is installed`
    - `shows the error`
  - `ProjectView`:
    - `shows the new-chat screen when no chat is active`
    - `switching views keeps chat panes mounted`: assert that the pane count stays the same and the hidden chat pane is inside `[hidden]`.
    - `mounts the editor only after Editor is first opened and keeps it after switching away`
    - `the chat tab is titled after the active chat`
- [ ] **Step 2:** Run `npm test --workspace web -- NewChatScreen ProjectView`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): new-chat screen and per-project Chat/Editor/Terminal view`.

### Task 8: Wire the page, retire the tab row

**Files:**
- Modify: `web/src/app/page.tsx` (rewrite)
- Delete: `web/src/components/TabBar.tsx`, `web/src/lib/tabs.ts`, `web/test/tabs.test.ts`
- Modify: `web/test/HomePage.test.tsx` (rewrite against the new layout)

**Interfaces:**
- Consumes: everything above.
- Behaviour that `page.tsx` owns:
  - **Mount:** load the workspace and `projects.list()`. For each `migratedRootIds` entry, call `projects.adopt(id)`, then re-list. Call `projects.agents()`. Call `pty.list()` and then `reconcileShells` with local shell ids only, since SSH shells belong to `useConnections`. Keep the existing `markSessionEnded` effect.
  - **Live chat dots:** `liveChatIds` is the set of ids whose `pty.list()` entry has `state === 'live'`. Refresh it on mount, after every start or close, and every 5 s while any chat exists, clearing the interval when none do. No new exit plumbing.
  - **Start chat:** call `projects.startChat`, then `addChat`. On error, keep the new-chat screen with the message (for example the cap error) and add no row.
  - **New project terminal:** call `projects.createTerminal(projectId)`, then `addProjectTerminal`. **Home terminal:** call `pty.createTerminal(false)`, then `addHomeTerminal`.
  - **Close chat or terminal:** call `pty.kill(id)`, then `removeChat` / `removeTerminal`.
  - **Remove project:** count `shellsOf(...)` and that project's unsaved files (`dirtyByTab` keyed by project id). If either is non-zero, `window.confirm("Remove <name>? This closes N chat(s)/terminal(s) and discards N unsaved file(s).")`. Name only the parts that are non-zero. On confirm, kill each shell, then call `projects.remove`, `dropProject`, and clear its dirty count. On cancel, change nothing.
  - **Shortcuts:** `new-terminal` opens a terminal in the selected project, or a Home shell for any other selection. `new-tab` calls `showNewChat` for the selected project, and does nothing if no project is selected.
  - **Main area by selection:**
    - Home shows `TerminalsTab` over `homeTerminalIds`.
    - Project shows that project's `ProjectView`. Every project with any shell or a mounted editor stays rendered with `hidden`.
    - Connections shows `ConnectionsPanes`, always mounted and hidden when not selected.
    - Agents shows `AgentsTab` plus the "new agent session →" link.
  - **Banners:** the "Not connected to the backend" and error banners stay at the top of the main area.
  - **Browser build:** the selection is forced to Agents.

- [ ] **Step 1: Rewrite `HomePage.test.tsx`**, keeping the existing mocks. The tests are:
  - `opens a folder as a project and lands on its new-chat screen`
  - `starting a chat adds Claude · Chat 1 under the project and shows its pane`: `startChat` is called with `(projectId, 'claude')` and nothing else.
  - `a cap error on start shows the message and adds no chat`
  - `switching projects keeps every pane mounted`: compare `paneMounts` and `paneUnmounts` before and after.
  - `Ctrl+T on a project opens its new-chat screen; Ctrl+N opens a terminal there`
  - `Ctrl+N with Home selected opens a Home shell`, calling `pty.createTerminal(false)`.
  - `removing a project with live shells asks first and kills them on confirm`
  - `cancelling project removal changes nothing`
  - `reload re-adopts live chats under their project`
  - `migrates editor tabs to projects on first load`
  - `browser build shows only the Agents view`
- [ ] **Step 2:** Run `npm test --workspace web -- HomePage`. Expected: FAIL.
- [ ] **Step 3:** Rewrite `page.tsx` as described, then delete `TabBar.tsx`, `tabs.ts` and `tabs.test.ts`. Port the long explanatory comment about keeping panes mounted, because it still applies.
- [ ] **Step 4:** Run `npm test`. Expected: PASS for both workspaces. Then run `npm run desktop` and check by hand:
  1. Open a folder.
  2. Start a chat. `claude` should start in that folder.
  3. Open the Editor and the Terminal.
  4. Switch projects and come back. The chat scrollback should be intact.
  5. Open a connection.
  6. Open the SDK Agents view.
  7. Quit and relaunch. The projects should still be there and the chats gone.
- [ ] **Step 5: Commit** with `feat(web): sidebar workspace replaces the top-level tab row`.

### Task 9: Docs

**Files:**
- Modify: `README.md` (the "Desktop app" and "Connections" sections)

- [ ] **Step 1:** Rewrite the desktop section around the sidebar: projects, chats (the `claude` CLI, gone on quit), Chat/Editor/Terminal, Home, Connections (the list is now in the sidebar, and its behaviour is unchanged), and Agents (SDK). Keep the shell-cap paragraph, and note that chats count against it.
- [ ] **Step 2: Commit** with `docs: describe the project workspace layout`.
