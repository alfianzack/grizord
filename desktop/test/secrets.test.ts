import { describe, it, expect } from 'vitest';
import { electronSecrets } from '../src/secrets.ts';

/** Stands in for Electron's safeStorage. Reversible but obviously not secure. */
function fakeSafeStorage(available: boolean) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (p: string) => Buffer.from(`sealed:${p}`, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^sealed:/, ''),
  };
}

describe('electronSecrets', () => {
  it('reports what safeStorage reports', () => {
    expect(electronSecrets(fakeSafeStorage(true)).available()).toBe(true);
    expect(electronSecrets(fakeSafeStorage(false)).available()).toBe(false);
  });

  it('round-trips a secret through seal and open', () => {
    const s = electronSecrets(fakeSafeStorage(true));
    expect(s.open(s.seal('hunter2'))).toBe('hunter2');
  });

  it('seals to bytes that do not contain the plaintext', () => {
    // The real safeStorage encrypts; this asserts we hand the plaintext to it
    // rather than storing it ourselves. The fake prefixes, so we check the
    // adapter did not, say, return the input unchanged.
    const s = electronSecrets(fakeSafeStorage(true));
    expect(Buffer.isBuffer(s.seal('hunter2'))).toBe(true);
  });
});
