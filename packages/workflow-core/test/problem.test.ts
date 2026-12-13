import { describe, expect, test } from '@jest/globals';
import {
  describeProblem,
  type HttpTransport,
  type JsonValue,
  type Predicate,
  runWorkflow,
} from '../src';

const path = (at: string) => ({
  kind: 'stepOutput' as const,
  nodeId: 'load_tasks',
  path: at,
});
const literal = (value: JsonValue) => ({ kind: 'literal' as const, value });

/** Runs one request and one check on its response. */
async function problem(
  predicate: Predicate,
  status: number,
  json: JsonValue,
  execute?: HttpTransport['execute'],
) {
  const text = JSON.stringify(json);
  const report = await runWorkflow(
    {
      bundleVersion: 1,
      requests: [
        {
          id: 'tasks',
          revision: 1,
          name: 'Tasks',
          method: 'GET',
          url: { base: literal('http://api.test'), path: '/tasks' },
          auth: {
            kind: 'bearer',
            token: { kind: 'secret', name: 'session' },
          },
        },
      ],
      workflow: {
        schemaVersion: 1,
        id: 'wf',
        revision: 1,
        name: 'Flow',
        limits: { maxRunDurationMs: 5000, maxNodeInvocations: 5 },
        entryNodeId: 'load_tasks',
        nodes: [
          { id: 'load_tasks', type: 'request', requestRef: { id: 'tasks' } },
          { id: 'check', name: 'Check the tasks', type: 'assert', predicate },
          { id: 'done', type: 'end', outcome: 'passed' },
        ],
        edges: [
          { from: 'load_tasks', port: 'response', to: 'check' },
          { from: 'check', port: 'pass', to: 'done' },
        ],
      },
    },
    {
      resolveSecret: async () => 'hunter2',
      http: {
        execute:
          execute ??
          (async () => ({
            status,
            headers: [],
            body: {
              encoding: 'base64',
              data: Buffer.from(text).toString('base64'),
              byteLength: text.length,
              preview: text,
              previewTruncated: false,
              jsonParse: 'parsed',
            },
            json,
            durationMs: 1,
          })),
      },
    },
  );
  return describeProblem(report);
}

describe('why a run did not pass', () => {
  const ok: Predicate = {
    op: 'eq',
    left: path('/response/status'),
    right: literal(200),
  };
  const scope: Predicate = {
    op: 'eq',
    left: path('/response/json/scope'),
    right: literal('mine'),
  };

  test('is nothing when it passed', async () => {
    expect(await problem(ok, 200, {})).toBeUndefined();
  });

  test('names the check, the request and its status', async () => {
    expect(await problem({ op: 'and', args: [ok, scope] }, 401, {})).toBe(
      'Check the tasks: Load tasks returned 401, expected 200',
    );
  });

  test('gives the value found, and an error status that may explain it', async () => {
    expect(
      await problem({ op: 'and', args: [ok, scope] }, 200, { scope: 'all' }),
    ).toBe('Check the tasks: scope from Load tasks was "all", expected "mine"');
    const exists: Predicate = {
      op: 'exists',
      value: path('/response/json/stages/0'),
    };
    expect(await problem(exists, 200, {})).toBe(
      'Check the tasks: stages.0 from Load tasks was missing',
    );
    expect(await problem(exists, 403, {})).toBe(
      'Check the tasks: stages.0 from Load tasks, which returned 403, was missing',
    );
    expect(await problem({ op: 'not', arg: ok }, 200, {})).toBe(
      'Check the tasks: was not true',
    );
  });

  test('never shows a secret the API sent back', async () => {
    const text = await problem(scope, 200, { scope: 'for hunter2 only' });
    expect(text).toContain('[REDACTED]');
    expect(text).not.toContain('hunter2');
  });

  test('names a request that could not be sent', async () => {
    expect(
      await problem(ok, 200, {}, () => Promise.reject(new Error('cut off'))),
    ).toBe('Load tasks: cut off');
  });
});
