import { describe, expect, test } from '@jest/globals';
import {
  type Predicate,
  type ValueSpec,
  validateWorkflowBundle,
} from '@project-neo/workflow-core';
import { findNode, newWorkflow } from '../src/shared/edit';
import {
  addStep,
  checkList,
  fieldLabel,
  fieldPath,
  fieldsOf,
  fromCheckList,
  literalText,
  outputsOf,
  pointerParts,
  readLiteral,
  stepsBefore,
  toPointer,
  withRequirements,
} from '../src/shared/fields';
import { example } from './helpers';

const { workflow, requests } = example();
const response = {
  response: {
    status: 200,
    headers: [],
    body: { encoding: 'base64', data: '' },
    json: { id: 7, items: [{ sku: 'a/b' }, { sku: 'c' }, { sku: 'd' }] },
  },
  timing: { durationMs: 3 },
};

describe('fields of a step’s output', () => {
  test('names fields as people would, and reads typed names back', () => {
    expect(fieldLabel('')).toBeUndefined();
    expect(fieldLabel('/response/status')).toBe('status code');
    expect(fieldLabel('/response/json')).toBe('response body');
    expect(fieldLabel('/response/json/items/0/sku')).toBe('items[0].sku');
    expect(fieldLabel('/iterations')).toBe('iterations');
    expect(fieldPath('items[0].sku', true)).toBe('/response/json/items/0/sku');
    expect(fieldPath(' iterations ', false)).toBe('/iterations');
    expect(fieldPath('', true)).toBe('/response/json');
    const awkward = ['a/b', 'c~d'];
    expect(toPointer(awkward)).toBe('/a~1b/c~0d');
    expect(pointerParts(toPointer(awkward))).toEqual(awkward);
  });

  test('offers a response’s status and body, with what they held', () => {
    const fields = fieldsOf(response);
    expect(fields[0]).toEqual({
      path: '/response/status',
      label: 'status code',
      sample: 200,
    });
    const labels = fields.map((field) => field.label);
    expect(labels).toEqual([
      'status code',
      'response body',
      'id',
      'items',
      'items[0]',
      'items[1]',
      'items[0].sku',
      'items[1].sku',
    ]);
    expect(fieldsOf(undefined)).toEqual([]);
    expect(fieldsOf({ result: true }).map((field) => field.label)).toEqual([
      'everything',
      'result',
    ]);
    // A huge response does not freeze the page.
    const huge = Object.fromEntries(
      Array.from({ length: 5000 }, (_item, index) => ['k' + index, index]),
    );
    expect(fieldsOf(huge).length).toBeLessThanOrEqual(150);
  });

  test('keeps the last output of each step in a run', () => {
    const turn = (nodeId: string, output?: number) => ({
      invocationId: nodeId + output,
      nodeId,
      nodeType: 'return' as const,
      startedAt: '',
      status: 'completed' as const,
      ...(output === undefined ? {} : { output }),
    });
    const outputs = outputsOf([turn('a', 1), turn('a', 2), turn('b')]);
    expect([...outputs]).toEqual([['a', 2]]);
    expect(outputsOf(undefined).size).toBe(0);
  });
});

describe('steps a value can come from', () => {
  const names = (id: string) =>
    stepsBefore(workflow, id).map((node) => node.id);

  test('offers exactly the steps the engine accepts, nearest first', () => {
    expect(names('create_job')).toEqual([]);
    expect(names('download_result')).toEqual([
      'wait_for_job',
      'job_accepted',
      'create_job',
    ]);
    // Inside a repeat, its own steps and then those before the repeat.
    expect(names('return_poll')).toEqual([
      'poll_status_ok',
      'poll_request',
      'job_accepted',
      'create_job',
    ]);
    // Reached from two sides, so only what both have in common.
    expect(names('failed')).toEqual(['job_accepted', 'create_job']);

    const all = ['create_job', 'job_accepted', 'wait_for_job'];
    all.push('download_result', 'poll_request', 'poll_status_ok');
    for (const source of all) {
      const next = structuredClone(workflow);
      const target = findNode(next, 'result_valid')!.node;
      if (target.type !== 'assert') throw new Error('not an assert');
      const value: ValueSpec = {
        kind: 'stepOutput',
        nodeId: source,
        path: '/x',
      };
      target.predicate = { op: 'exists', value };
      const accepted = validateWorkflowBundle({
        ...example(),
        workflow: next,
      }).ok;
      expect([source, accepted]).toEqual([
        source,
        names('result_valid').includes(source),
      ]);
    }
  });

  test('offers the other steps while one is not connected yet', () => {
    const next = structuredClone(workflow);
    next.nodes.push({ id: 'loose', type: 'return', value: literal(1) });
    expect(
      stepsBefore(next, 'loose')
        .map((node) => node.id)
        .sort(),
    ).toEqual([
      'create_job',
      'download_result',
      'job_accepted',
      'result_valid',
      'wait_for_job',
    ]);
  });
});

