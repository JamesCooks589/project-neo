import { describe, expect, test } from '@jest/globals';
import type {
  InputDeclaration,
  Invocation,
  Predicate,
} from '@project-neo/workflow-core';
import { inputText, readInputs } from '../src/shared/run-inputs';
import { checkResults, elapsed, exchange } from '../src/shared/step-result';

describe('what a step did', () => {
  const status: Predicate = {
    op: 'eq',
    left: {
      kind: 'stepOutput',
      nodeId: 'create_job',
      path: '/response/status',
    },
    right: { kind: 'literal', value: 202 },
  };
  const inputs = (predicate: Predicate) =>
    ({ predicate }) as unknown as NonNullable<Invocation['inputs']>;

  test('explains each comparison with the value that was there', () => {
    expect(
      checkResults(
        inputs({
          op: 'and',
          args: [
            status,
            { op: 'not', arg: status },
            { op: 'exists', value: { kind: 'bodyResult', path: '/a' } },
            status,
          ],
        }),
        {
          op: 'and',
          result: false,
          children: [
            { op: 'eq', result: true, actual: 202, expected: 202 },
            { op: 'not', result: true, child: { result: false, actual: 500 } },
            { op: 'exists', result: false },
          ],
          shortCircuited: true,
        },
      ),
    ).toEqual([
      { text: 'Create job › status code = 202', passed: true, actual: 202 },
      {
        text: 'not (Create job › status code = 202)',
        passed: true,
        actual: 500,
      },
      { text: 'result › a is there', passed: false, actual: undefined },
    ]);
  });

  test('copes with a record that does not say', () => {
    expect(checkResults(undefined, undefined)).toEqual([]);
    expect(checkResults({ predicate: '[REDACTED]' }, { result: true })).toEqual(
      [],
    );
    expect(checkResults(inputs(status), undefined)).toEqual([]);
  });

  test('finds the request and response, however far a step got', () => {
    const turn: Invocation = {
      invocationId: '1',
      nodeId: 'a',
      nodeType: 'request',
      startedAt: '2026-12-01T00:00:00.000Z',
      status: 'errored',
    };
    expect(exchange(turn)).toEqual({ request: undefined, response: undefined });
    const request = { method: 'GET', url: 'http://x.test/', headers: [] };
    expect(exchange({ ...turn, inputs: { request } }).request).toEqual(request);
    expect(elapsed(turn.startedAt, undefined)).toBe('');
    expect(elapsed(turn.startedAt, '2026-12-01T00:00:00.040Z')).toBe('40 ms');
    expect(elapsed(turn.startedAt, '2026-12-01T00:00:02.500Z')).toBe('2.5 s');
    expect(elapsed(turn.startedAt, '2026-12-01T00:02:05.000Z')).toBe(
      '2 min 5 s',
    );
  });
});

describe('values given to a run', () => {
  const declared: Record<string, InputDeclaration> = {
    name: { type: 'string', required: true },
    count: { type: 'number', required: false, default: 3 },
    live: { type: 'boolean', required: false },
    tags: { type: 'array', required: false },
    extra: { type: 'object', required: false },
  };

  test('reads each by its type and leaves empty ones to their defaults', () => {
    expect(
      readInputs(declared, {
        name: '12',
        count: '',
        live: 'true',
        tags: '["a"]',
        extra: '{"b":1}',
      }),
    ).toEqual({
      values: { name: '12', live: true, tags: ['a'], extra: { b: 1 } },
      problems: {},
    });
  });

  test('says what is wrong with each', () => {
    const { values, problems } = readInputs(declared, {
      count: 'few',
      live: 'yes',
      tags: '{}',
      extra: '[]',
    });
    expect(values).toEqual({});
    expect(Object.keys(problems).sort()).toEqual(
      ['name', 'count', 'live', 'tags', 'extra'].sort(),
    );
  });

  test('shows defaults as they would be typed', () => {
    expect(inputText(undefined)).toBe('');
    expect(inputText('text')).toBe('text');
    expect(inputText(5)).toBe('5');
  });
});
