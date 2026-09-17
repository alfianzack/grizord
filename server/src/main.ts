import { serve } from '@hono/node-server';
import { openDb } from './db/index.ts';
import { Bus } from './bus.ts';
import { Supervisor } from './supervisor.ts';
import { createApp } from './app.ts';
import { realQuery } from './sdk.ts';

const db = openDb(process.env.ROWAN_DB ?? 'rowan.db');
const bus = new Bus();
const supervisor = new Supervisor(db, bus, realQuery);

const recovered = supervisor.recoverStaleSessions();
if (recovered) console.log(`Marked ${recovered} stale session(s) as interrupted.`);

// The SDK warns once if it thinks canUseTool is shadowed. Rowan never sets
// allowedTools, so this should not fire; log it loudly if it ever does.
process.on('warning', (w: Error & { code?: string }) => {
  if (w.code === 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') {
    console.error('PERMISSION PROMPTS ARE BEING BYPASSED:', w.message);
  }
});

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: createApp({ db, bus, supervisor }).fetch, port });
console.log(`Rowan backend listening on http://localhost:${port}`);
