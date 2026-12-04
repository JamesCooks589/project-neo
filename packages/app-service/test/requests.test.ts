import { describe, expect, test } from '@jest/globals';
import type { HttpTransport } from '@project-neo/workflow-core';
import { scriptedTransport, serviceError, withExample } from './helpers';

describe('checking and sending single requests', () => {
  test('checks an unsaved request without storing it', async () => {
    const { service, events } = await withExample();
    const saved = await service.requests.get('req_get_job');
    expect(await service.requests.check(saved)).toEqual([]);
    const issues = await service.requests.check({
      ...saved,
      url: { ...saved.url, path: 'jobs' },
    });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'SCHEMA_ERROR', path: ['url', 'path'] }),
    ]);
    expect(events).toEqual([]);
  });

  test('sends a saved request against an environment', async () => {
    const { http, calls } = scriptedTransport();
    const { service, events } = await withExample({ http });
    const result = await service.requests.send({
      requestId: 'req_create_job',
      environmentId: 'local',
    });
    expect(result.status).toBe('completed');
    expect(result.response).toMatchObject({
      status: 202,
      json: { jobId: 'job_1' },
    });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://fixture.test/jobs',
    });
    // Trying a request is not a run.
    expect(await service.runs.list()).toEqual([]);
    expect(events).toEqual([]);
  });

  test('sends an unsaved draft with inputs', async () => {
    const { http, calls } = scriptedTransport();
    const { service } = await withExample({ http });
    const draft = {
      ...(await service.requests.get('req_get_job')),
      name: 'Draft',
    };
    const result = await service.requests.send({
      request: draft,
      environmentId: 'local',
      inputs: { jobId: 'job_1' },
    });
    expect(result.status).toBe('completed');
    expect(calls[0]?.url).toBe('http://fixture.test/jobs/job_1');
    expect((await service.requests.get('req_get_job')).name).toBe(
      'Get job status',
    );
  });

  test('refuses unknown requests, environments and invalid drafts', async () => {
    const { service } = await withExample();
    expect(
      (await serviceError(service.requests.send({ requestId: 'missing' })))
        .code,
    ).toBe('NOT_FOUND');
    expect(
      (
        await serviceError(
          service.requests.send({
            requestId: 'req_get_job',
            environmentId: 'missing',
          }),
        )
      ).code,
    ).toBe('NOT_FOUND');
    const invalid = await serviceError(
      service.requests.send({ request: { id: 'x' } }),
    );
    expect(invalid.code).toBe('NOT_RUNNABLE');
    expect(invalid.issues.length).toBeGreaterThan(0);
  });

  test('resolves secrets with the request as context', async () => {
    const { http, calls } = scriptedTransport();
    const asked: unknown[] = [];
    const { service } = await withExample({
      http,
      resolveSecret: async (name, context) => {
        asked.push({ name, context });
        return 'tok';
      },
    });
    const create = await service.requests.get('req_create_job');
    const result = await service.requests.send({
      request: {
        ...create,
        auth: { kind: 'bearer', token: { kind: 'secret', name: 'api' } },
      },
      environmentId: 'local',
    });
    expect(asked).toEqual([
      {
        name: 'api',
        context: { requestId: 'req_create_job', environmentId: 'local' },
      },
    ]);
    expect(calls[0]?.headers).toContainEqual({
      name: 'Authorization',
      value: 'Bearer tok',
    });
    expect(JSON.stringify(result)).not.toContain('Bearer tok');
  });

  test('close cancels requests being sent and refuses new ones', async () => {
    const http: HttpTransport = {
      execute: (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        ),
    };
    const { service } = await withExample({ http });
    const pending = service.requests.send({
      requestId: 'req_create_job',
      environmentId: 'local',
    });
    // Let the send reach the transport before closing.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await service.close();
    expect((await pending).status).toBe('cancelled');
    expect(
      (
        await serviceError(
          service.requests.send({ requestId: 'req_create_job' }),
        )
      ).code,
    ).toBe('SERVICE_CLOSED');
  });

  test('a send closed during its lookups is cancelled before it is sent', async () => {
    const { http, calls } = scriptedTransport();
    const { service } = await withExample({ http });
    // close() starts while the saved request is still being read.
    const pending = service.requests.send({
      requestId: 'req_create_job',
      environmentId: 'local',
    });
    await service.close();
    expect((await pending).status).toBe('cancelled');
    expect(calls).toEqual([]);
  });
});
