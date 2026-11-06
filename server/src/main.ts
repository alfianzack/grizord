import { serve } from '@hono/node-server';
import { openDb } from './db/index.ts';
import { Bus } from './bus.ts';
import { Supervisor } from './supervisor.ts';
import { createApp } from './app.ts';
import { realQuery } from './sdk.ts';

const db = openDb(process.env.GRID_AGENT_DB ?? 'grid-agent.db');
const bus = new Bus();
const supervisor = new Supervisor(db, bus, realQuery);

const recovered = supervisor.recoverStaleSessions();
if (recovered) console.log(`Marked ${recovered} stale session(s) as interrupted.`);

// The SDK warns once if it thinks canUseTool is shadowed. Grid Agent never sets
// allowedTools, so this should not fire; log it loudly if it ever does.
process.on('warning', (w: Error & { code?: string }) => {
  if (w.code === 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') {
    console.error('PERMISSION PROMPTS ARE BEING BYPASSED:', w.message);
  }
});

const port = Number(process.env.PORT ?? 8787);
const server = serve({ fetch: createApp({ db, bus, supervisor }).fetch, port });

// Ctrl-C would otherwise orphan every SDK child process. stopAll() settles any
// parked permission and interrupts each query before we exit.
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received, stopping live sessions...`);
    void supervisor.stopAll()
      .catch((err: unknown) => console.error('stopAll failed:', err))
      .finally(() => {
        server.close();
        process.exit(0);
      });
  });
}
console.log(`Grid Agent backend listening on http://localhost:${port}`);
