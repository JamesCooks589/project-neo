import { describe, expect, test } from '@jest/globals';
import { bundleReferences, type WorkflowBundle } from '../src';
import { example } from './helpers';

describe('bundle references', () => {
  test('lists environment values used by the example requests', () => {
    const bundle = example();
    const references = bundleReferences(bundle);
    expect(references.length).toBe(bundle.requests.length);
    for (const reference of references)
      expect(reference).toMatchObject({
        kind: 'environment',
        name: 'baseUrl',
        path: ['url', 'base'],
      });
  });

  test('finds secrets in requests and steps, including loop bodies', () => {
    const bundle: WorkflowBundle = example();
    const request = bundle.requests[0]!;
    request.auth = {
      kind: 'basic',
      username: { kind: 'environment', name: 'user' },
      password: { kind: 'secret', name: 'password' },
    };
    request.headers = [
      {
        name: 'X-Key',
        enabled: true,
        value: {
          kind: 'object',
          entries: { key: { kind: 'secret', name: 'api_key' } },
        },
      },
    ];
    // A literal shaped like a reference is only data.
    request.body = {
      kind: 'json',
      value: { kind: 'literal', value: { kind: 'secret', name: 'fake' } },
    };
    const repeat = bundle.workflow.nodes.find((item) => item.type === 'repeat');
    if (repeat?.type !== 'repeat') throw new Error('No repeat in example.');
    const inner = repeat.body.nodes.find((item) => item.type === 'request');
    if (inner?.type !== 'request') throw new Error('No loop request.');
    inner.bindings['token'] = { kind: 'secret', name: 'loop_token' };

    const secrets = bundleReferences(bundle).filter(
      (reference) => reference.kind === 'secret',
    );
    expect(secrets).toEqual([
      {
        kind: 'secret',
        name: 'api_key',
        requestId: request.id,
        path: ['headers', 0, 'value', 'entries', 'key'],
      },
      {
        kind: 'secret',
        name: 'password',
        requestId: request.id,
        path: ['auth', 'password'],
      },
      {
        kind: 'secret',
        name: 'loop_token',
        nodeId: inner.id,
        path: ['bindings', 'token'],
      },
    ]);
    expect(bundleReferences(bundle)).toContainEqual({
      kind: 'environment',
      name: 'user',
      requestId: request.id,
      path: ['auth', 'username'],
    });
  });
});
