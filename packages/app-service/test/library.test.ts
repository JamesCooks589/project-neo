import { describe, expect, test } from '@jest/globals';
import { validateWorkflowBundle } from '@project-neo/workflow-core';
import { fastExample, open, serviceError, withExample } from './helpers';

const request = {
  id: 'req_health',
  name: 'Health',
  method: 'GET',
  url: { base: { kind: 'environment', name: 'baseUrl' }, path: '/health' },
};

describe('saved definitions', () => {
  test('assigns revision 1 on create and returns isolated copies', async () => {
    const { service, events } = await open();
    const created = await service.requests.create({ ...request, revision: 9 });
    expect(created.revision).toBe(1);
    expect(created.timeoutMs).toBe(30_000);

    created.name = 'Mutated by caller';
    const stored = await service.requests.get('req_health');
    expect(stored.name).toBe('Health');
    stored.name = 'Mutated again';
    expect((await service.requests.list())[0]?.name).toBe('Health');
    expect(events).toEqual([
      {
        type: 'definition.changed',
        kind: 'request',
        id: 'req_health',
        change: 'created',
        revision: 1,
      },
    ]);
  });

  test('keeps where steps were put without changing the workflow', async () => {
    const { service, events } = await withExample();
    const [workflow] = await service.workflows.list();
    const { id } = workflow!;
    // A repeat with many steps in it is very wide.
    const arrangement = { create_job: { x: -20, y: 5.5, width: 5000 } };
    await service.workflows.arrange(id, arrangement);
    expect(await service.workflows.arrangements()).toEqual({
      [id]: arrangement,
    });
    expect(await service.workflows.get(id)).toEqual(workflow);
    expect(events).toEqual([]);

    expect(
      (
        await serviceError(
          service.workflows.arrange(id, { create_job: { x: 'left' } }),
        )
      ).code,
    ).toBe('INVALID_DEFINITION');
    expect(
      (await serviceError(service.workflows.arrange('wf_gone', arrangement)))
        .code,
    ).toBe('NOT_FOUND');

    await service.workflows.arrange(id);
    expect(await service.workflows.arrangements()).toEqual({});
    await service.workflows.arrange(id, arrangement);
    await service.workflows.delete(id, workflow!.revision);
    expect(await service.workflows.arrangements()).toEqual({});
  });

  test('rejects duplicates, unknown IDs and structurally invalid input', async () => {
    const { service } = await open();
    await service.requests.create(request);
    expect((await serviceError(service.requests.create(request))).code).toBe(
      'ALREADY_EXISTS',
    );
    expect((await serviceError(service.requests.get('missing'))).code).toBe(
      'NOT_FOUND',
    );
    expect(
      (
        await serviceError(
          service.requests.update({ ...request, id: 'nope' }, 1),
        )
      ).code,
    ).toBe('NOT_FOUND');

    const invalid = await serviceError(
      service.requests.create({ ...request, id: 'req_bad', method: 'FETCH' }),
    );
    expect(invalid.code).toBe('INVALID_DEFINITION');
    expect(invalid.issues[0]).toMatchObject({
      code: 'SCHEMA_ERROR',
      path: ['method'],
    });
    for (const input of [null, 'text', [request]])
      expect((await serviceError(service.requests.create(input))).code).toBe(
        'INVALID_DEFINITION',
      );
    expect(
      (
        await serviceError(
          service.environments.create({
            id: 'env',
            name: 'Env',
            values: { 'not valid': 1 },
          }),
        )
      ).code,
    ).toBe('INVALID_DEFINITION');
  });

  test('checks an unsaved environment without storing it', async () => {
    const { service, events } = await open();
    expect(
      await service.environments.check({
        id: 'staging',
        name: 'Staging',
        values: { baseUrl: 'https://staging.test', retries: 3 },
      }),
    ).toEqual([]);
    expect(
      await service.environments.check({
        id: 'staging',
        name: '',
        values: { 'not valid': 1 },
      }),
    ).toEqual([
      expect.objectContaining({ code: 'SCHEMA_ERROR', path: ['name'] }),
      expect.objectContaining({
        code: 'SCHEMA_ERROR',
        path: ['values', 'not valid'],
      }),
    ]);
    expect(await service.environments.check(null)).toEqual([
      expect.objectContaining({ code: 'SCHEMA_ERROR', path: [] }),
    ]);
    expect(await service.environments.list()).toEqual([]);
    expect(events).toEqual([]);
  });

  test('updates only from the current revision', async () => {
    const { service } = await open();
    await service.requests.create(request);
    const updated = await service.requests.update(
      { ...request, name: 'Health check' },
      1,
    );
    expect(updated).toMatchObject({ name: 'Health check', revision: 2 });

    const stale = await serviceError(
      service.requests.update({ ...request, name: 'Stale edit' }, 1),
    );
    expect(stale.code).toBe('REVISION_CONFLICT');
    expect(stale.details).toEqual({ expectedRevision: 1, currentRevision: 2 });
    expect((await service.requests.get('req_health')).name).toBe(
      'Health check',
    );
  });

  test('lets exactly one of two concurrent edits from one revision win', async () => {
    const { service } = await open();
    await service.requests.create(request);
    const results = await Promise.allSettled([
      service.requests.update({ ...request, name: 'Editor A' }, 1),
      service.requests.update({ ...request, name: 'Editor B' }, 1),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect((await service.requests.get('req_health')).revision).toBe(2);
  });

  test('refuses to delete a request a workflow uses, including in a repeat body', async () => {
    const { service } = await withExample();
    const inUse = await serviceError(service.requests.delete('req_get_job', 1));
    expect(inUse.code).toBe('IN_USE');
    expect(inUse.details).toEqual({
      id: 'req_get_job',
      workflowIds: ['wf_job_polling'],
    });
    expect(
      (await serviceError(service.workflows.delete('wf_job_polling', 7))).code,
    ).toBe('REVISION_CONFLICT');

    await service.workflows.delete('wf_job_polling', 1);
    await service.requests.delete('req_get_job', 1);
    expect((await service.requests.list()).map((item) => item.id)).toEqual([
      'req_create_job',
      'req_get_result',
    ]);
  });

  test('saves unfinished workflows and reports their issues on demand', async () => {
    const { service } = await withExample();
    const workflow = fastExample().workflow;
    const draft = {
      ...workflow,
      edges: [
        ...(workflow.edges as unknown[]),
        { from: 'passed', port: 'next', to: 'nowhere' },
      ],
    };
    await service.workflows.update(draft, 1);
    const issues = await service.workflows.validate('wf_job_polling');
    expect(issues.map((issue) => issue.code)).toContain('DANGLING_EDGE');

    const blocked = await serviceError(
      service.runs.start({
        workflowId: 'wf_job_polling',
        environmentId: 'local',
      }),
    );
    expect(blocked.code).toBe('NOT_RUNNABLE');
    expect(blocked.issues).toEqual(issues);
    expect(await service.runs.list()).toEqual([]);
  });

  test('checks an unsaved draft against the library without storing it', async () => {
    const { service, events } = await withExample();
    const workflow = await service.workflows.get('wf_job_polling');
    expect(await service.workflows.check(workflow)).toEqual([]);

    const missingRequest = structuredClone(workflow);
    const create = missingRequest.nodes.find(
      (node) => node.id === 'create_job',
    )!;
    if (create.type === 'request') create.requestRef.id = 'req_missing';
    const issues = await service.workflows.check(missingRequest);
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'UNKNOWN_REQUEST',
        nodeId: 'create_job',
      }),
    );
    expect(issues[0]?.path[0]).toBe('workflow');

    // Structural problems come back as issues too, with bundle paths.
    const broken = { ...workflow, limits: { maxRunDurationMs: -1 } };
    const structural = await service.workflows.check(broken);
    expect(structural.every((issue) => issue.code === 'SCHEMA_ERROR')).toBe(
      true,
    );
    expect(structural.map((issue) => issue.path.slice(0, 2))).toContainEqual([
      'workflow',
      'limits',
    ]);
    expect(await service.workflows.check('not a workflow')).toEqual([
      expect.objectContaining({ code: 'SCHEMA_ERROR', path: ['workflow'] }),
    ]);

    expect((await service.workflows.get('wf_job_polling')).revision).toBe(1);
    expect(events).toEqual([]);
  });
});

