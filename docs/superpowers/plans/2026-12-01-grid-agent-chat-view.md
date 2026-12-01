# Chat View and Earlier Chats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New chats open in a claude.ai-style chat view on the Agent SDK backend, survive restarts, and any earlier Claude Code session for a project can be opened and continued there.

**Architecture:** The server's `Supervisor`/`LiveSession` gain a built-in "chat" agent that loads project settings, a recorded `user_message` event, turn-only interrupt, "Allow always", and resume from a raw SDK session id. A new `server/src/earlier.ts` lists and reads Claude Code sessions through the SDK. Desktop main exposes these as IPC data ops keyed by project id; the web renders them with a new `ChatView` (markdown, tool cards, inline permission/question prompts) driven by a pure `buildChatItems` model, and the sidebar lists earlier chats per project.

**Tech Stack:** TypeScript, `@anthropic-ai/claude-agent-sdk` 0.3.274, better-sqlite3, Electron IPC, Next.js 15 / React 19, Tailwind 4, vitest + Testing Library; new web deps `react-markdown`, `remark-gfm`, `rehype-highlight`.

**Spec:** `docs/superpowers/specs/2026-12-01-grid-agent-chat-view-design.md`

## Global Constraints

- Built-in chat agent id: `grid-agent-chat`, name `Claude (chat)`, model `''` (empty = SDK default; `LiveSession` omits `model` when empty), `permissionMode: 'default'`, `disallowedTools: []`.
- Chat agent sessions: `settingSources: ['user', 'project', 'local']`. Every other agent: `settingSources: []` (unchanged). `allowedTools` is never set, for any agent.
- Renderer-side agent id for chat view: `claude-chat`, label `Claude (chat)`, listed first and default; CLI agents relabelled `"<label> (terminal)"`.
- The renderer never sends a folder path: chat ops take a project id and main resolves the cwd (existing `projectCwd` rule).
- Markdown must not render raw HTML (no `rehype-raw`); links open externally via the existing `openInOS` bridge or not at all.
- Read localStorage only in effects (hydration #418). Hidden chat views stay mounted (`hidden` attribute), never unmounted on switch.
- Stored layouts in `grid-agent.workspace.v1` without the new `Chat` fields must still load (absent `kind` = `'terminal'`).
- Read the installed SDK `.d.ts` for `CanUseTool`, `PermissionResult`, `PermissionUpdate`, `SessionMessage`, `SDKSessionInfo`, `listSessions`, `getSessionMessages` before coding against them.

## Review Focus

1. **Continue a chat whose last session died before `init`** (no `sdkSessionId`, e.g. app quit while starting): sending must start a fresh session in the chain, not throw "no sdk session id". Test in Task 4.
2. **A permission request arrives while that chat is hidden** (other chat or Editor on screen): switching back must show the Allow/Deny prompt, read from the summaries stream. Test in Task 10.
3. **Huge tool results in an old session** (multi-MB file reads): the tool card must cap the shown result at 20 000 chars with "… (truncated)". Test in Task 8.
4. **An earlier chat deleted or moved after the list loaded**: opening shows "This chat's history could not be found." and the prompt box still works (a failed resume shows its error in the chat and keeps the typed text). Test in Task 11.
5. **Double Enter / double click on Send** for a chat with no live session: exactly one session starts. Test in Task 10.

---

### Task 1: Record what the user typed (`user_message` event)

**Files:**
- Modify: `shared/src/types.ts` (add `'user_message'` to `GridAgentEventType`)
- Modify: `server/src/live-session.ts` (`start()`, `say()`)
- Test: `server/test/live-session.test.ts`

**Interfaces:**
- Produces: event `{ type: 'user_message', payload: { text: string } }`, persisted, published on the bus, one per prompt (the start prompt and each accepted `say`).

- [ ] **Step 1: Write the failing tests** in `live-session.test.ts`:
  - `records the start prompt as a user_message event` — after `start()`, `listEvents(db, id, 0)[0]` is `{ type: 'user_message', payload: { text: <prompt> } }`.
  - `records each accepted say as a user_message, and nothing for a refused one` — `say('two')` adds `{ text: 'two' }`; after the session finishes, `say('x')` returns false and no new `user_message` row exists.
- [ ] **Step 2: Run** `npm test --workspace server -- live-session` — expected FAIL (no such event).
- [ ] **Step 3: Implement** — add the type; in `start()` and in `say()` (only when it returns true) call `this.#record('user_message', { text })` right after pushing to the queue.
- [ ] **Step 4: Run** `npm test --workspace server` — expected PASS (all server tests).
- [ ] **Step 5: Commit** `feat(server): record user messages as events`

---

### Task 2: Built-in chat agent that follows project rules

**Files:**
- Create: `server/src/chat-agent.ts`
- Modify: `server/src/live-session.ts` (options block in `start()`)
- Modify: `server/src/db/agents.ts` (`listAgents` hides the built-in)
- Modify: `desktop/src/backend.ts` (constructor calls `ensureChatAgent`)
- Test: `server/test/live-session.test.ts`, `server/test/agents.test.ts`

**Interfaces:**
- Produces: `export const CHAT_AGENT_ID = 'grid-agent-chat'`; `export function ensureChatAgent(db: Database): Agent` (idempotent insert of the row in Global Constraints; returns it); `export function isChatAgent(agent: Agent): boolean`.
- `listAgents(db)` excludes `CHAT_AGENT_ID`; `getAgent(db, CHAT_AGENT_ID)` still returns it.

- [ ] **Step 1: Write the failing tests.** Replace the single `settingSources` tripwire with two:
  - `saved agents keep settingSources [] so on-disk allow rules cannot bypass canUseTool` (existing agent fixture → `[]`).
  - `the chat agent loads user, project and local settings` (agent from `ensureChatAgent` → `['user','project','local']`).
  - `never sets allowedTools` stays and is run for both agents.
  - `omits model when the agent's model is empty` → `options` has no `model` key for the chat agent.
  - In `agents.test.ts`: `ensureChatAgent is idempotent and hidden from listAgents` (call twice, one row via `getAgent`, absent from `listAgents`).
- [ ] **Step 2: Run** `npm test --workspace server -- live-session agents` — expected FAIL.
- [ ] **Step 3: Implement.** `settingSources: isChatAgent(agent) ? ['user','project','local'] : []`; keep and update the long comment so it explains the split and points at the spec's option (c). `model` only when non-empty. Backend constructor: `ensureChatAgent(this.db)` after `openDb`.
- [ ] **Step 4: Run** `npm test --workspace server && npm test --workspace desktop -- backend` — expected PASS.
- [ ] **Step 5: Commit** `feat(server): built-in chat agent that loads project settings`

---

### Task 3: "Allow always" and turn-only interrupt

**Files:**
- Modify: `shared/src/types.ts` (`PendingRequest.canAlwaysAllow: boolean`)
- Modify: `server/src/live-session.ts` (`Park.suggestions`, `resolvePermission`, new `interrupt()`)
- Modify: `desktop/src/backend.ts` (`decidePermission` gains `always`, new `interrupt`)
- Modify: `server/src/routes/sessions.ts` (`/:id/permission` reads `always`; new `POST /:id/interrupt`)
- Test: `server/test/permission.test.ts`, `server/test/live-session.test.ts`, `desktop/test/backend.test.ts`

**Interfaces:**
- `resolvePermission(requestId: string, decision: 'allow'|'deny', message?: string, always?: boolean): boolean` — with `always && decision==='allow'` the result is `{ behavior:'allow', updatedInput, updatedPermissions: park.suggestions }`; `permission_resolved` payload gains `always: boolean`.
- `PendingRequest.canAlwaysAllow` = `suggestions.length > 0`.
- `LiveSession.interrupt(): Promise<boolean>` — false when finished; otherwise settles every park as deny (`'Interrupted by operator'`), calls `handle.interrupt()`, sets state `awaiting_input`, keeps the input queue open so `say()` still works.
- `Backend.decidePermission(sessionId, requestId, decision, message?, always?)`, `Backend.interrupt(sessionId): Promise<void>`.

- [ ] **Step 1: Write the failing tests.**
  - `allow always passes the SDK's suggestions back as updatedPermissions` — fake `canUseTool` call with `suggestions: [{ type:'addRules', rules:[{toolName:'Bash', ruleContent:'npm test'}], behavior:'allow', destination:'localSettings' }]`; resolve with `always=true`; the promise resolves with exactly those `updatedPermissions`.
  - `plain allow sends no updatedPermissions`.
  - `canAlwaysAllow is false when the SDK offered no suggestions`.
  - `interrupt settles parks before interrupting, keeps the session open, and say still delivers` — assert FakeQuery `actions` order (settle then interrupt), `state === 'awaiting_input'`, `ended === false`, `say('next')` returns true and reaches `sentMessages`.
  - Backend: `interrupt on an ended session throws 'session has already ended'`.
- [ ] **Step 2: Run** `npm test --workspace server -- permission live-session` — expected FAIL.
- [ ] **Step 3: Implement** — store `opts.suggestions ?? []` on the park; widen the local `PermissionResult` type to include `updatedPermissions?: unknown[]`.
- [ ] **Step 4: Run** `npm test --workspace server && npm test --workspace desktop` — expected PASS.
- [ ] **Step 5: Commit** `feat(server): allow-always and interrupt-only stop`

---

### Task 4: Chat sessions, resume from a raw SDK id, and chain history

**Files:**
- Modify: `server/src/supervisor.ts` (`StartInput.resumeSdkSessionId`, fresh start when parent lacks an sdk id for chat agent)
- Create: `server/src/chat-history.ts`
- Modify: `shared/src/types.ts` (`ChatSegment`)
- Modify: `desktop/src/backend.ts` (`startChatSession`, `chatHistory`)
- Test: `server/test/supervisor.test.ts`, `server/test/chat-history.test.ts`

**Interfaces:**
- `StartInput` adds `resumeSdkSessionId?: string` (mutually exclusive with `resumeOf`/`forkOf`; throws if combined). When given: `resume = resumeSdkSessionId`, origin `'resumed'`, and the supervisor appends `state` event `{ subtype: 'resumed_from', sdkSessionId }` as the session's first event (before the `user_message`).
- When `resumeOf` names a parent with no `sdkSessionId` **and** the agent is the chat agent: start without `resume`, still linking `parentSessionId` (Review Focus 1). Saved agents keep the existing throw.
- `export interface ChatSegment { session: Session; events: GridAgentEvent[]; resumedFromSdk: string | null }` — defined in `shared/src/types.ts`
- `export function chainOf(db, sessionId: string): Session[]` — root first, following `parent_session_id`.
- `export function chatHistory(db, sessionId: string): ChatSegment[]` — one segment per chain session; `resumedFromSdk` read from that session's `resumed_from` event.
- `Backend.startChatSession(input: { cwd: string; prompt: string; parentSessionId?: string; resumeSdkSessionId?: string }): Session` — uses `CHAT_AGENT_ID`; `prompt` must be non-empty.
- `Backend.chatHistory(sessionId: string): ChatSegment[]`.

- [ ] **Step 1: Write the failing tests.**
  - `resumeSdkSessionId passes resume through and records resumed_from first`.
  - `continuing a chat whose parent never got an sdk id starts fresh and keeps the parent link` (Review Focus 1).
  - `a saved agent resuming such a parent still throws`.
  - `chainOf walks parents root-first`; `chatHistory returns one segment per session with its events and resumedFromSdk`.
- [ ] **Step 2: Run** `npm test --workspace server -- supervisor chat-history` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace server && npm test --workspace desktop` — expected PASS.
- [ ] **Step 5: Commit** `feat(server): chat sessions that resume and chain`

---

### Task 5: Earlier Claude Code sessions for a folder

**Files:**
- Create: `server/src/earlier.ts`
- Modify: `shared/src/types.ts` (`EarlierChat`, `EarlierSource`)
- Modify: `desktop/src/backend.ts` (`listEarlierChats`, `earlierHistory`)
- Test: `server/test/earlier.test.ts`

**Interfaces:**
- `export type EarlierSource = 'terminal' | 'vscode' | null`
- `export interface EarlierChat { sdkSessionId: string; title: string; lastModified: number; createdAt: number | null; source: EarlierSource; gridSessionId: string | null }` — `title` = `customTitle ?? summary`; `gridSessionId` = newest `session.id` whose `sdk_session_id` matches, else null.
- `export interface EarlierDeps { listSessions: typeof listSessions; getSessionMessages: typeof getSessionMessages; readHead: (sdkSessionId: string, cwd: string) => string | null }` — injected; `realEarlierDeps` wires the SDK and a `readHead` that reads the first 64 KiB of `~/.claude/projects/<encoded>/<id>.jsonl`, where `<encoded>` = cwd with every character outside `[A-Za-z0-9]` replaced by `-` (matches `C:\Users\…\grizord` → `C--Users-…-grizord`); null on any error.
- `export async function listEarlierChats(db, deps, cwd: string): Promise<EarlierChat[]>` — `listSessions({ dir: cwd })`, newest first by `lastModified`. `source` from the first `"entrypoint":"…"` in `readHead`: `cli` → `'terminal'`, `claude-vscode` → `'vscode'`, anything else or missing → null.
- `export async function earlierHistory(deps, sdkSessionId: string, cwd: string): Promise<GridAgentEvent[]>` — maps `getSessionMessages(id, { dir: cwd })` in order: assistant messages through the existing `normalize()`; user messages whose content is a string or contains `text` blocks → `user_message { text }` (skip ones that are only `tool_result`, which go through `normalize()` as `tool_result`); `seq` = 1..n, `ts` = 0. Empty array when the session is not found.

- [ ] **Step 1: Write the failing tests** (fake deps):
  - `lists newest first with customTitle preferred over summary`.
  - `maps entrypoint cli and claude-vscode to source tags, and unknown to null`.
  - `links a session already in the DB through gridSessionId`.
  - `earlierHistory turns user text, assistant text, tool_use and tool_result into events in order`.
  - `earlierHistory returns [] for an unknown session`.
  - `encodes a Windows cwd the way Claude Code names project folders` (pure helper `projectDirName(cwd)`).
- [ ] **Step 2: Run** `npm test --workspace server -- earlier` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace server` — expected PASS.
- [ ] **Step 5: Commit** `feat(server): list and read earlier Claude Code sessions`

---

### Task 6: IPC and web API for chat ops

**Files:**
- Modify: `desktop/src/main.ts` (`dispatch` cases), `desktop/src/channels.ts` (`DataOp` union), `desktop/src/workspace-service.ts` (export `projectCwd`)
- Modify: `web/src/lib/api.ts`
- Test: `web/test/api.test.ts`, `desktop/test/workspace-service.test.ts`

**Interfaces (renderer → main data ops; project ids resolved to cwd in main via `projectCwd`):**
- `startChatSession(projectId: string, input: { prompt: string; parentSessionId?: string; resumeSdkSessionId?: string }) → Session`
- `chatHistory(sessionId: string) → ChatSegment[]` (`ChatSegment` from `shared/src/types.ts`, Task 4)
- `listEarlierChats(projectId: string) → EarlierChat[]`
- `earlierHistory(projectId: string, sdkSessionId: string) → GridAgentEvent[]`
- `interrupt(sessionId: string) → void`
- `decidePermission(id, requestId, decision, message?, always?)` — `always` appended as the 5th arg.
- `api.*` gains the same names; browser (HTTP) fallback throws `ApiError(501, 'only in the desktop app')` for the four new chat ops; `interrupt` and `always` go through HTTP routes from Task 3.

- [ ] **Step 1: Write the failing tests** in `web/test/api.test.ts`: each new op calls `bridge.data.call` with the op name and args in order; `decidePermission(..., true)` passes `always` 5th. In `workspace-service.test.ts`: `projectCwd refuses an unknown project` (now exported).
- [ ] **Step 2: Run** `npm test --workspace web -- api && npm test --workspace desktop -- workspace-service` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` (root) — expected PASS; `npm run typecheck --workspace web && npm run typecheck --workspace server` clean.
- [ ] **Step 5: Commit** `feat(desktop): chat operations over IPC`

---

### Task 7: Markdown renderer

**Files:**
- Modify: `web/package.json` (add `react-markdown@^10.1.0`, `remark-gfm@^4.0.1`, `rehype-highlight@^7.0.2`; run `npm install` at root)
- Create: `web/src/components/Markdown.tsx`
- Modify: `web/src/app/globals.css` (code-highlight token colours via theme variables, light and dark)
- Test: `web/test/Markdown.test.tsx`

**Interfaces:**
- `export function Markdown({ text }: { text: string }): JSX.Element` — GFM (tables, task lists), fenced code highlighted, each code block with a `Copy` button (writes via `navigator.clipboard.writeText`, label flips to `Copied` for 1.5 s), inline `code` styled, links rendered as buttons calling `getBridge()?.app.openInOS(href)` only for `http(s):` URLs, otherwise plain text.

- [ ] **Step 1: Write the failing tests:** renders `# Title` as a heading; renders a GFM table; a ```` ```ts ```` block gets a `Copy` button that copies the code; `<script>alert(1)</script>` appears as text, no `script` element; a `javascript:` link is not clickable.
- [ ] **Step 2: Run** `npm test --workspace web -- Markdown` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace web -- Markdown` — expected PASS.
- [ ] **Step 5: Commit** `feat(web): markdown renderer for chat replies`

---

### Task 8: Chat item model and transcript components

**Files:**
- Create: `web/src/lib/chat-items.ts`
- Create: `web/src/components/chat/ChatTranscript.tsx`, `chat/ToolCard.tsx`, `chat/PermissionPrompt.tsx`, `chat/QuestionPrompt.tsx`
- Test: `web/test/chat-items.test.ts`, `web/test/ChatTranscript.test.tsx`

**Interfaces:**
- `export type ChatItem =`
  `| { kind: 'from'; key: string; source: EarlierSource; at: number | null }`
  `| { kind: 'divider'; key: string; at: number }`
  `| { kind: 'user'; key: string; text: string }`
  `| { kind: 'assistant'; key: string; text: string }`
  `| { kind: 'tool'; key: string; toolName: string; input: Record<string, unknown>; result: { isError: boolean; content: unknown } | null }`
  `| { kind: 'resolved'; key: string; text: string }`
  `| { kind: 'error'; key: string; text: string }`
- `export function buildChatItems(args: { earlier: GridAgentEvent[] | null; earlierSource: EarlierSource; earlierAt: number | null; segments: ChatSegment[]; liveEvents: GridAgentEvent[] }): ChatItem[]`
  - `earlier` (external history) first, preceded by a `from` item; then each segment's events. A `divider` (`at` = segment `session.startedAt`) goes before every segment after the first, and before the first segment when `earlier` is non-empty.
  - `liveEvents` (current session's stream) are merged into the last segment de-duplicated by `seq`.
  - `tool_result` attaches to its `tool_use` by `toolUseId`; `permission_resolved` → `resolved` "Allowed <tool>" / "Allowed <tool> always" / "Denied <tool> — <message>"; `error` and `state` with `state:'error'` → `error`; `turn_result`, `stream_event`, `*_request`, other `state` → nothing.
- `ChatTranscript({ items, liveText, pending, busy, onDecide, onAnswer })` — centred column `max-w-[640px]`; user = right bubble (`rounded-[14px_14px_4px_14px] bg-[var(--color-panel)]`); assistant = `✻` + `<Markdown>`; `liveText` shown as a streaming assistant item; `pending` renders `PermissionPrompt` / `QuestionPrompt` at the end.
- `ToolCard({ item })` — one line `icon toolName summary` + `✓`/`error`/`● running`; click expands input (via `InputView`) and result text capped at 20 000 chars + `… (truncated)` (Review Focus 3).
- `PermissionPrompt({ request, busy, onDecide(requestId, decision, message?, always?) })` — header "Claude wants to use <tool>", `InputView`, buttons **Allow**, **Allow always** (only when `request.canAlwaysAllow`), **Deny**.
- `QuestionPrompt` — reuses `QuestionCard`'s logic restyled (extract shared hook `useQuestionAnswers` from `QuestionCard.tsx` rather than copying).

- [ ] **Step 1: Write the failing tests** for `buildChatItems`: ordering with earlier + two segments (from, items, divider, items, divider, items); live events merged without duplicates; tool result pairing; resolved texts incl. "always"; ignores turn_result/stream_event. For components: user bubble and markdown assistant render; `Allow always` hidden when `canAlwaysAllow` false and calls `onDecide(id,'allow',undefined,true)` when shown; tool result over 20 000 chars shows `… (truncated)`.
- [ ] **Step 2: Run** `npm test --workspace web -- chat-items ChatTranscript` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace web` — expected PASS (incl. existing `QuestionCard` tests after the hook extraction).
- [ ] **Step 5: Commit** `feat(web): chat transcript model and components`

---

### Task 9: Workspace state for chat-view chats

**Files:**
- Modify: `web/src/lib/workspace.ts`
- Test: `web/test/workspace.test.ts`

**Interfaces:**
- `Chat` gains optional `kind?: 'terminal' | 'sdk'`, `sessionId?: string | null` (newest grid session in the chain; null before the first send), `resumeSdkSessionId?: string` (earlier chat not yet continued), `earlierSource?: EarlierSource`, `startedAt?: number`.
- `export function chatKind(c: Chat): 'terminal' | 'sdk'` (absent → `'terminal'`).
- `addChat` accepts those fields; terminal chats get `startedAt: Date.now()` set by the caller.
- `export function setChatSession(s, chatId: string, sessionId: string): WorkspaceState` — sets `sessionId`, clears `resumeSdkSessionId`.
- `reconcileShells` and `shellsOf` ignore sdk chats (they are not shells): never dropped for not being live, never killed on project removal.
- `isChat` accepts the new optional fields with correct types and still accepts old stored chats.

- [ ] **Step 1: Write the failing tests:** old stored chat (no kind) loads and is `'terminal'`; `reconcileShells` keeps an sdk chat with no live shell; `shellsOf` excludes sdk chats; `setChatSession` sets id and clears `resumeSdkSessionId`; a stored chat with `kind: 'bogus'` makes the layout fall back like other invalid data.
- [ ] **Step 2: Run** `npm test --workspace web -- workspace` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace web -- workspace` — expected PASS.
- [ ] **Step 5: Commit** `feat(web): workspace state for chat-view chats`

---

### Task 10: `useChatSession` hook and `ChatView`

**Files:**
- Create: `web/src/lib/useChatSession.ts`
- Create: `web/src/components/chat/ChatView.tsx`, `chat/ChatComposer.tsx`
- Test: `web/test/useChatSession.test.tsx`, `web/test/ChatView.test.tsx`

**Interfaces:**
- `useChatSession(args: { projectId: string; chat: Chat; summary: SessionSummary | null; onSession: (sessionId: string) => void })` returns `{ items: ChatItem[]; liveText: string; pending: PendingRequest | null; working: boolean; sending: boolean; error: string | null; send(text: string): Promise<boolean>; stop(): void; decide(...); answer(...) }`.
  - Loads `api.chatHistory(chat.sessionId)` when set; else, when `resumeSdkSessionId` is set, `api.earlierHistory(projectId, id)`; subscribes `useSessionStream(chat.sessionId)` for live events.
  - `pending` comes from `summary.pendingRequest` (the summaries stream — Review Focus 2; never from the per-session stream).
  - `working` = summary state in `starting | running | awaiting_permission`.
  - `send`: guarded by an in-flight ref (Review Focus 5). Live (summary exists and `endedAt === null`) → `api.say`. Otherwise → `api.startChatSession(projectId, { prompt, parentSessionId: chat.sessionId ?? undefined, resumeSdkSessionId: chat.resumeSdkSessionId })` then `onSession(session.id)`. Returns false and sets `error` on failure (caller keeps the text).
  - `stop` → `api.interrupt(chat.sessionId)`.
- `ChatComposer({ busy, working, disabledReason?: ReactNode, onSend(text): Promise<boolean>, onStop })` — rounded box like `PromptBox` (Enter sends, Shift+Enter newline, IME guard copied from `PromptBox`), clears only when `onSend` resolves true; shows **Stop** instead of send while `working`; `disabledReason` replaces the box (used for the terminal lock).
- `ChatView({ projectId, chat, summary, inTerminal: boolean, onSession, onGoToTerminal })` — `ChatTranscript` in a scroll area pinned to bottom while new content arrives (unless the user scrolled up), `ChatComposer` docked at the bottom; `inTerminal` → `disabledReason` "This chat is open in a terminal" + **Go to terminal** button.

- [ ] **Step 1: Write the failing tests** (mock `api` and `useSessionStream`):
  - `pending request shows from the summary even when the stream has none` (Review Focus 2).
  - `two quick sends with no live session start exactly one session` (Review Focus 5).
  - `send on a live session uses say`; `send on an ended session continues with parentSessionId`; `send on an earlier chat passes resumeSdkSessionId` and calls `onSession`.
  - `a failed send keeps the text and shows the error`.
  - `Stop calls interrupt`; `inTerminal shows Go to terminal and no text box`.
- [ ] **Step 2: Run** `npm test --workspace web -- useChatSession ChatView` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace web` — expected PASS.
- [ ] **Step 5: Commit** `feat(web): chat view with composer and live session`

---

### Task 11: Wire chat view into Home, projects and the sidebar dot

**Files:**
- Modify: `web/src/app/page.tsx` (`startChat`, `newChatIn`, agents list, `closeShell`, live ids)
- Modify: `web/src/components/ProjectView.tsx` (render `ChatView` for sdk chats)
- Modify: `web/src/components/PromptBox.tsx` (default agent = first in list, not first installed CLI)
- Test: `web/test/HomePage.test.tsx`, `web/test/ProjectView.test.tsx`, `web/test/PromptBox.test.tsx`

**Interfaces:**
- Renderer agents = `[{ id: 'claude-chat', label: 'Claude (chat)', installed: true }, ...cliAgents.map(a => ({ ...a, label: `${a.label} (terminal)` }))]`.
- `startChat(key, projectId, 'claude-chat', text)`: blank text → `addChat` sdk chat with `sessionId: null`, title `Claude · Chat N`; non-blank → `api.startChatSession(projectId, { prompt: text })` then `addChat` sdk chat with `sessionId`, title `titleFromMessage(text)`. Errors land on the prompt box as today.
- `newChatIn` picks `claude-chat`.
- Live dot: an sdk chat is live when its summary (from `useDashboardStream`) has `endedAt === null`; `liveChatIds` = shell-live ids ∪ those.
- Closing an sdk chat removes it from the workspace and calls `api.stop(sessionId)` only if live (no shell kill).
- `ProjectView` renders `ChatView` for `chatKind(chat) === 'sdk'`, existing tile otherwise; summary for each chat passed from page via `summaries.find(s => s.id === chat.sessionId)`.

- [ ] **Step 1: Write the failing tests:** Home dropdown lists `Claude (chat)` first and selected, CLI entries end with `(terminal)`; sending from Home with `Claude (chat)` calls `startChatSession` and shows a `ChatView` (not a terminal tile); project `+` creates an sdk chat with no session and an empty composer; an sdk chat whose summary is live shows a green dot; earlier-chat open with missing history shows "This chat's history could not be found." with the composer enabled (Review Focus 4, using `earlierHistory` → `[]`).
- [ ] **Step 2: Run** `npm test --workspace web -- HomePage ProjectView PromptBox` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace web` — expected PASS.
- [ ] **Step 5: Commit** `feat(web): new chats open in chat view`

---

### Task 12: Earlier chats in the sidebar

**Files:**
- Modify: `web/src/components/Sidebar.tsx` (new `EarlierChats` section per expanded project)
- Modify: `web/src/app/page.tsx` (fetch, open)
- Test: `web/test/Sidebar.test.tsx`, `web/test/HomePage.test.tsx`

**Interfaces:**
- `SidebarProps` gains `earlier: Record<string, EarlierChat[] | undefined>`, `onLoadEarlier(projectId)`, `onOpenEarlier(projectId, chat: EarlierChat)`.
- Under each open project, after its chats: `▸ Earlier chats (N)` (collapsed by default; per-project open state is local component state). Expanding calls `onLoadEarlier` once (page caches; re-fetch when the project is re-expanded after 60 s). Rows: title (truncate), source tag `terminal` / `VS Code` (none for null), relative age via existing `web/src/lib/format.ts` (add `relativeAge(ms, now)` → `now`/`5m`/`3h`/`2d`/`1w` if missing). First 5 rows, then `Show N more…` reveals all.
- Rows whose `gridSessionId` equals an open chat's `sessionId` are hidden.
- Search: the query also filters earlier rows by title and auto-expands the section when it has matches (only for lists already loaded).
- `onOpenEarlier`: if `gridSessionId` → `addChat` sdk chat with `sessionId: gridSessionId`; else `addChat` sdk chat with `sessionId: null`, `resumeSdkSessionId`, `earlierSource`, title = `chat.title` capped by `titleFromMessage`.
- `inTerminal` for `ChatView` (passed by page): the chat has `resumeSdkSessionId`, and some live terminal chat in the same project has `(startedAt ?? 0) <= earlier.lastModified`.

- [ ] **Step 1: Write the failing tests:** collapsed row shows count and loads on expand; 7 rows show 5 + `Show 2 more…`; tags render `terminal` / `VS Code`; a row already open as a chat is hidden; search matches an earlier title; opening an external one adds an sdk chat with `resumeSdkSessionId`; `inTerminal` true when a live terminal chat started before `lastModified`, false when none.
- [ ] **Step 2: Run** `npm test --workspace web -- Sidebar HomePage` — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` (root) and `npm run typecheck` in `server`, `web`, `desktop` — expected PASS / clean.
- [ ] **Step 5: Commit** `feat(web): earlier chats in the sidebar`

---

### Task 13: Live check in the desktop app

**Files:** none new (fix-ups only, committed with the fix).

- [ ] **Step 1:** `npm run desktop`. Start a chat from Home with `Claude (chat)` asking "list the files in this folder and show package.json's name in a code block". Expected: bubble, streaming markdown reply, tool cards, a permission prompt for anything not already allowed in `.claude/settings*.json`.
- [ ] **Step 2:** Click **Allow always** on a Bash prompt; confirm the rule landed in `<project>/.claude/settings.local.json`, and the same command no longer prompts.
- [ ] **Step 3:** Press **Stop** mid-reply; send another message; it continues in the same chat.
- [ ] **Step 4:** Quit and relaunch; the chat is in the sidebar with its history; send a message — a "resumed" divider appears and Claude remembers the earlier turns.
- [ ] **Step 5:** Expand **Earlier chats** on this project; open a terminal-tagged session; history renders; send a message and it continues. With a terminal chat open in the project, an older session opened from Earlier shows **Go to terminal**.
- [ ] **Step 6:** Commit any fixes as `fix(...)` with what the live check found.
