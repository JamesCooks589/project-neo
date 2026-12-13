import { describe, expect, test } from '@jest/globals';
import type { ValueSpec, WorkflowNode } from '@project-neo/workflow-core';
import {
  describeNode,
  describePayload,
  describePredicate,
  describeValue,
  nodeTitle,
} from '../src/shared/describe';
import { example } from './helpers';

describe('board descriptions', () => {
  test('names steps by their name, or make their ID readable', () => {
    expect(nodeTitle({ id: 'create_job', name: 'Make it' })).toBe('Make it');
    expect(nodeTitle({ id: 'create_job' })).toBe('Create job');
    expect(nodeTitle({ id: '_' })).toBe('_');
    const named = (id: string) => (id === 'a' ? 'Create the order' : id);
    expect(
      describeValue({ kind: 'stepOutput', nodeId: 'a', path: '/b' }, named),
    ).toBe('Create the order › b');
  });

  test('summarizes every kind of value reference', () => {
    const specs: [ValueSpec, string][] = [
      [{ kind: 'literal', value: 'x'.repeat(40) }, '"' + 'x'.repeat(30) + '…'],
      [{ kind: 'workflowInput', name: 'id' }, 'input id'],
      [{ kind: 'requestInput', name: 'id' }, 'input id'],
      [{ kind: 'environment', name: 'baseUrl' }, 'environment baseUrl'],
      [{ kind: 'secret', name: 'token' }, 'secret token'],
      [{ kind: 'stepOutput', nodeId: 'a', path: '/b' }, 'A › b'],
      [
        {
          kind: 'stepOutput',
          nodeId: 'create_job',
          path: '/response/json/ids/0',
        },
        'Create job › ids[0]',
      ],
      [{ kind: 'stepOutput', nodeId: 'a', path: '' }, 'A'],
      [{ kind: 'loopContext', path: '/iteration' }, 'round number'],
      [{ kind: 'bodyResult', path: '/ok' }, 'result › ok'],
      [{ kind: 'object', entries: {} }, '{…}'],
      [{ kind: 'array', items: [] }, '[…]'],
    ];
    for (const [spec, text] of specs) expect(describeValue(spec)).toBe(text);
  });

  test('summarizes predicates', () => {
    const a: ValueSpec = { kind: 'stepOutput', nodeId: 'a', path: '/s' };
    const one: ValueSpec = { kind: 'literal', value: 1 };
    expect(describePredicate({ op: 'gte', left: a, right: one })).toBe(
      'A › s ≥ 1',
    );
    expect(describePredicate({ op: 'exists', value: a })).toBe(
      'A › s is there',
    );
    expect(
      describePredicate({
        op: 'or',
        args: [
          { op: 'not', arg: { op: 'eq', left: a, right: one } },
          { op: 'contains', left: a, right: one },
        ],
      }),
    ).toBe('not (A › s = 1) or A › s includes 1');
  });

  test('describes each node type in the example and the rest', () => {
    const bundle = example();
    const requests = new Map(bundle.requests.map((item) => [item.id, item]));
    const lines = Object.fromEntries(
      bundle.workflow.nodes.map((node) => [
        node.id,
        describeNode(
          node,
          node.type === 'request'
            ? requests.get(node.requestRef.id)
            : undefined,
        ),
      ]),
    );
    expect(lines['create_job']).toBe('POST /jobs');
    expect(lines['job_accepted']).toBe('Create job › status code = 202');
    expect(lines['wait_for_job']).toBe(
      'Until result › state = "completed" · up to 5 times, 1 s apart',
    );
    expect(lines['passed']).toBe('Run passes');
    expect(lines['failed']).toBe('Run fails');

    const missing: WorkflowNode = {
      id: 'r',
      type: 'request',
      requestRef: { id: 'gone' },
      bindings: {},
    };
    expect(describeNode(missing)).toBe('Missing request gone');
    expect(
      describeNode({
        id: 'x',
        type: 'return',
        value: { kind: 'literal', value: true },
      }),
    ).toBe('Returns true');
  });

  test('summarizes event payloads, skipping evidence', () => {
    expect(
      describePayload({ status: 202, evidence: { a: 1 }, headers: [] }),
    ).toBe('status 202 · headers …');
    expect(describePayload(null)).toBe('null');
    expect(describePayload(['a'])).toBe('["a"]');
  });
});
