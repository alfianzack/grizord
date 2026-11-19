import type { NextConfig } from 'next';

/**
 * Static export: the desktop app loads the UI from disk with no server, so every
 * route must be a file. That is why the session screen takes its id from a query
 * parameter rather than a route segment — an export cannot enumerate session ids.
 */
const config: NextConfig = {
  reactStrictMode: true,
  output: 'export',
  images: { unoptimized: true },
  // The search/replace rules in shared/src/search.ts are TS source the editor
  // runs, not just types, so Next has to compile them.
  transpilePackages: ['@grid-agent/shared'],
};

export default config;
