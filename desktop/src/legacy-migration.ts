/**
 * One-time carry-over from the app's previous name, Grizord.
 *
 * Renaming the app moved everything it keeps: Electron derives the userData
 * directory from the app name (%APPDATA%/Grizord -> %APPDATA%/Grid Agent), the
 * database file was renamed, the UI origin moved from app://grizord to
 * app://grid-agent, and every localStorage key changed prefix. Without this the
 * first launch after the rename would look like a fresh install.
 */
import { cpSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const LEGACY_DIR_NAME = 'Grizord';
export const LEGACY_DB_FILE = 'grizord.db';
export const DB_FILE = 'grid-agent.db';
export const LEGACY_ORIGIN = 'app://grizord';
export const ORIGIN = 'app://grid-agent';
export const LEGACY_STORAGE_PREFIX = 'grizord.';
export const STORAGE_PREFIX = 'grid-agent.';

/**
 * Copies the old userData directory into the new one, once, and renames the
 * database inside it. Returns true when it did.
 *
 * Skipped when the new database already exists — that is either a finished
 * migration or a fresh install that has been used, and must not be clobbered.
 * The copy overwrites: Electron may already have put a few files of its own in
 * the new directory, and the old `Local State` must win because it holds the
 * key that unseals the stored SSH secrets.
 *
 * Must run before the app is ready, while Chromium has nothing open there.
 */
export function migrateUserData(appData: string, userData: string): boolean {
  const legacy = join(appData, LEGACY_DIR_NAME);
  if (legacy === userData || !existsSync(legacy)) return false;
  if (existsSync(join(userData, DB_FILE))) return false;
  cpSync(legacy, userData, { recursive: true, force: true });
  for (const suffix of ['', '-wal', '-shm']) {
    const from = join(userData, LEGACY_DB_FILE + suffix);
    if (existsSync(from)) renameSync(from, join(userData, DB_FILE + suffix));
  }
  return true;
}

/** The old origin's localStorage entries, under their new key names. */
export function renameStorageKeys(entries: [string, string][]): [string, string][] {
  return entries
    .filter(([k]) => k.startsWith(LEGACY_STORAGE_PREFIX))
    .map(([k, v]) => [STORAGE_PREFIX + k.slice(LEGACY_STORAGE_PREFIX.length), v]);
}

/** Script run on the new origin: writes each entry unless the key is already set. */
export function storageWriteScript(entries: [string, string][]): string {
  return `for (const [k, v] of ${JSON.stringify(entries)}) `
    + `if (localStorage.getItem(k) === null) localStorage.setItem(k, v);`;
}
