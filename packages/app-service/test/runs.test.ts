import { describe, expect, test } from '@jest/globals';
import { startFixture } from '@project-neo/fixture-api';
import { createUndiciTransport } from '@project-neo/http-adapter';
import type { HttpTransport } from '@project-neo/workflow-core';
import {
  createMemoryStore,
  type RunRecord,
  type ServiceEvent,
  type WorkspaceStore,
} from '../src';
import {
  fastExample,
  open,
  scriptedTransport,
  serviceError,
  withExample,
} from './helpers';

async function withFixture(
  work: (
    opened: Awaited<ReturnType<typeof open>>,
    fixture: Awaited<ReturnType<typeof startFixture>>,
  ) => Promise<void>,
) {
  const fixture = await startFixture({ port: 0 });
  const http = createUndiciTransport();
  try {
    const opened = await open({ http });
    await opened.service.importBundle(fastExample());
    await opened.service.environments.create({
      id: 'local',
      name: 'Local fixture',
      values: { baseUrl: fixture.baseUrl },
    });
    opened.events.length = 0;
    await work(opened, fixture);
    await opened.service.close();
  } finally {
    await http.close();
    await fixture.close();
  }
}

async function setMode(
  service: Awaited<ReturnType<typeof open>>['service'],
  mode: string,
  intervalMs?: number,
) {
  const create = await service.requests.get('req_create_job');
  await service.requests.update(
    {
      ...create,
      body: { kind: 'json', value: { kind: 'literal', value: { mode } } },
    },
    create.revision,
  );
  if (intervalMs !== undefined) {
    const workflow = await service.workflows.get('wf_job_polling');
    const repeat = workflow.nodes.find((node) => node.type === 'repeat')!;
    if (repeat.type === 'repeat') repeat.intervalMs = intervalMs;
    await service.workflows.update(workflow, workflow.revision);
  }
}

describe('runs against the real local fixture', () => {
  test('records who started a run, when told', async () => {
    await withFixture(async ({ service, events }) => {
      const start = async (startedBy?: 'user' | 'agent') => {
        const { done } = await service.runs.start({
          workflowId: 'wf_job_polling',
          environmentId: 'local',
          ...(startedBy === undefined ? {} : { startedBy }),
        });
        return (await done).startedBy;
      };
      expect(await start('agent')).toBe('agent');
      expect(await start('user')).toBe('user');
      expect(await start()).toBeUndefined();
      expect((await service.runs.list()).map((run) => run.startedBy)).toEqual([
        undefined,
        'user',
        'agent',
      ]);
      expect(
        events.find((event) => event.type === 'run.started'),
      ).toMatchObject({ run: { startedBy: 'agent' } });
    });
  });

  test('runs a saved workflow, streams events and stores the report', async () => {
    await withFixture(async ({ service, events }, fixture) => {
      const handle = await service.runs.start({
        workflowId: 'wf_job_polling',
        environmentId: 'local',
      });
      expect(service.runs.active().map((run) => run.runId)).toEqual([
        handle.runId,
      ]);
      const record = await handle.done;

      expect(record).toMatchObject({
        runId: handle.runId,
        workflowId: 'wf_job_polling',
        workflowRevision: 1,
        environmentId: 'local',
        status: 'passed',
      });
      expect(record.report?.runId).toBe(handle.runId);
      expect(
        fixture.observations.filter((item) =>
          /^\/jobs\/[^/]+$/.test(item.path),
        ),
      ).toHaveLength(3);

      expect(events[0]).toMatchObject({ type: 'run.started' });
      expect(events.at(-1)).toEqual({
        type: 'run.finished',
        run: {
          runId: handle.runId,
          workflowId: 'wf_job_polling',
          workflowRevision: 1,
          environmentId: 'local',
          status: 'passed',
          startedAt: record.startedAt,
          finishedAt: record.finishedAt,
        },
      });
      const streamed = events.flatMap((event) =>
        event.type === 'run.event' ? [event.event.sequence] : [],
      );
      expect(streamed).toEqual(record.report!.events.map((e) => e.sequence));

      expect(service.runs.active()).toEqual([]);
      expect(await service.runs.get(handle.runId)).toEqual(record);
      expect(await service.runs.list({ workflowId: 'wf_job_polling' })).toEqual(
        [
          events.at(-1)!.type === 'run.finished'
            ? (events.at(-1) as Extract<ServiceEvent, { type: 'run.finished' }>)
                .run
            : undefined,
        ],
      );
    });
  });

  test('reports failures from saved edits and supplied inputs', async () => {
    await withFixture(async ({ service }) => {
      const wrongInput = await service.runs.start({
        workflowId: 'wf_job_polling',
        environmentId: 'local',
        inputs: { expectedRecordId: 'record_999' },
      });
      expect((await wrongInput.done).status).toBe('failed');

      await setMode(service, 'rejected');
      const rejected = await service.runs.start({
        workflowId: 'wf_job_polling',
        environmentId: 'local',
      });
      expect((await rejected.done).status).toBe('failed');

      const runs = await service.runs.list();
      expect(runs.map((run) => run.runId)).toEqual([
        rejected.runId,
        wrongInput.runId,
      ]);
      expect(await service.runs.list({ limit: 1 })).toHaveLength(1);
    });
  });

  test('cancels an active run before its next poll', async () => {
    await withFixture(async ({ service, events }, fixture) => {
      await setMode(service, 'never-complete', 1_000);
      const handle = await service.runs.start({
        workflowId: 'wf_job_polling',
        environmentId: 'local',
      });
      await new Promise<void>((resolve) => {
        const stop = service.subscribe((event) => {
          if (
            event.type === 'run.event' &&
            event.event.type === 'response.received' &&
            event.event.nodeId === 'poll_request'
          ) {
            stop();
            resolve();
          }
        });
      });
      expect(service.runs.cancel(handle.runId)).toBe(true);
      const record = await handle.done;
      expect(record.status).toBe('cancelled');
      expect(service.runs.cancel(handle.runId)).toBe(false);
      expect(
        fixture.observations.filter((item) =>
          /^\/jobs\/[^/]+$/.test(item.path),
        ),
      ).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({
        type: 'run.finished',
        run: { status: 'cancelled' },
      });
    });
  });
});

