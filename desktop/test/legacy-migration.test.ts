import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateUserData, renameStorageKeys, storageWriteScript } from '../src/legacy-migration';

let appData: string;
let userData: string;
let legacy: string;

beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'grid-agent-migrate-'));
  userData = join(appData, 'Grid Agent');
  legacy = join(appData, 'Grizord');
});

afterEach(() => rmSync(appData, { recursive: true, force: true }));

describe('migrateUserData', () => {
  it('does nothing without an old directory', () => {
    expect(migrateUserData(appData, userData)).toBe(false);
    expect(existsSync(userData)).toBe(false);
  });

  it('copies the old directory and renames the database files', () => {
    mkdirSync(join(legacy, 'Local Storage'), { recursive: true });
    writeFileSync(join(legacy, 'grizord.db'), 'db');
    writeFileSync(join(legacy, 'grizord.db-wal'), 'wal');
    writeFileSync(join(legacy, 'Local State'), 'old-key');
    writeFileSync(join(legacy, 'Local Storage', 'leveldb'), 'ls');
    // Something Electron wrote before we ran must lose to the old copy.
    mkdirSync(userData);
    writeFileSync(join(userData, 'Local State'), 'fresh-key');

    expect(migrateUserData(appData, userData)).toBe(true);

    expect(readFileSync(join(userData, 'grid-agent.db'), 'utf8')).toBe('db');
    expect(readFileSync(join(userData, 'grid-agent.db-wal'), 'utf8')).toBe('wal');
    expect(existsSync(join(userData, 'grizord.db'))).toBe(false);
    expect(readFileSync(join(userData, 'Local State'), 'utf8')).toBe('old-key');
    expect(readFileSync(join(userData, 'Local Storage', 'leveldb'), 'utf8')).toBe('ls');
    // The old directory is left alone.
    expect(existsSync(join(legacy, 'grizord.db'))).toBe(true);
  });

  it('never runs over an existing new database', () => {
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'grizord.db'), 'old');
    mkdirSync(userData);
    writeFileSync(join(userData, 'grid-agent.db'), 'new');

    expect(migrateUserData(appData, userData)).toBe(false);
    expect(readFileSync(join(userData, 'grid-agent.db'), 'utf8')).toBe('new');
  });
});

describe('renameStorageKeys', () => {
  it('re-prefixes the old keys and drops unrelated ones', () => {
    expect(renameStorageKeys([
      ['grizord.theme.v1', 'dusk'],
      ['grizord.workspace.v1', '{}'],
      ['other', 'x'],
    ])).toEqual([
      ['grid-agent.theme.v1', 'dusk'],
      ['grid-agent.workspace.v1', '{}'],
    ]);
  });
});

describe('storageWriteScript', () => {
  it('writes only keys that are not already set', () => {
    const store = new Map<string, string>([['grid-agent.theme.v1', 'keep']]);
    const localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const script = storageWriteScript([
      ['grid-agent.theme.v1', 'old'],
      ['grid-agent.workspace.v1', '{"a":1}'],
    ]);
    new Function('localStorage', script)(localStorage);
    expect(store.get('grid-agent.theme.v1')).toBe('keep');
    expect(store.get('grid-agent.workspace.v1')).toBe('{"a":1}');
  });
});
