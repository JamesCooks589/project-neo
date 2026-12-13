import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, test } from '@jest/globals';
import {
  createMemoryStore,
  type Environment,
  type RunRecord,
  type WorkspaceStore,
} from '@project-neo/app-service';
import { openSqliteStore } from '../src';

const folder = mkdtempSync(join(tmpdir(), 'neo-store-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
let files = 0;

const environment = (id: string, revision = 1): Environment => ({
  id,
  revision,
  name: 'Environment ' + id,
  values: { baseUrl: 'http://127.0.0.1:1', nested: { list: [1, null, 'x'] } },
});
const run = (
  runId: string,
  startedAt: string,
  extra: Partial<RunRecord> = {},
): RunRecord => ({
  runId,
  workflowId: 'wf_a',
  workflowRevision: 1,
  status: 'running',
  startedAt,
  ...extra,
});

// The same behaviour is required of every WorkspaceStore implementation.
describe.each([
  ['memory', async () => ({ store: createMemoryStore(), close() {} })],
  [
    'sqlite file',
    async () => {
      const store = await openSqliteStore(join(folder, 'c' + files++ + '.db'));
      return { store, close: () => store.close() };
    },
  ],
  [
    'sqlite in memory',
    async () => {
      const store = await openSqliteStore(':memory:');
      return { store, close: () => store.close() };
    },
  ],
] as const)('%s store contract', (_name, open) => {
  async function withStore(work: (store: WorkspaceStore) => Promise<void>) {
    const opened = await open();
    try {
      await work(opened.store);
    } finally {
      opened.close();
    }
  }

  test('stores, replaces, lists in binary ID order and deletes definitions', () =>
    withStore(async (store) => {
      expect(await store.environments.get('missing')).toBeUndefined();
      for (const id of ['b', 'B', '_a', 'a'])
        await store.environments.put(environment(id));
      await store.environments.put(environment('a', 2));

      expect(
        (await store.environments.list()).map((item) => [
          item.id,
          item.revision,
        ]),
      ).toEqual([
        ['B', 1],
        ['_a', 1],
        ['a', 2],
        ['b', 1],
      ]);
      expect(await store.environments.get('b')).toEqual(environment('b'));

      await store.environments.delete('b');
      await store.environments.delete('never-existed');
      expect(await store.environments.get('b')).toBeUndefined();
    }));

  test('returns copies that callers cannot use to change stored data', () =>
    withStore(async (store) => {
      const value = environment('a');
      await store.environments.put(value);
      value.name = 'changed after put';
      const read = (await store.environments.get('a'))!;
      read.values['baseUrl'] = 'changed after get';
      expect(await store.environments.get('a')).toEqual(environment('a'));
    }));

  test('keeps full run records and lists newest-first summaries', () =>
    withStore(async (store) => {
      await store.runs.put(run('r1', '2026-11-01T10:00:00.000Z'));
      await store.runs.put(run('r2', '2026-11-01T11:00:00.000Z'));
      await store.runs.put(
        run('r3', '2026-11-01T11:00:00.000Z', {
          workflowId: 'wf_b',
          environmentId: 'local',
          startedBy: 'agent',
        }),
      );
      const finished = run('r1', '2026-11-01T10:00:00.000Z', {
        status: 'failed',
        finishedAt: '2026-11-01T10:00:01.000Z',
        problem: 'Why it failed',
        error: { code: 'X', message: 'details kept', details: { a: [1] } },
      });
      await store.runs.put(finished);

      expect(await store.runs.get('r1')).toEqual(finished);
      expect(await store.runs.get('missing')).toBeUndefined();
      const all = await store.runs.list();
      // Same start time: the later insertion comes first.
      expect(all.map((item) => item.runId)).toEqual(['r3', 'r2', 'r1']);
      expect(all[2]).toEqual({
        runId: 'r1',
        workflowId: 'wf_a',
        workflowRevision: 1,
        status: 'failed',
        startedAt: '2026-11-01T10:00:00.000Z',
        finishedAt: '2026-11-01T10:00:01.000Z',
        problem: 'Why it failed',
      });
      expect(all[0]).toMatchObject({
        environmentId: 'local',
        startedBy: 'agent',
      });
      expect('environmentId' in all[1]!).toBe(false);
      expect('startedBy' in all[1]!).toBe(false);

      const ids = async (query: Parameters<typeof store.runs.list>[0]) =>
        (await store.runs.list(query)).map((item) => item.runId);
      expect(await ids({ workflowId: 'wf_a' })).toEqual(['r2', 'r1']);
      expect(await ids({ environmentId: 'local' })).toEqual(['r3']);
      expect(await ids({ environmentId: 'other' })).toEqual([]);
      expect(await ids({ status: 'running' })).toEqual(['r3', 'r2']);
      expect(await ids({ workflowId: 'wf_a', status: 'failed' })).toEqual([
        'r1',
      ]);
      expect(await ids({ limit: 1 })).toEqual(['r3']);
    }));

  test('keeps arrangements by workflow', () =>
    withStore(async (store) => {
      const first = { start: { x: -10, y: 4.5, width: 220 } };
      await store.arrangements.put('wf_a', first);
      await store.arrangements.put('wf_b', {});
      await store.arrangements.put('wf_a', {
        ...first,
        end: { x: 0, y: 100, width: 300 },
      });
      expect(Object.keys(await store.arrangements.list()).sort()).toEqual([
        'wf_a',
        'wf_b',
      ]);
      expect((await store.arrangements.list())['wf_a']).toEqual({
        ...first,
        end: { x: 0, y: 100, width: 300 },
      });
      await store.arrangements.delete('wf_a');
      expect(await store.arrangements.list()).toEqual({ wf_b: {} });
    }));

  test('commits a successful transaction and rolls back a failed one', () =>
    withStore(async (store) => {
      await store.environments.put(environment('kept'));
      expect(
        await store.transaction(async () => {
          await store.environments.put(environment('committed'));
          return 'result';
        }),
      ).toBe('result');

      await expect(
        store.transaction(async () => {
          await store.environments.put(environment('kept', 2));
          await store.environments.put(environment('discarded'));
          await store.environments.delete('committed');
          await store.runs.put(run('discarded', '2026-11-01T00:00:00.000Z'));
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');

      expect(
        (await store.environments.list()).map((item) => [
          item.id,
          item.revision,
        ]),
      ).toEqual([
        ['committed', 1],
        ['kept', 1],
      ]);
      expect(await store.runs.list()).toEqual([]);
    }));
});

describe('sqlite store files', () => {
  test('keeps data across reopening and applies migrations once', async () => {
    const path = join(folder, 'reopen.db');
    const first = await openSqliteStore(path);
    await first.environments.put(environment('local'));
    first.close();

    const second = await openSqliteStore(path);
    expect(await second.environments.get('local')).toEqual(
      environment('local'),
    );
    second.close();

    const raw = new DatabaseSync(path);
    try {
      expect(
        raw.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get(),
      ).toEqual({ n: 4 });
      expect(raw.prepare('PRAGMA journal_mode').get()).toEqual({
        journal_mode: 'wal',
      });
    } finally {
      raw.close();
    }
  });

  test('upgrades a database from before runs recorded who started them', async () => {
    const path = join(folder, 'older.db');
    const old = run('old', '2026-11-01T10:00:00.000Z', { status: 'passed' });
    const migrations = resolve(__dirname, '../../drizzle');
    const initial = readFileSync(join(migrations, '0000_initial.sql'), 'utf8');
    const journal = JSON.parse(
      readFileSync(join(migrations, 'meta/_journal.json'), 'utf8'),
    ) as { entries: { when: number }[] };
    const raw = new DatabaseSync(path);
    raw.exec(initial);
    raw.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)',
    );
    raw
      .prepare(
        'INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)',
      )
      .run(
        createHash('sha256').update(initial).digest('hex'),
        journal.entries[0]!.when,
      );
    const columns = raw.prepare('PRAGMA table_info(runs)').all();
    expect(columns.map((column) => column['name'])).not.toContain('started_by');
    raw
      .prepare(
        'INSERT INTO runs (run_id, workflow_id, workflow_revision, status, started_at, record) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        old.runId,
        old.workflowId,
        old.workflowRevision,
        old.status,
        old.startedAt,
        JSON.stringify(old),
      );
    raw.close();

    const store = await openSqliteStore(path);
    expect(await store.runs.list()).toEqual([old]);
    await store.runs.put(
      run('new', '2026-12-13T10:00:00.000Z', { startedBy: 'agent' }),
    );
    expect((await store.runs.list()).map((item) => item.startedBy)).toEqual([
      'agent',
      undefined,
    ]);
    store.close();
  });

  test('refuses a file that is not a database and releases it', async () => {
    const path = join(folder, 'not-a-database.db');
    writeFileSync(path, 'plain text, not SQLite '.repeat(20));
    await expect(openSqliteStore(path)).rejects.toThrow();
    rmSync(path);
  });
});