describe('run lifecycle', () => {
  test('rejects unknown workflows and environments without storing a run', async () => {
    const { service } = await withExample();
    expect(
      (await serviceError(service.runs.start({ workflowId: 'missing' }))).code,
    ).toBe('NOT_FOUND');
    expect(
      (
        await serviceError(
          service.runs.start({
            workflowId: 'wf_job_polling',
            environmentId: 'missing',
          }),
        )
      ).code,
    ).toBe('NOT_FOUND');
    expect((await serviceError(service.runs.get('missing'))).code).toBe(
      'NOT_FOUND',
    );
    expect(await service.runs.list()).toEqual([]);
  });

  test('records engine-level errors such as a missing environment value', async () => {
    const { service } = await withExample();
    const handle = await service.runs.start({ workflowId: 'wf_job_polling' });
    const record = await handle.done;
    expect(record.status).toBe('errored');
    expect(record.report?.error?.code).toBeDefined();
  });

  test('records a crashing injected adapter as an errored run', async () => {
    const { service } = await withExample({
      http: scriptedTransport().http,
      sleep: () => {
        throw new Error('sleep adapter crashed');
      },
    });
    const handle = await service.runs.start({
      workflowId: 'wf_job_polling',
      environmentId: 'local',
    });
    const record = await handle.done;
    expect(record.status).toBe('errored');
    expect(record.report?.error?.message).toBe('sleep adapter crashed');
  });

  test('passes the run context to the secret resolver', async () => {
    const { http, calls } = scriptedTransport();
    const asked: unknown[] = [];
    const { service } = await withExample({
      http,
      resolveSecret: async (name, context) => {
        asked.push({ name, context });
        return 's3cret-value';
      },
    });
    const create = await service.requests.get('req_create_job');
    await service.requests.update(
      {
        ...create,
        auth: { kind: 'bearer', token: { kind: 'secret', name: 'apiToken' } },
      },
      1,
    );
    const record = await (
      await service.runs.start({
        workflowId: 'wf_job_polling',
        environmentId: 'local',
      })
    ).done;
    expect(record.status).toBe('passed');
    expect(asked).toEqual([
      {
        name: 'apiToken',
        context: { workflowId: 'wf_job_polling', environmentId: 'local' },
      },
    ]);
    expect(calls[0]?.headers).toContainEqual({
      name: 'Authorization',
      value: 'Bearer s3cret-value',
    });
    expect(JSON.stringify(record)).not.toContain('s3cret-value');
  });

  test('marks runs left running by a previous process as interrupted', async () => {
    const store = createMemoryStore();
    await store.runs.put({
      runId: 'run_old',
      workflowId: 'wf_job_polling',
      workflowRevision: 1,
      status: 'running',
      startedAt: '2026-11-01T00:00:00.000Z',
    });
    const { service } = await open({ store });
    const record = await service.runs.get('run_old');
    expect(record.status).toBe('interrupted');
    expect(record.error?.code).toBe('RUN_INTERRUPTED');
  });

  test('clears the active run and still notifies if the final write fails', async () => {
    const base = createMemoryStore();
    let writes = 0;
    const store: WorkspaceStore = {
      ...base,
      runs: {
        ...base.runs,
        put: async (record: RunRecord) => {
          writes += 1;
          if (writes === 2) throw new Error('disk full');
          await base.runs.put(record);
        },
      },
    };
    const { service, events } = await withExample({ store });
    const handle = await service.runs.start({
      workflowId: 'wf_job_polling',
      environmentId: 'local',
    });
    await expect(handle.done).rejects.toThrow('disk full');
    expect(service.runs.active()).toEqual([]);
    expect(events.at(-1)).toMatchObject({
      type: 'run.finished',
      run: { status: 'passed' },
    });
  });

  test('close cancels active runs and refuses later work', async () => {
    let release: () => void = () => {};
    const http: HttpTransport = {
      execute: (_request, signal) =>
        new Promise((_resolve, reject) => {
          release = () => reject(new Error('released'));
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    };
    const { service } = await withExample({ http });
    const handle = await service.runs.start({
      workflowId: 'wf_job_polling',
      environmentId: 'local',
    });
    await service.close();
    expect((await handle.done).status).toBe('cancelled');
    release();
    await service.close();
    expect(
      (
        await serviceError(
          service.runs.start({
            workflowId: 'wf_job_polling',
            environmentId: 'local',
          }),
        )
      ).code,
    ).toBe('SERVICE_CLOSED');
    expect(
      (await serviceError(service.requests.create({ id: 'x' }))).code,
    ).toBe('SERVICE_CLOSED');
  });

  test('a run.started subscriber can see and cancel the run immediately', async () => {
    const { http, calls } = scriptedTransport();
    const { service } = await withExample({ http });
    const seen: { active: string[]; cancelled: boolean }[] = [];
    service.subscribe((event) => {
      if (event.type !== 'run.started') return;
      seen.push({
        active: service.runs.active().map((run) => run.runId),
        cancelled: service.runs.cancel(event.run.runId),
      });
    });
    const handle = await service.runs.start({
      workflowId: 'wf_job_polling',
      environmentId: 'local',
    });
    expect(seen).toEqual([{ active: [handle.runId], cancelled: true }]);
    expect((await handle.done).status).toBe('cancelled');
    expect(calls).toHaveLength(0);
  });

  test('every concurrent close waits for active runs to be stored', async () => {
    const base = createMemoryStore();
    let releaseWrite: () => void = () => {};
    const store: WorkspaceStore = {
      ...base,
      runs: {
        ...base.runs,
        put: async (record: RunRecord) => {
          // Hold the final write so shutdown is still in progress.
          if (record.status !== 'running')
            await new Promise<void>((resolve) => (releaseWrite = resolve));
          await base.runs.put(record);
        },
      },
    };
    const http: HttpTransport = {
      execute: (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        ),
    };
    const { service } = await withExample({ store, http });
    const { runId } = await service.runs.start({
      workflowId: 'wf_job_polling',
      environmentId: 'local',
    });

    const first = service.close();
    let secondDone = false;
    const second = service.close().then(() => (secondDone = true));
    expect(service.close()).toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(secondDone).toBe(false);

    releaseWrite();
    await Promise.all([first, second]);
    expect((await base.runs.get(runId))?.status).toBe('cancelled');
  });
});
