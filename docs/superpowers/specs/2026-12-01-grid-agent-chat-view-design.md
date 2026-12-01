# Grid Agent — claude.ai-style chat view and resuming earlier chats

Date: 2026-12-01 · Branch: `grid-agent-rename` · Status: draft for approval

## Intent

The owner wants chats to *look nice*, like claude.ai, instead of the Claude Code
CLI inside an xterm tile. They chose option **A** from mockups (a real chat view
driven by the Agent SDK, not a chat skin over the CLI and not a prettier
terminal), and then asked to be able to **resume earlier chats**. The resume
mockup was accepted as shown. Mockups: `.superpowers/brainstorm/1133-*/content/`
(`chat-look.html`, option A; `resume-chats.html`).

This reverses the 2026-11-19 shell design's non-goal "no rendered transcript
view" for chats started in chat view. Terminal chats are unchanged.

## Goals

1. **Chat view** for a chat (left mockup in `chat-look.html`):
   - your messages as a bubble on the right;
   - Claude's replies rendered as markdown (headings, lists, tables, inline
     code, syntax-highlighted code blocks with a copy button);
   - words stream in as Claude types (from the existing `stream_event` deltas);
   - each tool call as a one-line card ("📄 Read web/src/…  ✓ ▸"), click to expand
     input and result; a running tool shows "● running";
   - permission requests inline in the transcript: what Claude wants to do (for
     edits, the change), and **Allow / Allow always / Deny**;
   - Claude's questions (`question_request`) as clickable answer choices;
   - the rounded prompt box at the bottom (same look as the Home `PromptBox`),
     with **Stop** while Claude is working;
   - content in a centred column (~640px max), Claude warm theme tokens, works
     in every theme.
2. **New chats open in chat view by default.** The Home screen's agent dropdown
   gets **"Claude (chat)"** first and selected by default; the existing CLI
   agents stay below it labelled "(terminal)". A project's **+** starts a chat
   with whatever the dropdown default is.
3. **Chat-view chats survive app restarts** (they are already stored in SQLite)
   and sit in the sidebar under their project with the same live dot as today.
4. **Earlier chats** (see `resume-chats.html`):
   - under each project in the sidebar, after its open chats, a collapsed
     **"▸ Earlier chats (N)"** row; expanded it lists every Claude Code session
     for that folder, newest first, title + relative age ("2d"), first ~5 shown
     with "Show N more…";
   - a small tag where the session came from: *terminal* (CLI), *VS Code*;
     none for chats made in chat view;
   - sessions already shown as open chats are not repeated in the list;
   - the sidebar's **Search chats** also matches earlier-chat titles;
   - clicking one opens it in chat view: a pill at the top "Started in the
     terminal · 29 Nov, 14:05", the full history drawn as bubbles and tool
     cards, and the prompt box;
   - sending a message continues that session (SDK `resume`) in chat view; a
     **"resumed today"** divider separates old history from the new turns; the
     chat then becomes an open chat in the sidebar;
   - if the session is still live in an open terminal tile, the prompt box is
     replaced by "This chat is open in a terminal · **Go to terminal**".

## Non-goals

- No change to terminal chats, Editor, Terminal, Servers / SSH panes, or the
  sidebar's layout beyond the Earlier chats row.
- No chat view in the plain browser (non-desktop) build beyond what the existing
  `/session` page already does.
- No deleting, renaming or forking earlier sessions from the UI (v1).
- No attachments / images in the prompt box.
- No CLI-only features in chat view (slash commands, `/model`, status line).
- Agents (SDK) page keeps working; restyling it is optional, not a goal.

## Anti-goals (failure even if it "works")

- Two writers on one session: resuming a session the CLI in a terminal tile is
  still writing to.
- A permission request that never shows (stuck agent, no button) — the
  dashboard-stream defect class in project memory: whatever transport the chat
  view actually subscribes to must carry the pending request.
- Losing what the user typed (send while the session is starting, resume fails).
- Unmounting a hidden chat view on view/chat switch and losing scroll position or
  the streaming state (same rule as terminals, see `web/src/app/page.tsx`).
- Breaking stored workspace (`grid-agent.workspace.v1`) or existing chats.
- Silently disabling permission gating beyond the user's own allow rules — see
  the Agent SDK gotchas memory (`settingSources`, single-field parks, parameter
  properties). Saved Agents (SDK) must stay strictly gated.

## Constraints

