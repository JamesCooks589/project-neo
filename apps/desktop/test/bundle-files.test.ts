import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

  test('leaves files beside the destination alone', async () => {
    const directory = folder();
    const path = join(directory, 'flow.neo.json');
    writeFileSync(path + '.tmp', 'someone else’s file');
    await writeBundleFile(path, example());
    expect(readFileSync(path + '.tmp', 'utf8')).toBe('someone else’s file');
    expect(readdirSync(directory).sort()).toEqual([
      'flow.neo.json',
      'flow.neo.json.tmp',
    ]);
    // A failed write leaves no temporary file behind.
    mkdirSync(join(directory, 'taken.neo.json'));
    await expect(
      writeBundleFile(join(directory, 'taken.neo.json'), example()),
    ).rejects.toThrow();
    expect(readdirSync(directory)).toHaveLength(3);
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
