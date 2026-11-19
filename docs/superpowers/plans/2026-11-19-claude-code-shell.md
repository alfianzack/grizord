# Claude Code–style App Shell Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle Grid Agent's desktop shell after the Claude Code app (New-chat-led sidebar with a Chats/Servers switch, top bar with Chat|Editor|Terminal and ⚙, a Home prompt box) and deliver the typed task to the Claude CLI once its input box is on screen.

**Architecture:** Main process gains a positive-match readiness wait and a sanitised bracketed-paste on `PtyManager`, exposed through two new IPC calls. The renderer keeps its `WorkspaceState` model (one optional new field), replaces `NewChatScreen` with a shared `PromptBox`, rewrites `Sidebar`, and adds `TopBar`/`Segmented`/`SettingsMenu`/`DeliveryBanner` components wired in `page.tsx`.

**Tech Stack:** Electron + node-pty (desktop, vitest), Next.js 15 / React / Tailwind v4 (web, vitest + Testing Library), TypeScript throughout.

**Spec:** `docs/superpowers/specs/2026-11-19-grid-agent-claude-code-shell-design.md`

## Global Constraints

- No renderer-supplied text is ever typed into a shell's command line. Task text reaches a pty only via `PtyManager.paste` after a positive ready match, or via the user's explicit "Send now".
- Ready = agent's input-box marker seen in ANSI-stripped, whitespace-removed output since spawn, then ~500 ms quiet. Never timing alone. Timeout 20 000 ms.
- Paste format: `ESC[200~` + text + `ESC[201~`, then `\r` as a separate write.
- Hidden chat/terminal panes and editors stay mounted (toggle with `hidden`, never unmount).
- Read localStorage only in effects (hydration #418).
- Stored `grid-agent.workspace.v1` from before this change must still load intact.
- New default theme id `claude`: bg `#262624`, sidebar `#1f1e1d`, panel `#30302e`, border `#3a3936`, text `#e8e6dc`, muted `#a3a198`, accent `#d97757`. A saved `grid-agent.theme.v1` is honoured.
- Nothing pinned to the bottom of the sidebar; no user/account row anywhere.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Stage only the files each task names (the branch has unrelated uncommitted work).

## Review Focus

1. Task text containing `ESC` (e.g. a pasted `\x1b[201~`) must not end the bracketed paste early → `paste` strips ESC characters. (Task 1 test)
2. The shell's own output (banner, echoed `claude`, prompt) must never count as ready → only the marker resolves. (Task 1 test)
3. Claude exits, or the tile is closed, before ready → resolves `false`, writes nothing, leaves no timer. (Task 1 test)
4. A workspace stored before this change (no `sidebarTab`) loads with its chats, not reset to the initial state. (Task 4 test)
5. Enter during IME composition, or a second Enter while a start is in flight, must not send twice / send half-typed text. (Task 5 test)

---

### Task 1: PtyManager readiness wait and safe paste

**Files:**
- Modify: `desktop/src/pty-manager.ts`
- Test: `desktop/test/pty-manager.test.ts`

**Interfaces:**
- Produces:
  - `PtyManager.waitForOutput(sessionId: string, marker: RegExp, opts: { timeoutMs: number; settleMs: number }): Promise<boolean>`
  - `PtyManager.paste(sessionId: string, text: string): void`
  - exported helper `normalizeForMatch(s: string): string` (strips ANSI CSI/OSC sequences and all whitespace)

- [ ] **Step 1: Write the failing tests** in a new `describe('PtyManager.waitForOutput / paste')`, using `vi.useFakeTimers()` and the existing `FakePty`/`makeManager` (use `manager.createChat('chat:1', '/proj/a', 'claude')`):

```ts
it('resolves true once the marker appears and output has settled', async () => {
  const p = manager.waitForOutput('chat:1', /\?forshortcuts/i, { timeoutMs: 20000, settleMs: 500 });
  spawned[0].emit('\x1b[2m? for\x1b[0m  shortcuts');
  await vi.advanceTimersByTimeAsync(499); spawned[0].emit('\x1b[?25l'); // more output resets settle
  await vi.advanceTimersByTimeAsync(500);
  await expect(p).resolves.toBe(true);
});
it('matches a marker already in the scrollback before the wait began', ...);           // emit first, then wait → true
it('never treats the shell banner, echoed command or prompt as ready', async () => {
  const p = manager.waitForOutput('chat:1', /\?forshortcuts/i, { timeoutMs: 20000, settleMs: 500 });
  spawned[0].emit('PowerShell 7.4\r\nPS C:\\proj> claude\r\n');
  await vi.advanceTimersByTimeAsync(20000);
  await expect(p).resolves.toBe(false);
});
it('resolves false when the shell exits before ready', ...);                           // spawned[0].exit(0) → false
it('resolves false when the shell is killed before ready', ...);                       // manager.kill → false
it('resolves false for an unknown session', ...);
it('leaves no timers behind after resolving', ...);                                   // vi.getTimerCount() === 0
it('pastes as bracketed paste, then Enter as a separate write', async () => {
  manager.paste('chat:1', 'fix the\nresize bug');
  await vi.advanceTimersByTimeAsync(100);
  expect(spawned[0].written.slice(-2)).toEqual(['\x1b[200~fix the\nresize bug\x1b[201~', '\r']);
});
it('strips ESC so the text cannot end the paste early', ...);  // 'a\x1b[201~rm -rf' → written '\x1b[200~a[201~rm -rf\x1b[201~'
it('ignores paste into an unknown or exited session', ...);
```

- [ ] **Step 2: Run to confirm failure** — `npm test --workspace desktop -- pty-manager` → FAIL (`waitForOutput is not a function`).

- [ ] **Step 3: Implement.** `waitForOutput` tests `normalizeForMatch(shell.scrollback)` immediately, then subscribes to raw pty data (an internal subscriber set, *not* `dataSubs`, so flow-control accounting is untouched) re-testing a running normalized buffer; after the first match, every further chunk restarts the `settleMs` timer; resolves on settle (`true`), on `timeoutMs` (`false`), on exit or `kill` (`false`). Always clears both timers and unsubscribes. `paste` writes `ESC[200~ + text.replace(/\x1b/g, '') + ESC[201~`, then `\r` after 100 ms (only if the shell is still live).

- [ ] **Step 4: Run** — `npm test --workspace desktop -- pty-manager` → PASS; `npm run typecheck --workspace desktop` clean.

- [ ] **Step 5: Commit** `desktop/src/pty-manager.ts desktop/test/pty-manager.test.ts` — `feat(desktop): wait for an agent's input box and paste into it safely`.

---

### Task 2: First-message delivery service and IPC

**Files:**
- Modify: `desktop/src/chat-agents.ts`, `desktop/src/workspace-service.ts`, `desktop/src/channels.ts`, `desktop/src/main.ts`, `desktop/src/preload.ts`, `web/src/lib/bridge.ts`
- Test: `desktop/test/chat-agents.test.ts`, `desktop/test/workspace-service.test.ts`

**Interfaces:**
- Consumes: Task 1's `waitForOutput`, `paste`.
- Produces:
  - `CHAT_AGENTS` entries gain `readyMarker: RegExp`; claude → `/\?forshortcuts/i` (matched against whitespace-stripped text). `chatAgentReadyMarker(id: string): RegExp | null`.
  - `WorkspaceDeps['ptys']` becomes `Pick<PtyManager, 'createTerminal' | 'createChat' | 'waitForOutput' | 'paste'>`.
  - `export const READY_TIMEOUT_MS = 20_000; export const READY_SETTLE_MS = 500;`
  - `deliverFirstMessage(deps: WorkspaceDeps, chatId: string, agentId: string, text: string): Promise<'delivered' | 'timed-out'>`
  - `pasteIntoChat(deps: WorkspaceDeps, chatId: string, text: string): void`
  - Channels `chatDeliver: 'grid-agent:chat:deliver'`, `chatPaste: 'grid-agent:chat:paste'`.
  - Bridge `projects.deliverFirstMessage(chatId, agentId, text): Promise<'delivered' | 'timed-out'>` and `projects.pasteIntoChat(chatId, text): Promise<void>` (preload + `web/src/lib/bridge.ts` type).

- [ ] **Step 1: Write failing tests.** In `workspace-service.test.ts`, extend the fake `ptys` with `waitForOutput: async (id, marker, opts) => { calls.push(['wait', id, marker.source, String(opts.timeoutMs)]); return ready; }` and `paste: (id, text) => { calls.push(['paste', id, text]); }`:

```ts
it('pastes the task once claude is ready', async () => {
  await expect(deliverFirstMessage(deps(), 'chat:1', 'claude', 'fix it')).resolves.toBe('delivered');
  expect(calls).toEqual([['wait', 'chat:1', '\\?forshortcuts', '20000'], ['paste', 'chat:1', 'fix it']]);
});
it('pastes nothing and reports timed-out when claude never becomes ready', ...); // ready=false → 'timed-out', no 'paste' call
it('refuses an unknown agent without waiting', ...);                               // rejects /unknown agent/, calls == []
it('refuses a non-chat id', ...);                                                  // 'term:1' rejects /not a chat/, calls == []
it('treats blank text as nothing to deliver', ...);                                // '  \n' → 'delivered', calls == []
it('pasteIntoChat pastes into a chat id and refuses anything else', ...);
```
In `chat-agents.test.ts`: `it('gives claude a ready marker that matches its input hint', () => expect(chatAgentReadyMarker('claude')!.test('?forshortcuts')).toBe(true))` and unknown id → `null`.

- [ ] **Step 2: Run** — `npm test --workspace desktop -- workspace-service chat-agents` → FAIL.

- [ ] **Step 3: Implement** the two service functions (a chat id must start with `chat:`), the marker, channels, `ipcMain.handle` registrations next to `chatStart` in `main.ts` (`workspaceDeps()` already supplies `ptys`), preload methods next to `startChat` (ids + text only), and the bridge type. `wrapProjects` already wraps every method — no change there.

- [ ] **Step 4: Run** — `npm test --workspace desktop`, `npm run typecheck --workspace desktop`, `npm run typecheck --workspace web` → all PASS.

- [ ] **Step 5: Commit** the named files — `feat(desktop): deliver a chat's first message once the agent is ready`.

---

### Task 3: Claude theme, sidebar token and ⚙ settings menu

**Files:**
- Modify: `web/src/lib/themes.ts`, `web/src/app/globals.css`
- Create: `web/src/components/SettingsMenu.tsx`
- (`ThemeButton.tsx` stays until Task 7, which removes its last import and deletes it)
- Test: `web/test/themes.test.ts`, create `web/test/SettingsMenu.test.tsx`

**Interfaces:**
- Produces:
  - `Theme` gains optional `sidebar?: string`; `applyTheme` writes `--color-sidebar` (falls back to `bg`). `THEMES[0]` is `{ id: 'claude', name: 'Claude', bg: '#262624', sidebar: '#1f1e1d', panel: '#30302e', border: '#3a3936', text: '#e8e6dc', muted: '#a3a198', onBg: '#e8e6dc', onBgMuted: '#a3a198', accent: '#d97757', run: '#7fb069', wait: '#e0b44c', err: '#e5645a' }`; `DEFAULT_THEME_ID = 'claude'`. Other six stay.
  - `SettingsMenu({ onOpenAgents }: { onOpenAgents: () => void })` — a ⚙ button (`aria-label="settings"`) opening a popover (`role="menu"`, closes on outside click / Escape like `ProjectMenu`) with: a theme list (one `menuitemradio` per theme, `aria-checked` on the current, choosing it saves + applies), the existing `<SchemePicker />`, and an "Agents (SDK)" item calling `onOpenAgents` and closing. Applies the stored theme on mount (what `ThemeButton` did).
  - globals.css: `--color-sidebar` default token; default token values switched to the Claude palette.

- [ ] **Step 1: Failing tests.** themes.test: replace `'defaults to navy…'` with `it('defaults to the claude theme', () => expect(loadThemeId()).toBe('claude'))`; update `'ships six'` → `'ships seven, one of them light'`; add `it('writes --color-sidebar, falling back to bg', ...)`; keep `'round-trips the choice'` (a saved `navy` still loads as navy). SettingsMenu.test: opens on click; shows `Claude` checked by default; choosing `Navy` sets `localStorage['grid-agent.theme.v1']` to `navy` and `--color-bg` to `#16233d` on `document.documentElement`; "Agents (SDK)" calls `onOpenAgents` and closes; Escape closes.

- [ ] **Step 2: Run** — `npm test --workspace web -- themes SettingsMenu` → FAIL.

- [ ] **Step 3: Implement** as specified. In globals.css also round surfaces: no global rule change needed beyond tokens; components set their own radii (8–14px) in later tasks.

- [ ] **Step 4: Run** — same command → PASS; `npm run typecheck --workspace web`.

- [ ] **Step 5: Commit** — `feat(web): Claude theme as default and a settings menu`.

---

### Task 4: Workspace state — sidebar tab and task-titled chats

**Files:**
- Modify: `web/src/lib/workspace.ts`
- Test: `web/test/workspace.test.ts`

**Interfaces:**
- Produces:
  - `export type SidebarTab = 'chats' | 'servers'`; `WorkspaceState.sidebarTab?: SidebarTab` (optional — absent means `'chats'`); `setSidebarTab(s, tab): WorkspaceState`; `sidebarTabOf(s): SidebarTab`.
  - `titleFromMessage(text: string): string | null` — first non-blank line, whitespace collapsed, trimmed; longer than 40 chars → first 39 + `…`; blank → `null`.
  - `addChat(s, projectId, chat: { id; agentId; agentLabel; title?: string })` — uses `title` when given, else today's `"<label> · Chat N"`.

- [ ] **Step 1: Failing tests:**

```ts
it('loads a workspace stored before sidebarTab existed, chats intact', () => {
  localStorage.setItem(WORKSPACE_KEY, JSON.stringify(stateWithOneChat));   // no sidebarTab key
  const { state } = loadWorkspace();
  expect(state.projects.p1.chats).toHaveLength(1);
  expect(sidebarTabOf(state)).toBe('chats');
});
it('rejects a stored sidebarTab that is not chats or servers', ...);         // → initialWorkspace()
it('round-trips sidebarTab', ...);
it('titles a chat from its first message', () => {
  expect(titleFromMessage('\n  fix   the resize bug\nmore')).toBe('fix the resize bug');
  expect(titleFromMessage('x'.repeat(50))).toBe('x'.repeat(39) + '…');
  expect(titleFromMessage('  \n ')).toBeNull();
});
it('addChat uses a given title and still numbers untitled chats', ...);
```

- [ ] **Step 2: Run** — `npm test --workspace web -- workspace` → FAIL.
- [ ] **Step 3: Implement**; `isWorkspace` accepts `sidebarTab` undefined, `'chats'` or `'servers'`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(web): sidebar tab and task-titled chats in workspace state`.

---

### Task 5: PromptBox (replaces NewChatScreen)

**Files:**
- Create: `web/src/components/PromptBox.tsx`
- Delete: `web/src/components/NewChatScreen.tsx`, `web/test/NewChatScreen.test.tsx`
- Test: create `web/test/PromptBox.test.tsx`

**Interfaces:**
- Consumes: `Project`, `ChatAgent` from `@grid-agent/shared`.
- Produces: `PromptBox(props: { projects: Project[]; projectId: string | null; fixedProject?: boolean; agents: ChatAgent[]; busy: boolean; error: string | null; onPickProject(id: string): void; onOpenFolder(): void; onSend(projectId: string, agentId: string, text: string): void })`.
  Renders: greeting `What should we work on?` (serif, prefixed `✻`); a rounded (14px) panel with a `textarea` (`aria-label="task"`, placeholder `Describe a task…`); below it a folder chip (`aria-label="folder"`: a `<select>` of projects plus a final `Open folder…` option that calls `onOpenFolder` — rendered as plain text, not a select, when `fixedProject`); agent `<select aria-label="agent">` (uninstalled options disabled with `— not found on PATH`, first installed preselected); a send button (`aria-label="send"`). Under the panel, when not `fixedProject`: one chip button per project calling `onPickProject`. Error text in `--color-err`. Footnote `Chats are gone when you quit Grid Agent. Projects stay.` kept.

- [ ] **Step 1: Failing tests:**

```ts
it('sends folder, agent and text on Enter', ...);                     // onSend('p1','claude','fix it')
it('Shift+Enter inserts a newline instead of sending', ...);
it('does not send while an IME composition is active', ...);           // keyDown Enter with isComposing: true → not called
it('does not send while busy, nor with blank text, nor without a project', ...);
it('disables send when no agent is installed and marks missing agents', ...);
it('Open folder… calls onOpenFolder and leaves the selection unchanged', ...);
it('a fixed project shows its name and no picker or chips', ...);
it('shows the error', ...);
```

- [ ] **Step 2: Run** — `npm test --workspace web -- PromptBox` → FAIL.
- [ ] **Step 3: Implement.** The textarea clears only after `onSend` (parent keeps errors visible; on error the text should remain — so clear when `busy` goes `true→false` with no `error`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** (stage the deletions too) — `feat(web): Claude Code-style prompt box for new chats`.

---

### Task 6: Sidebar rewrite

**Files:**
- Modify: `web/src/components/Sidebar.tsx`
- Test: `web/test/Sidebar.test.tsx` (rewrite)

**Interfaces:**
- Consumes: Task 4's `SidebarTab`, `sidebarTabOf`.
- Produces:

```ts
export interface SidebarProps {
  state: WorkspaceState; projects: Project[]; desktop: boolean;
  connections: ReactNode;            // ConnectionsList, shown on the Servers tab
  liveChatIds: Set<string>;
  onSelect(sel: Selection): void;
  onToggle(projectId: string): void;
  onOpenFolder(): void;
  onNewChat(): void;                 // global "+ New chat" → Home
  onNewChatIn(projectId: string): void; // hover "+" on a project group
  onActivateChat(projectId: string, chatId: string): void;
  onRenameChat(chatId: string, title: string): void;
  onCloseChat(chatId: string): void;
  onRemoveProject(projectId: string): void;
  onSidebarTab(tab: SidebarTab): void;
}
```
(`footer` is removed.) Layout top-to-bottom: logo + "Grid Agent"; `+ New chat` (accent circle); `Segmented` Chats | Servers (`role="tablist"`/`tab`, `aria-selected`); then either Chats — search input (`aria-label="search chats"`), one group per project (header button = project name, caret toggles `expanded`, hover `+` (`aria-label="new chat in <name>"`), `(missing)` badge, right-click "Remove from sidebar"), chat rows as today (live dot, double-click rename, hover ✕), then `+ Open folder` — or Servers: `{connections}`. Background `var(--color-sidebar)`. Nothing pinned at the bottom. Browser build (`desktop=false`): logo and a single `Agents (SDK)` row only.
Create a tiny shared `web/src/components/Segmented.tsx`: `Segmented<T extends string>({ options: { id: T; label: string }[]; value: T; onChange(v: T): void; label: string })` — used here and in Task 7.

- [ ] **Step 1: Failing tests** (keep the existing rename/blur/live-dot/missing/right-click cases, adjusted to the new markup), plus:

```ts
it('+ New chat calls onNewChat', ...);
it('groups chats under their project names', ...);
it('search filters chats by title, case-insensitive, and hides groups with no match', ...);
it('hover + on a group starts a chat in that project', ...);       // onNewChatIn('p1')
it('Servers tab shows the connections slot and hides chats', ...);  // state.sidebarTab='servers'
it('switching tab calls onSidebarTab', ...);
it('has no account row or settings at the bottom', ...);           // queryByText('footer-slot') null, no 'settings' button
it('browser build shows only Agents', ...);
```
- [ ] **Step 2: Run** — `npm test --workspace web -- Sidebar` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS (page.tsx will not typecheck until Task 7 — run `vitest` only here).
- [ ] **Step 5: Commit** `Sidebar.tsx Segmented.tsx Sidebar.test.tsx` — `feat(web): Claude Code-style sidebar with Chats/Servers switch`.

---

### Task 7: Top bar, Home, delivery banner and page wiring

**Files:**
- Create: `web/src/components/TopBar.tsx`, `web/src/components/DeliveryBanner.tsx`
- Modify: `web/src/components/ProjectView.tsx`, `web/src/app/page.tsx`
- Delete: `web/src/components/ThemeButton.tsx`
- Test: `web/test/ProjectView.test.tsx`, `web/test/HomePage.test.tsx`, create `web/test/DeliveryBanner.test.tsx`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `TopBar({ title, children, settings }: { title: ReactNode; children?: ReactNode; settings: ReactNode })` — 38px bar: breadcrumb left, `children` (a `Segmented`) then `settings` right.
  - `DeliveryBanner({ text, onSendNow, onDismiss }: { text: string; onSendNow(): void; onDismiss(): void })` — copy `Couldn't hand your task to Claude.`, the text in a monospace block, buttons `Copy` (`navigator.clipboard.writeText`), `Send now`, `✕`.
  - `ProjectView` props: drop `onStart`; add `projects`, `settings: ReactNode`, `undelivered: Record<string, string>`, `onSend(projectId, agentId, text)`, `onSendNow(chatId)`, `onDismissUndelivered(chatId)`. Its top bar: `TopBar` title `<project> / <active chat title or "New chat">`, `Segmented` Chat | Editor | Terminal. Chat pane with no active chat → `<PromptBox fixedProject projectId={project.id} …/>`; with an undelivered task for the active chat → `DeliveryBanner` above its tile.
- page.tsx changes:
  - `startChat(projectId, agentId, text)`: `api.startChat` → `addChat(..., { title: titleFromMessage(text) ?? undefined })` → then, not awaited by the UI, `api.deliverFirstMessage(chatId, agentId, text)`; `'timed-out'` or a rejection → `undelivered[chatId] = text`. Removing a chat drops its entry.
  - Home view (`selection.kind === 'home'`): `TopBar` title `New chat` with `Segmented` New chat | Terminal (page `useState<'chat' | 'terminal'>`, Ctrl+N on Home switches to `'terminal'`); chat side is `<PromptBox>` with `projectId = homeProjectId ?? projects[0]?.id ?? null`. Start errors for Home keyed `'home'`.
  - Sidebar `onNewChat` → `homeProjectId` = selected project's id (if any), select Home, Home view `'chat'`. `onNewChatIn(id)` = today's `onNewChat(id)` behaviour. `onSidebarTab` → `setSidebarTab`.
  - One `settings = <SettingsMenu onOpenAgents={() => selectFromSidebar({ kind: 'agents' })} />`, passed to every `TopBar` (Home, projects, Connections — title `Servers`, Agents — title `Agents (SDK)` keeping the `new agent session →` link). Remove `ThemeButton` import and the sidebar `footer`.
  - Keep the "every terminal-owning view stays mounted" comment and behaviour. Adjust `CHAT_HEIGHT` in `ProjectView` only if the new bar height changes it.

- [ ] **Step 1: Failing tests.** DeliveryBanner: Send now / dismiss callbacks, Copy writes text. ProjectView: update `'shows the new-chat screen…'` to find `textbox 'task'`; `'shows the delivery banner over the active chat when its task was not delivered'`; breadcrumb shows `alpha / Fix bug`. HomePage (extend the existing bridge fake with `deliverFirstMessage` and `pasteIntoChat` mocks):

```ts
it('typing a task on Home starts a chat titled after it and delivers the task', ...);
  // type 'fix the resize bug', Enter → startChat('p1','claude'), deliverFirstMessage('chat:…','claude','fix the resize bug'), sidebar shows 'fix the resize bug'
it('a timed-out delivery shows the banner, and Send now pastes and clears it', ...);
it('+ New chat preselects the project that was showing', ...);
it('the settings menu opens Agents (SDK)', ...);
```
Update existing HomePage cases whose names/flows changed (`'opens a folder… new-chat screen'` now asserts the project's PromptBox; `'starting a chat adds Claude · Chat 1…'` now types a task, expecting the task title; Ctrl+T case unchanged in meaning).

- [ ] **Step 2: Run** — `npm test --workspace web` → FAIL on the new cases.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npm test --workspace web`, `npm run typecheck --workspace web` → PASS / clean.
- [ ] **Step 5: Commit** the named files — `feat(web): top bar, Home prompt and first-message delivery`.

---

### Task 8: Live check in the desktop app

**Files:** none unless a fix is needed (any fix gets its own test in the owning task's test file).

- [ ] **Step 1:** `npm test` from the repo root → all suites PASS.
- [ ] **Step 2:** `npm run desktop`. Check: Claude theme on first launch; sidebar matches the approved mockup (`.superpowers/brainstorm/617-*/content/shell-b-v2.html` + Servers tab); ⚙ menu switches theme and scheme and opens Agents; Editor/Terminal toggles keep chats alive.
- [ ] **Step 3:** From Home, send a two-line task to a project Claude has **already trusted** → it appears in Claude's input as one paste and submits. Then to a **new, untrusted folder** → the trust dialog is *not* answered automatically; accept it by hand within 20 s → task delivers; ignore it → banner appears, Send now delivers.
- [ ] **Step 4:** If `? for shortcuts` is not what this Claude version prints, set the marker from a real trace (`desktop/src/pty-trace.ts`), update the Task 2 test, and commit — `fix(desktop): match the installed Claude's input hint`.
- [ ] **Step 5:** `npm run abi:node` so the node test ABI is restored after the Electron run.
