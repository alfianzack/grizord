/**
 * Live smoke test. Spawns a REAL Claude session and spends real tokens.
 * Run manually: npm run smoke --workspace server
 * Requires working Claude credentials (ANTHROPIC_API_KEY or `ant auth login`).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.ts';
import { createAgent } from '../src/db/agents.ts';
import { getSession } from '../src/db/sessions.ts';
import { listEvents } from '../src/db/events.ts';
import { Bus } from '../src/bus.ts';
import { Supervisor } from '../src/supervisor.ts';
import { realQuery } from '../src/sdk.ts';

const workdir = mkdtempSync(join(tmpdir(), 'grid-agent-smoke-'));
const db = openDb(':memory:');
const bus = new Bus();
const supervisor = new Supervisor(db, bus, realQuery);

const agent = createAgent(db, {
  name: 'smoke', description: null, cwd: workdir, systemPrompt: null,
  model: 'claude-opus-5', disallowedTools: [], permissionMode: 'default', maxTurns: 3,
});

const session = supervisor.start({
  agentId: agent.id,
  prompt: 'Reply with exactly the word GRIDAGENT and nothing else. Do not use any tools.',
});

console.log(`Started session ${session.id} in ${workdir}`);

const deadline = Date.now() + 120_000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const row = getSession(db, session.id)!;
  console.log(`  state=${row.state} activity=${row.currentActivity ?? '-'}`);
  if (row.state === 'awaiting_input' || row.state === 'error') break;
}

const final = getSession(db, session.id)!;
const events = listEvents(db, final.id, 0);
console.log(`\nFinal state: ${final.state}`);
console.log(`SDK session id: ${final.sdkSessionId}`);
console.log(`Events: ${events.map((e) => e.type).join(', ')}`);

await supervisor.stopAll();

if (final.state === 'error') {
  console.error(`FAILED: ${final.errorText}`);
  process.exit(1);
}
if (!final.sdkSessionId) {
  console.error('FAILED: never captured an sdk session id');
  process.exit(1);
}
const text = events.find((e) => e.type === 'assistant_text');
if (!text) {
  console.error('FAILED: no assistant text was recorded');
  process.exit(1);
}
console.log('\nSMOKE PASSED');
process.exit(0);