const literal = (value: string | number): ValueSpec => ({
  kind: 'literal',
  value,
});

describe('choosing values and checks', () => {
  test('reads fixed values as typed, unless text is wanted', () => {
    expect(readLiteral('202')).toBe(202);
    expect(readLiteral('true')).toBe(true);
    expect(readLiteral('"202"')).toBe('202');
    expect(readLiteral('completed')).toBe('completed');
    expect(readLiteral('202', 'string')).toBe('202');
    for (const value of ['202', 'plain', '', 5, null, 'true'])
      expect(readLiteral(literalText(value))).toBe(value);
    expect(literalText('202', 'string')).toBe('202');
  });

  test('shows flat checks as a list, and leaves nested ones alone', () => {
    const one: Predicate = { op: 'eq', left: literal(1), right: literal(1) };
    const there: Predicate = { op: 'exists', value: literal(1) };
    expect(checkList(one)).toEqual({ join: 'and', checks: [one] });
    expect(fromCheckList(checkList(one)!)).toEqual(one);
    const either: Predicate = { op: 'or', args: [one, there] };
    expect(fromCheckList(checkList(either)!)).toEqual(either);
    expect(checkList({ op: 'not', arg: one })).toBeUndefined();
    expect(checkList({ op: 'and', args: [one, either] })).toBeUndefined();
  });

  test('starts a new check from the request before it', () => {
    const added = addStep(workflow, 'assert', {
      from: 'download_result',
      port: 'response',
    })!;
    expect(findNode(added.workflow, added.nodeId)?.node).toMatchObject({
      predicate: {
        op: 'lt',
        left: { nodeId: 'download_result', path: '/response/status' },
      },
    });
    expect(
      validateWorkflowBundle({
        bundleVersion: 1,
        requests,
        workflow: added.workflow,
      }).ok,
    ).toBe(true);
    // Without one, there is nothing to suggest.
    const first = addStep(newWorkflow('New', []), 'condition', {
      startOf: undefined,
    })!;
    expect(findNode(first.workflow, first.nodeId)?.node).toMatchObject({
      predicate: { op: 'eq' },
    });
  });

  test('lists the environment values in use, so a new request just works', () => {
    const added = addStep(
      newWorkflow('New', []),
      'request',
      { startOf: undefined },
      requests[0],
    )!;
    expect(added.workflow.environmentRequirements).toEqual([]);
    const ready = withRequirements(added.workflow, requests);
    expect(ready.environmentRequirements).toEqual(['baseUrl']);
    expect(
      validateWorkflowBundle({
        bundleVersion: 1,
        requests: requests.slice(0, 1),
        workflow: ready,
      }).ok,
    ).toBe(true);
    expect(withRequirements(ready, requests)).toBe(ready);

    // Inside repeats too, but not in data that only looks like a reference.
    const next = structuredClone(workflow);
    next.environmentRequirements = [];
    const inner = findNode(next, 'return_poll')!.node;
    if (inner.type !== 'return') throw new Error('not a return');
    inner.value = {
      kind: 'object',
      entries: {
        a: { kind: 'environment', name: 'inside' },
        b: {
          kind: 'literal',
          value: { kind: 'environment', name: 'just data' },
        },
      },
    };
    expect(withRequirements(next, []).environmentRequirements).toEqual([
      'inside',
    ]);
  });
});
