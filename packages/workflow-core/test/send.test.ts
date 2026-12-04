import { describe, expect, test } from '@jest/globals';
import {
  type HttpResponse,
  type HttpTransport,
  type PreparedRequest,
  type RequestDefinition,
  sendRequest,
  validateRequestDefinition,
} from '../src';
import { example } from './helpers';

const getJob = () =>
  structuredClone(
    example().requests.find((item) => item.id === 'req_get_job')!,
  );

function reply(body: string, status = 200): HttpResponse {
  let json: HttpResponse['json'];
  try {
    json = JSON.parse(body) as HttpResponse['json'];
  } catch {
    json = undefined;
  }
  return {
    status,
    headers: [{ name: 'content-type', value: 'application/json' }],
    body: {
      encoding: 'base64',
      data: Buffer.from(body).toString('base64'),
      byteLength: Buffer.byteLength(body),
      preview: body,
      previewTruncated: false,
      jsonParse: json === undefined ? 'not-json' : 'parsed',
    },
    ...(json === undefined ? {} : { json }),
    durationMs: 3,
  };
}

function recorder(answer: (request: PreparedRequest) => HttpResponse) {
  const calls: PreparedRequest[] = [];
  const http: HttpTransport = {
    async execute(request) {
      calls.push(structuredClone(request));
      return answer(request);
    },
  };
  return { http, calls };
}

describe('checking one saved request', () => {
  test('accepts the example requests', () => {
    for (const request of example().requests)
      expect(validateRequestDefinition(request)).toEqual([]);
  });

  test('reports structural problems with paths relative to the request', () => {
    const issues = validateRequestDefinition({ ...getJob(), method: 'FETCH' });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'SCHEMA_ERROR', path: ['method'] }),
    ]);
    expect(validateRequestDefinition('nope')).toEqual([
      expect.objectContaining({ code: 'SCHEMA_ERROR', path: [] }),
    ]);
  });

  test('applies the bundle’s request rules', () => {
    const request = getJob();
    request.url.path = '/jobs/{missing}';
    request.url.base = { kind: 'literal', value: 'ftp://example.test' };
    request.headers.push({
      name: 'X-Step',
      value: { kind: 'stepOutput', nodeId: 'a', path: '' },
      enabled: true,
    });
    const codes = validateRequestDefinition(request).map((issue) => [
      issue.code,
      issue.path.join('.'),
    ]);
    expect(codes).toEqual(
      expect.arrayContaining([
        ['UNKNOWN_INPUT', 'url.path'],
        ['INVALID_URL_BASE', 'url.base'],
        ['INVALID_REFERENCE_SCOPE', 'headers.0.value'],
      ]),
    );
    // A standalone request may use any environment value.
    expect(
      validateRequestDefinition({
        ...getJob(),
        url: { base: { kind: 'environment', name: 'other' }, path: '/x' },
        inputs: {},
      }),
    ).toEqual([]);
  });
});

describe('sending one saved request', () => {
  test('resolves inputs and the environment, and returns the exchange', async () => {
    const { http, calls } = recorder(() => reply('{"state":"completed"}'));
    const result = await sendRequest(getJob(), {
      http,
      environment: { baseUrl: 'http://api.test/v1/' },
      inputs: { jobId: 'job 7' },
    });
    expect(result.status).toBe('completed');
    expect(calls[0]?.url).toBe('http://api.test/v1/jobs/job%207');
    expect(result.request).toMatchObject({
      method: 'GET',
      url: 'http://api.test/v1/jobs/job%207',
    });
    expect(result.response).toMatchObject({
      status: 200,
      json: { state: 'completed' },
      durationMs: 3,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(Date.parse(result.finishedAt)).toBeGreaterThanOrEqual(
      Date.parse(result.startedAt),
    );
  });

  test('reports missing inputs and environment values without sending', async () => {
    const { http, calls } = recorder(() => reply('{}'));
    const noInput = await sendRequest(getJob(), {
      http,
      environment: { baseUrl: 'http://api.test' },
    });
    expect(noInput).toMatchObject({
      status: 'errored',
      error: { code: 'MISSING_INPUT' },
    });
    const noEnvironment = await sendRequest(getJob(), {
      http,
      inputs: { jobId: 'a' },
    });
    expect(noEnvironment.status).toBe('errored');
    expect(noEnvironment.request).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('redacts resolved secrets from the request and response', async () => {
    const request: RequestDefinition = {
      ...getJob(),
      auth: { kind: 'bearer', token: { kind: 'secret', name: 'token' } },
    };
    const { http, calls } = recorder((sent) =>
      reply('{"echo":"' + sent.headers[0]!.value + '"}'),
    );
    let asked = 0;
    const result = await sendRequest(request, {
      http,
      environment: { baseUrl: 'http://api.test' },
      inputs: { jobId: 'a' },
      resolveSecret: async () => {
        asked += 1;
        return 's3cret';
      },
    });
    expect(calls[0]?.headers).toContainEqual({
      name: 'Authorization',
      value: 'Bearer s3cret',
    });
    expect(asked).toBe(1);
    expect(JSON.stringify(result)).not.toContain('s3cret');
    expect(result.status).toBe('completed');
  });

  test('stops at the request timeout or when cancelled', async () => {
    const hang: HttpTransport = {
      execute: () => new Promise(() => {}),
    };
    const slow = await sendRequest(
      { ...getJob(), timeoutMs: 20 },
      {
        http: hang,
        environment: { baseUrl: 'http://api.test' },
        inputs: { jobId: 'a' },
      },
    );
    expect(slow).toMatchObject({
      status: 'errored',
      error: { code: 'REQUEST_TIMEOUT' },
    });

    const controller = new AbortController();
    const pending = sendRequest(getJob(), {
      http: hang,
      environment: { baseUrl: 'http://api.test' },
      inputs: { jobId: 'a' },
      signal: controller.signal,
    });
    controller.abort();
    expect(await pending).toMatchObject({
      status: 'cancelled',
      error: { code: 'CANCELLED' },
    });
  });

  test('sends nothing when already cancelled', async () => {
    const { http, calls } = recorder(() => reply('{}'));
    const controller = new AbortController();
    controller.abort();
    const result = await sendRequest(getJob(), {
      http,
      environment: { baseUrl: 'http://api.test' },
      inputs: { jobId: 'a' },
      signal: controller.signal,
    });
    expect(result).toMatchObject({ status: 'cancelled' });
    expect(result.request).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('reports a failing transport as an error', async () => {
    const broken: HttpTransport = {
      execute: () => Promise.reject(new Error('connection refused')),
    };
    const result = await sendRequest(getJob(), {
      http: broken,
      environment: { baseUrl: 'http://api.test' },
      inputs: { jobId: 'a' },
    });
    expect(result).toMatchObject({
      status: 'errored',
      error: { message: 'connection refused' },
    });
    expect(result.request).toMatchObject({ method: 'GET' });
  });
});
