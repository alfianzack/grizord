# Rowan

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

- Design: `docs/superpowers/specs/2026-09-17-rowan-agent-monitoring-design.md`
- Backend plan: `docs/superpowers/plans/2026-09-17-rowan-backend-control-plane.md`
- UI plan: `docs/superpowers/plans/2026-09-17-rowan-web-ui.md`
