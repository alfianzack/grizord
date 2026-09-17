/**
 * The one place a password is turned into bytes and back.
 *
 * Everything that stores a secret depends on this interface rather than on
 * Electron, which keeps the database layer testable in plain Node and makes
 * "the plaintext never reaches the file" something a test can actually assert.
 */

export interface Secrets {
  /** False when the OS keyring is unavailable. Saving a password must then fail. */
  available(): boolean;
  seal(plain: string): Buffer;
  open(sealed: Buffer): string;
}

/** The shape of Electron's safeStorage that we use. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(sealed: Buffer): string;
}

/** On Windows this is DPAPI, keyed to the logged-in account. */
export function electronSecrets(safeStorage: SafeStorageLike): Secrets {
  return {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (plain) => safeStorage.encryptString(plain),
    open: (sealed) => safeStorage.decryptString(sealed),
  };
}
