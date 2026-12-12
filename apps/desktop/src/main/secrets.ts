import { randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { SecretProtection } from '../shared/api';

/** Encrypts secret values; on the desktop, Electron's safeStorage. */
export interface Cipher {
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

/**
 * Secret values for each environment, encrypted with the OS keychain and kept
 * in a file of their own, never in the workspace database. Only names leave
 * the main process; values are read when a run or a send needs them.
 */
export interface SecretStore {
  readonly protection: SecretProtection;
  names(environmentId: string): string[];
  get(environmentId: string, name: string): string | undefined;
  set(environmentId: string, name: string, value: string): void;
  remove(environmentId: string, name: string): void;
  removeEnvironment(environmentId: string): void;
}

/** Secret names follow the same rule as secret references in requests. */
export const secretNamePattern = /^[A-Za-z_][A-Za-z0-9_-]{0,127}$/;
const maxValueLength = 64 * 1024;

type Contents = Record<string, Record<string, string>>;

export class SecretStoreError extends Error {
  constructor(
    readonly code: 'SECRETS_UNAVAILABLE' | 'INVALID_SECRET',
    message: string,
  ) {
    super(message);
    this.name = 'SecretStoreError';
  }
}

function parse(text: string): Contents {
  const data = JSON.parse(text) as unknown;
  if (
    data === null ||
    typeof data !== 'object' ||
    (data as { version?: unknown }).version !== 1
  )
    throw new Error('Unknown secrets file format.');
  const environments = (data as { environments?: unknown }).environments;
  const contents: Contents = Object.create(null) as Contents;
  if (environments === null || typeof environments !== 'object')
    return contents;
  for (const [id, entries] of Object.entries(environments)) {
    if (entries === null || typeof entries !== 'object') continue;
    const kept: Record<string, string> = Object.create(null) as Record<
      string,
      string
    >;
    for (const [name, value] of Object.entries(entries))
      if (secretNamePattern.test(name) && typeof value === 'string')
        kept[name] = value;
    contents[id] = kept;
  }
  return contents;
}

/**
 * Opens the secrets file at path. A file that cannot be read is moved aside,
 * so a damaged file never stops the app from starting; onProblem hears why.
 */
export function openSecretStore(
  path: string,
  cipher: Cipher | undefined,
  options: {
    warning?: string;
    onProblem?: (message: string) => void;
  } = {},
): SecretStore {
  let contents: Contents = Object.create(null) as Contents;
  if (existsSync(path)) {
    try {
      contents = parse(readFileSync(path, 'utf8'));
    } catch (error) {
      const aside = path + '.unreadable-' + Date.now();
      renameSync(path, aside);
      options.onProblem?.(
        'The secrets file could not be read and was moved to ' +
          aside +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  const protection: SecretProtection =
    cipher === undefined
      ? { available: false }
      : {
          available: true,
          ...(options.warning === undefined
            ? {}
            : { warning: options.warning }),
        };

  /**
   * Applies a change to a copy, writes the copy and only then keeps it, so a
   * failed write changes nothing, in memory or on disk.
   */
  function commit(change: (next: Contents) => void) {
    const next: Contents = Object.create(null) as Contents;
    for (const [id, entries] of Object.entries(contents))
      next[id] = Object.assign(
        Object.create(null) as Record<string, string>,
        entries,
      );
    change(next);
    // Write a copy and swap it in, so a crash never leaves half a file. The
    // copy's name is new and created exclusively, so nothing else is touched.
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(
        temporary,
        JSON.stringify({ version: 1, environments: next }, null, 2),
        { mode: 0o600, flag: 'wx' },
      );
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    contents = next;
  }

  return {
    protection,
    names(environmentId) {
      return Object.keys(contents[environmentId] ?? {}).sort();
    },
    get(environmentId, name) {
      const stored = contents[environmentId]?.[name];
      if (stored === undefined || cipher === undefined) return undefined;
      try {
        return cipher.decrypt(Buffer.from(stored, 'base64'));
      } catch {
        // Encrypted for another user or machine; treat it as missing.
        return undefined;
      }
    },
    set(environmentId, name, value) {
      if (cipher === undefined)
        throw new SecretStoreError(
          'SECRETS_UNAVAILABLE',
          'This system offers no way to encrypt secrets, so they cannot be stored.',
        );
      if (!secretNamePattern.test(name))
        throw new SecretStoreError(
          'INVALID_SECRET',
          'Use letters, digits, underscores or hyphens for a secret name; start with a letter or underscore.',
        );
      if (value === '' || value.length > maxValueLength)
        throw new SecretStoreError(
          'INVALID_SECRET',
          'A secret value must be between 1 and 65536 characters.',
        );
      const encrypted = cipher.encrypt(value).toString('base64');
      commit((next) => {
        const entries = (next[environmentId] ??= Object.create(null) as Record<
          string,
          string
        >);
        entries[name] = encrypted;
      });
    },
    remove(environmentId, name) {
      if (contents[environmentId]?.[name] === undefined) return;
      commit((next) => {
        const entries = next[environmentId]!;
        delete entries[name];
        if (Object.keys(entries).length === 0) delete next[environmentId];
      });
    },
    removeEnvironment(environmentId) {
      if (contents[environmentId] === undefined) return;
      commit((next) => {
        delete next[environmentId];
      });
    },
  };
}