- Electron + Next.js 15 renderer; data goes through the existing two-transport
  `web/src/lib/api.ts` (IPC bridge in desktop, HTTP in browser) and
  `useSessionStream`. New IPC goes through `channels.ts` / `preload.ts` /
  `bridge.ts`.
- Backend: `Supervisor` + `LiveSession` on `query()` streaming-input mode,
  events normalized in `server/src/normalize.ts`, stored in SQLite.
- Installed `@anthropic-ai/claude-agent-sdk` 0.3.274 provides
  `listSessions({ dir })`, `getSessionMessages(id, { dir })`,
  `getSessionInfo`, and `query({ options: { resume } })`. Read their `.d.ts`
  before coding; do not write shapes from memory.
- Read localStorage in effects, not render (hydration #418).

## Approaches

**What the chat is built on** (owner chose, from mockups):
- **A — chat view on the Agent SDK backend. Chosen.** Reuses supervisor,
  normalizer, permission and question flow and the `/session` components; only
  approach where permission prompts look like claude.ai.
- B — chat view drawn from the CLI's session file with typing pasted into the
  terminal: rejected, permission prompts and questions still need the terminal,
  and it breaks when the CLI's file format changes.
- C — restyle the xterm: rejected, still looks like a terminal.

**Earlier chats scope** (owner accepted the mockup): every Claude Code session
for the folder, from any client, not only ones started in Grid Agent — the SDK
lists them all from the same store for free.

## Decided details

- **User messages must be recorded.** Today the event stream has no user-message
  event, so a restart would lose your bubbles. Add a `user_message` event type
  (first prompt and every `say`) persisted like other events.
- **History of external sessions** is read with `getSessionMessages` and mapped
  to the same render model as `GridAgentEvent` (text, tool use, tool result,
  user message) so one transcript component draws both.
- **Resuming an external session** creates a Grid Agent session whose
  `sdkSessionId` comes from resume (today `resumeOf` only accepts a Grid Agent
  parent id; extend `StartInput` to accept a raw SDK session id).
- **Chat-view chats need no saved Agent.** "Claude (chat)" runs in the
  project folder with defaults (default model, default permission mode);
  today `start()` requires `agentId` (NOT NULL FK), so add an implicit
  built-in agent row or equivalent.
- **Chat-view chats follow the project's Claude Code rules, same as the
  terminal (owner decided, option c).** Load the user's and project's settings
  (`settingSources` including `'project'`, so `CLAUDE.md` and
  `permissions.allow` rules apply). Commands already allowed run without a
  card; everything else reaches `canUseTool` and shows Allow / Deny. This is a
  **deliberate** change for the "Claude (chat)" configuration only: existing
  saved Agents (SDK) keep `settingSources: []`, and the tripwire tests in
  `server/test/live-session.test.ts` are updated to assert exactly that split
  (strict for saved agents, project rules for chat view) rather than removed.
  Still read the SDK gotchas memory: a gating path must not be disabled by
  accident beyond the rules the user wrote.
- **Allow always** writes the rule the way the CLI does (the SDK's
  `updatedPermissions` / permission suggestions, destination the project's
  local settings), so it applies to terminal chats too. Read the installed
  SDK's `PermissionResult` and `canUseTool` suggestion types first.
- **Stop interrupts the current turn only** (claude.ai behaviour); the session
  stays open for the next message. Needs an interrupt-only path next to
  today's `stop()` *(design call)*.
- **One sidebar chat across restarts and resumes** *(design call)*: after a
  restart, Stop-ended or errored session, sending continues it via resume (new
  session row with parent link, as `resumeOf` does today). The workspace chat
  follows the chain and the transcript draws the whole chain as one history,
  with a "resumed <day>" divider at each resume point. The live dot reflects
  the newest session in the chain.
- Workspace `Chat` gains a kind (`'terminal' | 'sdk'`, absent = terminal for
  stored layouts). The prune-against-live-shells step must not drop sdk chats.

## Left to the builder

- Markdown + highlighting libraries (pick lightweight, check versions in
  `web/package.json`; no CDN).
- How "still open in a terminal" is detected (e.g. match the session's cwd and
  recent modification against open terminal chats, or whatever the CLI exposes);
  when unsure, show the warning rather than allow a second writer.
- Source tag mapping (CLI vs VS Code vs SDK) from what session files expose;
  omit the tag when unknown.
- Paging/caching for long Earlier lists and large histories.
- Exact card copy, icons, spacing within the mockups' look.
- Whether the old `/session` page reuses the new chat view component.
