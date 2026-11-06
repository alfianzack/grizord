import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, cpSync, existsSync, rmSync } from 'node:fs';

/**
 * Bundles Electron main together with the server source. esbuild rather than tsc
 * because the server's imports carry explicit .ts extensions, which tsc only
 * accepts under noEmit.
 *
 * main is ESM: @anthropic-ai/claude-agent-sdk is ESM-only, so a CommonJS bundle
 * cannot require() it. preload stays CommonJS, which is what Electron loads.
 *
 * Native modules stay external — they must be resolved from node_modules at
 * runtime, not inlined.
 */
const external = ['electron', 'node-pty', 'better-sqlite3', 'ssh2'];

// Wipe first: leftovers from an earlier build would otherwise ship inside the
// installer as dead code.
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'dist/main.mjs',
  external,
  sourcemap: true,
  banner: {
    // better-sqlite3 and node-pty are CJS; an ESM bundle needs a require shim.
    js: "import { createRequire as __cr } from 'node:module';\nconst require = __cr(import.meta.url);",
  },
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: ['src/preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/preload.js',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
});

copyFileSync('../server/src/db/schema.sql', 'dist/schema.sql');
// The window icon. The packaged .exe gets build/icon.ico from electron-builder;
// this one is for `electron .` in development.
copyFileSync('build/icon.png', 'dist/icon.png');
console.log('copied schema.sql next to the bundle');

// The packaged app has no repo around it, so the exported UI ships inside dist.
if (existsSync('../web/out')) {
  rmSync('dist/ui', { recursive: true, force: true });
  cpSync('../web/out', 'dist/ui', { recursive: true });
  console.log('staged the UI export into dist/ui');
} else {
  console.warn('web/out not found — run `npm run build --workspace web` before packaging');
}
