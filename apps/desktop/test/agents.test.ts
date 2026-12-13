import {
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
  type AppService,
  createMemoryStore,
  openAppService,
} from '@project-neo/app-service';
import { type AgentAccess, openAgentAccess } from '../src/main/agents';
import { describeActivity } from '../src/shared/agents';
import type { AgentEvent } from '../src/shared/api';

const key = 'k'.repeat(43);
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A settings file using any free port, so tests never collide. */
function settings(contents: unknown = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'neo-agents-'));
  cleanup.push(() =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 }),
  );
  const path = join(folder, 'agents.json');
  writeFileSync(
    path,
    typeof contents === 'string'
      ? contents
      : JSON.stringify({ version: 1, port: 0, key, ...(contents as object) }),
  );
  return { folder, path };
}

async function open(path: string, problems: string[] = []) {
  const service: AppService = await openAppService({
    store: createMemoryStore(),
    http: { execute: () => Promise.reject(new Error('No HTTP here.')) },
  });
  for (const id of ['local', 'staging'])
    await service.environments.create({ id, name: id, values: {} });
  cleanup.push(() => service.close());
  const access: AgentAccess = await openAgentAccess(path, {
    service,
    version: '0.1.0',
    secretNames: () => [],
    onProblem: (problem) => problems.push(problem),
  });
  cleanup.push(() => access.close());
  return Object.assign(access, { service });
}

/** The status an MCP request gets, or undefined when nothing is listening. */
async function ask(access: AgentAccess, url: string, text: string) {
  const authorization = /Authorization: (Bearer [^"]+)/.exec(text)![1]!;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    await response.text();
    return response.status;
  } catch {
    return undefined;
  }
}

describe('agent access', () => {
  test('is off, with runs off, until turned on', async () => {
    const { folder } = settings();
    const access = await open(join(folder, 'missing.json'));
    expect(access.status()).toEqual({
      enabled: false,
      runEnvironments: [],
      activity: [],
    });
    expect(() => access.setupText('claude-code')).toThrow('Turn on access');
    // Nothing is written until the user makes a choice.
    expect(readdirSync(folder)).toEqual(['agents.json']);
  });

  test('starts, remembers the choice and stops', async () => {
    const { folder, path } = settings();
    const access = await open(path);
    const { url } = await access.setEnabled(true);
    const text = access.setupText('claude-code');
    expect(text).toBe(
      'claude mcp add --scope user --transport http project-neo ' +
        url +
        ' --header "Authorization: Bearer ' +
        key +
        '"',
    );
    expect(JSON.parse(access.setupText('json'))).toEqual({
      mcpServers: {
        'project-neo': {
          type: 'http',
          url,
          headers: { Authorization: 'Bearer ' + key },
        },
      },
    });
    expect(await ask(access, url!, text)).toBe(200);
    await access.allowRuns('local', true);
    await access.close();

    const reopened = await open(path);
    expect(reopened.status()).toMatchObject({
      enabled: true,
      runEnvironments: ['local'],
      url: expect.stringContaining('127.0.0.1'),
    });
    const again = reopened.status().url!;
    const off = await reopened.setEnabled(false);
    expect(off.url).toBeUndefined();
    expect(await ask(reopened, again, text)).toBeUndefined();
    expect(readdirSync(folder)).toEqual(['agents.json']);
  });

  test('allows runs one environment at a time', async () => {
    const { path } = settings({ enabled: true });
    const access = await open(path);
    await access.allowRuns('local', true);
    await access.allowRuns('staging', true);
    // Asking twice does not list it twice.
    const both = await access.allowRuns('local', true);
    expect([...both.runEnvironments].sort()).toEqual(['local', 'staging']);
    const one = await access.allowRuns('staging', false);
    expect(one.runEnvironments).toEqual(['local']);
    await expect(access.allowRuns('missing', true)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    // A new environment with a deleted one's ID starts without permission.
    await access.service.environments.delete('local', 1);
    await access.service.environments.create({
      id: 'local',
      name: 'Something else',
      values: {},
    });
    const after = await access.setEnabled(true);
    expect(after.runEnvironments).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8')).runEnvironments).toEqual([]);
  });

  test('drops permissions it cannot use when it opens', async () => {
    // An earlier version allowed runs everywhere; that is not carried over.
    const older = await open(settings({ runsAllowed: true }).path);
    expect(older.status().runEnvironments).toEqual([]);
    const { path } = settings({ runEnvironments: ['local', 'deleted', 7] });
    expect((await open(path)).status().runEnvironments).toEqual(['local']);
    const odd = await open(settings({ runEnvironments: 'local' }).path);
    expect(odd.status().runEnvironments).toEqual([]);
  });

  test('replacing the key shuts out agents using the old one', async () => {
    const { path } = settings({ enabled: true });
    const access = await open(path);
    const old = access.setupText('claude-code');
    const { url } = await access.resetKey();
    expect(await ask(access, url!, old)).toBe(401);
    expect(await ask(access, url!, access.setupText('claude-code'))).toBe(200);
    expect(readFileSync(path, 'utf8')).not.toContain(key);
  });

  test('quick changes leave one server, matching the last', async () => {
    const { path } = settings();
    const access = await open(path);
    const events: AgentEvent[] = [];
    access.subscribe((event) => events.push(event));
    await Promise.all([
      access.setEnabled(true),
      access.setEnabled(false),
      access.setEnabled(true),
    ]);
    const { url } = access.status();
    expect(await ask(access, url!, access.setupText('claude-code'))).toBe(200);
    expect(events).toHaveLength(3);
  });

  test('unreadable settings turn access off and are reported', async () => {
    const problems: string[] = [];
    const access = await open(settings('{ not json').path, problems);
    expect(access.status().enabled).toBe(false);
    expect(problems[0]).toContain('agents are turned off');
    // A weak key is replaced rather than used.
    const weak = await open(settings({ enabled: true, key: 'short' }).path);
    expect(weak.setupText('claude-code')).not.toContain('short');
  });

  test('a port in use is explained, and the app still opens', async () => {
    const first = await open(settings({ enabled: true }).path);
    const port = Number(new URL(first.status().url!).port);
    const second = await open(settings({ enabled: true, port }).path);
    expect(second.status().url).toBeUndefined();
    expect(second.status().problem).toContain('already in use');
    await first.close();
    await second.setEnabled(false);
    const retried = await second.setEnabled(true);
    expect(retried.problem).toBeUndefined();
    expect(retried.url).toBeDefined();
  });
});

test('describes what agents did', () => {
  const at = '2026-12-13T12:00:00.000Z';
  const line = (tool: string, ok: boolean, subject?: string) =>
    describeActivity({
      at,
      tool,
      ok,
      ...(subject === undefined ? {} : { subject }),
    });
  expect(line('save_flow', true, 'Checkout')).toBe('Saved Checkout');
  expect(line('run_flow', false, 'Checkout')).toBe('Could not run Checkout');
  expect(line('check_flow', false, 'Checkout')).toBe(
    'Found issues in Checkout',
  );
  expect(line('get_workspace', true)).toBe('Looked at the workspace');
  expect(line('something_new', false)).toBe('something_new failed');
});
