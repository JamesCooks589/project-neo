import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';
import {
  maxBundleBytes,
  parseBundleText,
  readBundleFile,
  writeBundleFile,
} from '../src/main/bundle-files';
import { example } from './helpers';

const folders: string[] = [];
function folder() {
  const path = mkdtempSync(join(tmpdir(), 'neo-bundles-'));
  folders.push(path);
  return path;
}
afterEach(() => {
  for (const path of folders.splice(0))
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
});

describe('bundle files', () => {
  test('round-trips a bundle through a file', async () => {
    const path = join(folder(), 'flow.neo.json');
    const bundle = example();
    await writeBundleFile(path, bundle);
    expect(readFileSync(path, 'utf8').endsWith('}\n')).toBe(true);
    expect(await readBundleFile(path)).toEqual(bundle);
  });

  test('accepts a byte order mark and refuses text that is not JSON', () => {
    expect(parseBundleText('﻿{"a":1}')).toEqual({ a: 1 });
    expect(() => parseBundleText('not json')).toThrow(
      expect.objectContaining({ code: 'INVALID_FILE' }),
    );
  });

  test('refuses folders and oversized files', async () => {
    const directory = folder();
    await expect(readBundleFile(directory)).rejects.toMatchObject({
      code: 'INVALID_FILE',
    });
    const big = join(directory, 'big.json');
    writeFileSync(big, Buffer.alloc(maxBundleBytes + 1, 32));
    await expect(readBundleFile(big)).rejects.toMatchObject({
      code: 'INVALID_FILE',
      message: expect.stringContaining('10 MB'),
    });
  });
});
