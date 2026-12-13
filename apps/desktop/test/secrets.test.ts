import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';
import type { RequestDefinition } from '@project-neo/workflow-core';
import { type Cipher, openSecretStore } from '../src/main/secrets';
import { openWorkspace } from '../src/main/workspace';

/** Reversible, and visibly not plaintext. */
const cipher: Cipher = {
  encrypt: (text) => Buffer.from('enc:' + [...text].reverse().join('')),
  decrypt: (data) => {
    const text = data.toString();
    if (!text.startsWith('enc:')) throw new Error('Not ours.');
    return [...text.slice(4)].reverse().join('');
  },
};

const folders: string[] = [];
function folder() {
  const path = mkdtempSync(join(tmpdir(), 'neo-secrets-'));
  folders.push(path);
  return path;
}
afterEach(() => {
  for (const path of folders.splice(0))
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
});

describe('secret store', () => {
  test('keeps encrypted values per environment across reopening', () => {
    const path = join(folder(), 'secrets.json');
    const store = openSecretStore(path, cipher);
    expect(store.protection).toEqual({ available: true });
    store.set('staging', 'api_token', 'tok-123');
    store.set('staging', 'password', 'hunter2');
    store.set('prod', 'api_token', 'prod-tok');

    // Only ciphertext reaches the disk.
    const file = readFileSync(path, 'utf8');
    expect(file).not.toContain('tok-123');
    expect(file).not.toContain('hunter2');

    const reopened = openSecretStore(path, cipher);
    expect(reopened.names('staging')).toEqual(['api_token', 'password']);
    expect(reopened.get('staging', 'api_token')).toBe('tok-123');
    expect(reopened.get('prod', 'api_token')).toBe('prod-tok');
    expect(reopened.get('dev', 'api_token')).toBeUndefined();

    reopened.set('staging', 'api_token', 'replaced');
    reopened.remove('staging', 'password');
    reopened.removeEnvironment('prod');
    const last = openSecretStore(path, cipher);
    expect(last.names('staging')).toEqual(['api_token']);
    expect(last.get('staging', 'api_token')).toBe('replaced');
    expect(last.names('prod')).toEqual([]);
  });

  test('refuses bad names and values, and storing without encryption', () => {
    const path = join(folder(), 'secrets.json');
    const store = openSecretStore(path, cipher);
    expect(() => store.set('env', 'not valid', 'x')).toThrow(
      expect.objectContaining({ code: 'INVALID_SECRET' }),
    );
    expect(() => store.set('env', 'token', '')).toThrow(
      expect.objectContaining({ code: 'INVALID_SECRET' }),
    );
    // __proto__ and friends are only names, never object keys that matter.
    expect(() => store.set('__proto__', 'token', 'x')).not.toThrow();
    expect(openSecretStore(path, cipher).get('__proto__', 'token')).toBe('x');

    const plain = openSecretStore(path, undefined);
    expect(plain.protection).toEqual({ available: false });
    expect(plain.names('__proto__')).toEqual(['token']);
    expect(plain.get('__proto__', 'token')).toBeUndefined();
    expect(() => plain.set('env', 'token', 'x')).toThrow(
      expect.objectContaining({ code: 'SECRETS_UNAVAILABLE' }),
    );
  });

  test('changes nothing when the file cannot be written', () => {
    const path = join(folder(), 'secrets.json');
    const store = openSecretStore(path, cipher);
    store.set('env', 'token', 'old');
    // A directory where the file goes makes every write fail.
    rmSync(path);
    mkdirSync(path);
    expect(() => store.remove('env', 'token')).toThrow();
    expect(() => store.set('env', 'token', 'new')).toThrow();
    expect(() => store.removeEnvironment('env')).toThrow();
    expect(store.names('env')).toEqual(['token']);
    expect(store.get('env', 'token')).toBe('old');

    // No temporary files are left behind.
    expect(readdirSync(dirname(path))).toEqual(['secrets.json']);

    // Once writes work again, a retried removal really removes it.
    rmSync(path, { recursive: true });
    store.remove('env', 'token');
    expect(openSecretStore(path, cipher).names('env')).toEqual([]);
  });

  test('treats values it cannot decrypt as missing', () => {
    const path = join(folder(), 'secrets.json');
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        environments: {
          env: { foreign: Buffer.from('other machine').toString('base64') },
        },
      }),
    );
    const store = openSecretStore(path, cipher);
    expect(store.names('env')).toEqual(['foreign']);
    expect(store.get('env', 'foreign')).toBeUndefined();
  });

  test('moves an unreadable file aside instead of failing to start', () => {
    const directory = folder();
    const path = join(directory, 'secrets.json');
    writeFileSync(path, '{ not json');
    const problems: string[] = [];
    const store = openSecretStore(path, cipher, {
      onProblem: (message) => problems.push(message),
    });
    expect(store.names('env')).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(
      readdirSync(directory).some((name) => name.includes('unreadable')),
    ).toBe(true);
    store.set('env', 'token', 'x');
    expect(openSecretStore(path, cipher).get('env', 'token')).toBe('x');
  });

  test('reports weak protection', () => {
    const store = openSecretStore(join(folder(), 'secrets.json'), cipher, {
      warning: 'Only obscured.',
    });
    expect(store.protection).toEqual({
      available: true,
      warning: 'Only obscured.',
    });
  });
});

describe('workspace secrets', () => {
  test('sends with the selected environment’s secrets, and drops them with it', async () => {
    const workspace = await openWorkspace(folder(), { cipher });
    try {
      const { service, secrets } = await workspace.open(
        workspace.projects()[0]!.id,
      );
      await service.environments.create({
        id: 'staging',
        name: 'Staging',
        values: {
          baseUrl: (await service.environments.get('demo-fixture')).values[
            'baseUrl'
          ]!,
        },
      });
      const request: RequestDefinition = {
        id: 'req_echo',
        revision: 1,
        name: 'Echo',
        method: 'POST',
        url: {
          base: { kind: 'environment', name: 'baseUrl' },
          path: '/echo',
        },
        inputs: {},
        query: [],
        headers: [],
        body: { kind: 'json', value: { kind: 'literal', value: {} } },
        auth: { kind: 'bearer', token: { kind: 'secret', name: 'api_token' } },
        timeoutMs: 5000,
      };

      const missing = await service.requests.send({
        request,
        environmentId: 'staging',
      });
      expect(missing.error?.code).toBe('MISSING_SECRET');

      secrets.set('staging', 'api_token', 'tok-xyz');
      const sent = await service.requests.send({
        request,
        environmentId: 'staging',
      });
      expect(sent.status).toBe('completed');
      expect(sent.response).toMatchObject({ status: 200 });
      // The value was sent, but never comes back.
      expect(JSON.stringify(sent)).not.toContain('tok-xyz');

      // Another environment does not see it.
      const other = await service.requests.send({
        request,
        environmentId: 'demo-fixture',
      });
      expect(other.error?.code).toBe('MISSING_SECRET');

      await service.environments.delete('staging', 1);
      expect(secrets.names('staging')).toEqual([]);
    } finally {
      await workspace.close();
    }
  });
});