describe('bundle import and export', () => {
  test('imports new definitions once and leaves identical ones untouched', async () => {
    const { service, events } = await open();
    const first = await service.importBundle(fastExample());
    expect(first.changes.map((change) => change.change)).toEqual([
      'created',
      'created',
      'created',
      'created',
    ]);
    expect(first.workflow.revision).toBe(1);
    expect(events).toHaveLength(4);

    const again = await service.importBundle(fastExample());
    expect(again.changes.every((change) => change.change === 'unchanged')).toBe(
      true,
    );
    expect(again.workflow.revision).toBe(1);
    expect(events).toHaveLength(4);
  });

  test('writes nothing when a conflict is found, and replaces only on request', async () => {
    const { service } = await withExample();
    const changed = fastExample();
    changed.requests[2]!.name = 'Fetch result (renamed)';
    changed.workflow.name = 'Renamed workflow';

    const conflict = await serviceError(service.importBundle(changed));
    expect(conflict.code).toBe('ALREADY_EXISTS');
    expect(conflict.details).toEqual({
      ids: ['req_get_result', 'wf_job_polling'],
    });
    expect((await service.requests.get('req_get_result')).revision).toBe(1);
    expect((await service.workflows.get('wf_job_polling')).name).not.toBe(
      'Renamed workflow',
    );

    const replaced = await service.importBundle(changed, { replace: true });
    expect(
      replaced.changes.filter((change) => change.change === 'updated'),
    ).toEqual([
      { kind: 'request', id: 'req_get_result', change: 'updated' },
      { kind: 'workflow', id: 'wf_job_polling', change: 'updated' },
    ]);
    expect(replaced.workflow).toMatchObject({
      name: 'Renamed workflow',
      revision: 2,
    });
  });

  test('can refuse to replace a revision the bundle has not seen', async () => {
    const { service } = await withExample();
    const options = { replace: true, checkRevisions: true };
    const changed = fastExample();
    changed.workflow.name = 'First change';
    expect(
      (await service.importBundle(changed, options)).workflow,
    ).toMatchObject({ name: 'First change', revision: 2 });

    // Still revision 1, so it was made without seeing the first change.
    changed.workflow.name = 'Second change';
    const stale = await serviceError(service.importBundle(changed, options));
    expect(stale.code).toBe('REVISION_CONFLICT');
    expect(stale.details).toEqual({ ids: ['wf_job_polling'] });
    expect((await service.workflows.get('wf_job_polling')).name).toBe(
      'First change',
    );
  });

  test('previews an import without writing anything', async () => {
    const { service, events } = await withExample();
    const changed = fastExample();
    changed.requests[2]!.name = 'Fetch result (renamed)';
    changed.requests[0]!.auth = {
      kind: 'bearer',
      token: { kind: 'secret', name: 'api_token' },
    } as never;
    const preview = await service.previewImport(changed);
    expect(preview.changes).toEqual([
      {
        kind: 'request',
        id: 'req_create_job',
        name: 'Create job',
        change: 'updated',
      },
      {
        kind: 'request',
        id: 'req_get_job',
        name: 'Get job status',
        change: 'unchanged',
      },
      {
        kind: 'request',
        id: 'req_get_result',
        name: 'Fetch result (renamed)',
        change: 'updated',
      },
      expect.objectContaining({ kind: 'workflow', change: 'unchanged' }),
    ]);
    expect(
      preview.references.filter((reference) => reference.kind === 'secret'),
    ).toEqual([
      {
        kind: 'secret',
        name: 'api_token',
        requestId: 'req_create_job',
        path: ['auth', 'token'],
      },
    ]);
    expect(preview.bundle.workflow.id).toBe('wf_job_polling');
    expect(events).toEqual([]);
    expect((await service.requests.get('req_get_result')).revision).toBe(1);

    const { service: empty } = await open();
    const fresh = await empty.previewImport(fastExample());
    expect(fresh.changes.every((change) => change.change === 'created')).toBe(
      true,
    );
    const bad = fastExample();
    bad.workflow.entryNodeId = 'missing_node';
    expect((await serviceError(empty.previewImport(bad))).code).toBe(
      'INVALID_DEFINITION',
    );
  });

  test('rejects an invalid bundle before writing anything', async () => {
    const { service } = await open();
    const bundle = fastExample();
    bundle.workflow.entryNodeId = 'missing_node';
    const error = await serviceError(service.importBundle(bundle));
    expect(error.code).toBe('INVALID_DEFINITION');
    expect(error.issues.length).toBeGreaterThan(0);
    expect(await service.requests.list()).toEqual([]);
  });

  test('exports a valid portable bundle that round-trips', async () => {
    const { service } = await withExample();
    const exported = await service.exportBundle('wf_job_polling');
    expect(validateWorkflowBundle(exported).ok).toBe(true);
    expect(exported.requests.map((item) => item.id)).toEqual([
      'req_create_job',
      'req_get_job',
      'req_get_result',
    ]);

    const { service: other } = await open();
    await other.importBundle(exported);
    expect(await other.exportBundle('wf_job_polling')).toEqual(exported);
  });

  test('will not export a workflow whose saved request is missing', async () => {
    const { service } = await open();
    const bundle = fastExample();
    await service.workflows.create(bundle.workflow);
    const error = await serviceError(service.exportBundle('wf_job_polling'));
    expect(error.code).toBe('NOT_RUNNABLE');
    expect(error.issues.map((issue) => issue.code)).toContain(
      'UNKNOWN_REQUEST',
    );
  });
});

describe('change notifications', () => {
  test('isolates subscriber failures and supports unsubscribing', async () => {
    const failures: unknown[] = [];
    const { service, events } = await open({
      onListenerError: (error) => failures.push(error),
    });
    const unsubscribe = service.subscribe(() => {
      throw new Error('listener bug');
    });
    await service.requests.create(request);
    expect(failures).toHaveLength(1);
    expect(events).toHaveLength(1);

    unsubscribe();
    await service.requests.delete('req_health', 1);
    expect(failures).toHaveLength(1);
    expect(events[1]).toEqual({
      type: 'definition.changed',
      kind: 'request',
      id: 'req_health',
      change: 'deleted',
    });
  });
});
