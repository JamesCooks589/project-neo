import { describe, expect, test } from '@jest/globals';
import type { ValueSpec, WorkflowNode } from '@project-neo/workflow-core';
import {
  describeNode,
  describePayload,
  describePredicate,
  describeValue,
} from '../src/shared/describe';
import { example } from './helpers';

describe('board descriptions', () => {
  test('summarizes every kind of value reference', () => {
    const specs: [ValueSpec, string][] = [
      [{ kind: 'literal', value: 'x'.repeat(40) }, '"' + 'x'.repeat(30) + '…'],
      [{ kind: 'workflowInput', name: 'id' }, 'input.id'],
      [{ kind: 'requestInput', name: 'id' }, 'request.id'],
      [{ kind: 'environment', name: 'baseUrl' }, 'env.baseUrl'],
      [{ kind: 'secret', name: 'token' }, 'secret.token'],
      [{ kind: 'stepOutput', nodeId: 'a', path: '/b' }, 'a/b'],
      [{ kind: 'loopContext', path: '/iteration' }, 'loop/iteration'],
      [{ kind: 'bodyResult', path: '/ok' }, 'result/ok'],
      [{ kind: 'object', entries: {} }, '{…}'],
      [{ kind: 'array', items: [] }, '[…]'],
    ];
    for (const [spec, text] of specs) expect(describeValue(spec)).toBe(text);
  });

  test('summarizes predicates', () => {
    const a: ValueSpec = { kind: 'stepOutput', nodeId: 'a', path: '/s' };
    const one: ValueSpec = { kind: 'literal', value: 1 };
    expect(describePredicate({ op: 'gte', left: a, right: one })).toBe(
      'a/s ≥ 1',
    );
    expect(describePredicate({ op: 'exists', value: a })).toBe('a/s exists');
    expect(
      describePredicate({
        op: 'or',
        args: [
          { op: 'not', arg: { op: 'eq', left: a, right: one } },
          { op: 'contains', left: a, right: one },
        ],
      }),
    ).toBe('not (a/s = 1) or a/s contains 1');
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
    expect(lines['job_accepted']).toBe('create_job/response/status = 202');
    expect(lines['wait_for_job']).toMatch(/^Up to 5× · every 1000 ms · until /);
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
