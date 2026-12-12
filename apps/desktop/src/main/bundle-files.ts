import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { WorkflowBundle } from '@project-neo/workflow-core';

/** A failure in the desktop app itself, with a code the page can show. */
export class DesktopError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DesktopError';
  }
}

/** Bundles are small; anything larger is not one. */
export const maxBundleBytes = 10 * 1024 * 1024;

/** Parses a bundle file's text. Validation is left to the service. */
export function parseBundleText(text: string): unknown {
  try {
    // Editors may add a byte order mark.
    return JSON.parse(text.replace(/^﻿/, '')) as unknown;
  } catch (error) {
    throw new DesktopError(
      'INVALID_FILE',
      'This file is not valid JSON, so it is not a Project Neo workflow: ' +
        (error instanceof Error ? error.message : String(error)),
    );
  }
}

export async function readBundleFile(path: string): Promise<unknown> {
  const info = await stat(path);
  if (!info.isFile())
    throw new DesktopError('INVALID_FILE', 'Choose a file to import.');
  if (info.size > maxBundleBytes)
    throw new DesktopError(
      'INVALID_FILE',
      'This file is larger than 10 MB, so it is not a Project Neo workflow.',
    );
  return parseBundleText(await readFile(path, 'utf8'));
}

/**
 * Writes an exported bundle, replacing any file there only once complete.
 * The temporary file has a new name and is created exclusively, so no other
 * file beside the destination is ever touched.
 */
export async function writeBundleFile(path: string, bundle: WorkflowBundle) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(bundle, null, 2) + '\n', {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
