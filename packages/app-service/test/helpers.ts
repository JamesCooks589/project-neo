import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  HttpResponse,
  HttpTransport,
  JsonValue,
  PreparedRequest,
} from '@project-neo/workflow-core';
import {
  type AppService,
  type AppServiceOptions,
  createMemoryStore,
  openAppService,
  ServiceError,
  type ServiceEvent,
} from '../src';

export function rawExample(): {
  requests: Record<string, unknown>[];
  workflow: Record<string, unknown> & { nodes: Record<string, unknown>[] };
} {
  return JSON.parse(
    readFileSync(
      resolve(__dirname, '../../../../examples/job-polling.bundle.json'),
      'utf8',
    ),
  );
}

/** Example with polling made immediate, so runs finish quickly. */
export function fastExample() {
  const bundle = rawExample();
  const repeat = bundle.workflow.nodes.find((node) => node.type === 'repeat')!;
  repeat.intervalMs = 0;
  return bundle;
}

function response(json: JsonValue, status = 200): HttpResponse {
  const body = JSON.stringify(json);
  return {
    status,
    headers: [{ name: 'content-type', value: 'application/json' }],
    body: {
      encoding: 'base64',
      data: Buffer.from(body).toString('base64'),
      byteLength: Buffer.byteLength(body),
      preview: body,
      previewTruncated: false,
      jsonParse: 'parsed',
    },
    json,
    durationMs: 1,
  };
}

/** A transport that answers the job-polling example without a network. */
export function scriptedTransport() {
  const calls: PreparedRequest[] = [];
  let polls = 0;
  const http: HttpTransport = {
    async execute(request) {
      calls.push(structuredClone(request));
      const path = new URL(request.url).pathname;
      if (request.method === 'POST') return response({ jobId: 'job_1' }, 202);
      if (path === '/jobs/job_1') {
        polls += 1;
        return response({ state: polls >= 3 ? 'completed' : 'processing' });
      }
      return response({ recordIds: ['record_123'] });
    },
  };
  return { http, calls };
}

export async function open(overrides: Partial<AppServiceOptions> = {}) {
  const store = overrides.store ?? createMemoryStore();
  const events: ServiceEvent[] = [];
  const service = await openAppService({
    http: scriptedTransport().http,
    ...overrides,
    store,
  });
  service.subscribe((event) => events.push(event));
  return { service, store, events };
}

export async function withExample(
  overrides: Partial<AppServiceOptions> = {},
): Promise<Awaited<ReturnType<typeof open>> & { service: AppService }> {
  const opened = await open(overrides);
  await opened.service.importBundle(fastExample());
  await opened.service.environments.create({
    id: 'local',
    name: 'Local',
    values: { baseUrl: 'http://fixture.test' },
  });
  opened.events.length = 0;
  return opened;
}

/** Resolves with the ServiceError a promise rejects with. */
export async function serviceError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ServiceError) return error;
    throw error;
  }
  throw new Error('Expected a ServiceError.');
}
