import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, test } from '@jest/globals';
import {
  openAppService,
  ServiceError,
  type ServiceEvent,
  type WorkspaceStore,
} from '@project-neo/app-service';
import { startFixture } from '@project-neo/fixture-api';
import { createUndiciTransport } from '@project-neo/http-adapter';
import { openSqliteStore } from '../src';

const folder = mkdtempSync(join(tmpdir(), 'neo-service-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function example() {
  const bundle = JSON.parse(
    readFileSync(
      resolve(__dirname, '../../../../examples/job-polling.bundle.json'),
      'utf8',
    ),
  ) as { workflow: { nodes: { type: string; intervalMs?: number }[] } };
  bundle.workflow.nodes.find((node) => node.type === 'repeat')!.intervalMs = 0;
  return bundle;
}

describe('application service on SQLite', () => {
  test('keeps the library and run history after the app restarts', async () => {
    const path = join(folder, 'workspace.db');
    const fixture = await startFixture({ port: 0 });
    const http = createUndiciTransport();
    try {
      const store = await openSqliteStore(path);
      const service = await openAppService({ store, http });
      await service.importBundle(example());
      await service.environments.create({
        id: 'local',
        name: 'Local fixture',
        values: { baseUrl: fixture.baseUrl },
      });
      const create = await service.requests.get('req_create_job');
      await service.requests.update({ ...create, name: 'Create job v2' }, 1);
      const finished = await (
        await service.runs.start({
          workflowId: 'wf_job_polling',
          environmentId: 'local',
        })
      ).done;
      expect(finished.status).toBe('passed');
      await service.close();
      store.close();

      const reopenedStore = await openSqliteStore(path);
      const reopened = await openAppService({ store: reopenedStore, http });
      expect(await reopened.requests.get('req_create_job')).toMatchObject({
        name: 'Create job v2',
        revision: 2,
      });
      expect(await reopened.runs.get(finished.runId)).toEqual(finished);
      expect(await reopened.runs.list()).toHaveLength(1);
      expect(
        (await reopened.exportBundle('wf_job_polling')).requests,
      ).toHaveLength(3);

      // Revision checks still apply to state loaded from disk.
      const stale = await reopened.requests
        .update({ ...create, name: 'Stale' }, 1)
        .catch((error: unknown) => error);
      expect(stale).toBeInstanceOf(ServiceError);
      expect((stale as ServiceError).code).toBe('REVISION_CONFLICT');
      await reopened.close();
      reopenedStore.close();
    } finally {
      await http.close();
      await fixture.close();
    }
  });

  test('marks a run interrupted when the app stopped mid-run', async () => {
    const path = join(folder, 'crash.db');
    const store = await openSqliteStore(path);
    const http = {
      execute: () => new Promise<never>(() => {}),
    };
    const service = await openAppService({ store, http });
    await service.importBundle(example());
    const { runId } = await service.runs.start({
      workflowId: 'wf_job_polling',
    });
    // Simulate a crash: the connection goes away without closing the service.
    store.close();

    const restarted = await openSqliteStore(path);
    const recovered = await openAppService({ store: restarted, http });
    expect(await recovered.runs.get(runId)).toMatchObject({
      status: 'interrupted',
      error: { code: 'RUN_INTERRUPTED' },
    });
    restarted.close();
  });

  test('a failed import leaves the database and subscribers untouched', async () => {
    const sqlite = await openSqliteStore(':memory:');
    let writes = 0;
    const store: WorkspaceStore = {
      ...sqlite,
      requests: {
        ...sqlite.requests,
        put: async (value) => {
          if (++writes === 2) throw new Error('disk full');
          await sqlite.requests.put(value);
        },
      },
    };
    const service = await openAppService({
      store,
      http: { execute: () => Promise.reject(new Error('unused')) },
    });
    const events: ServiceEvent[] = [];
    service.subscribe((event) => events.push(event));

    await expect(service.importBundle(example())).rejects.toThrow('disk full');
    expect(await service.requests.list()).toEqual([]);
    expect(events).toEqual([]);

    // The service and connection remain usable afterwards.
    const imported = await service.importBundle(example());
    expect(imported.changes).toHaveLength(4);
    expect(await service.requests.list()).toHaveLength(3);
    await service.close();
    sqlite.close();
  });
});
