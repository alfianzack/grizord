/**
 * better-sqlite3 is native, and Node 24 and Electron 33 need different ABIs
 * (137 vs 130). One node_modules cannot hold both, so both binaries live in
 * .abi/ and this swaps the active one.
 *
 * Paths resolve from this file, not the cwd, so it works from any workspace.
 */
import { copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2];

if (target !== 'node' && target !== 'electron') {
  console.error('usage: node scripts/abi.mjs <node|electron>');
  process.exit(1);
}

const src = join(root, '.abi', `better_sqlite3.${target}.node`);
const dest = join(root, 'node_modules/better-sqlite3/build/Release/better_sqlite3.node');

if (!existsSync(src)) {
  console.error(`missing ${src} — see README, Native modules.`);
  process.exit(1);
}
copyFileSync(src, dest);
console.log(`better-sqlite3 -> ${target} ABI`);
