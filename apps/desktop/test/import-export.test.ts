import { describe, expect, test } from '@jest/globals';
import {
  bundleReferences,
  type WorkflowBundle,
} from '@project-neo/workflow-core';
import {
  exportFileName,
  neededNames,
  typedCredentials,
} from '../src/shared/import-export';
import { example } from './helpers';

function withCredentials(): WorkflowBundle {
  const bundle = example();
  const [create, status, result] = bundle.requests;
  create!.auth = {
    kind: 'bearer',
    token: { kind: 'secret', name: 'api_token' },
  };
  status!.auth = {
    kind: 'apiKey',
    name: 'X-API-Key',
    in: 'header',
    value: { kind: 'secret', name: 'api_token' },
  };
  result!.headers = [
    {
      name: 'X-Tenant',
      enabled: true,
      value: { kind: 'environment', name: 'tenant' },
    },
  ];
  const repeat = bundle.workflow.nodes.find((node) => node.type === 'repeat');
  if (repeat?.type !== 'repeat') throw new Error('No repeat in example.');
  const poll = repeat.body.nodes.find((node) => node.type === 'request');
  if (poll?.type !== 'request') throw new Error('No loop request.');
  poll.bindings['signature'] = { kind: 'secret', name: 'signing_key' };
  return bundle;
}

describe('import and export helpers', () => {
  test('says where each secret and environment value is used', () => {
    const bundle = withCredentials();
    const needed = neededNames(bundleReferences(bundle), bundle);
    expect(needed.secrets).toEqual([
      {
        name: 'api_token',
        uses: [
          { owner: 'request "Create job"', field: 'bearer token' },
          { owner: 'request "Get job status"', field: 'API key "X-API-Key"' },
        ],
      },
      {
        name: 'signing_key',
        uses: [
          {
            owner: expect.stringMatching(/^step ".+" \(in a loop\)$/),
            field: 'input "signature"',
          },
        ],
      },
    ]);
    expect(needed.environment.map((item) => item.name)).toEqual([
      'baseUrl',
      'tenant',
    ]);
    expect(needed.environment[1]!.uses).toEqual([
      { owner: 'request "Get result"', field: 'header "X-Tenant"' },
    ]);
    expect(needed.environment[0]!.uses[0]).toEqual({
      owner: 'request "Create job"',
      field: 'base URL',
    });
  });

  test('finds credentials typed in as text before exporting', () => {
    const bundle = example();
    expect(typedCredentials(bundle)).toEqual([]);
    bundle.requests[0]!.auth = {
      kind: 'bearer',
      token: { kind: 'literal', value: 'abc123' },
    };
    bundle.requests[1]!.headers = [
      {
        name: 'Authorization',
        enabled: true,
        value: { kind: 'literal', value: 'Bearer xyz' },
      },
      // Harmless names and empty values are fine.
      {
        name: 'Accept',
        enabled: true,
        value: { kind: 'literal', value: 'application/json' },
      },
      {
        name: 'X-Api-Key',
        enabled: true,
        value: { kind: 'literal', value: '' },
      },
    ];
    expect(typedCredentials(bundle)).toEqual([
      { owner: 'request "Create job"', field: 'bearer token' },
      { owner: 'request "Get job status"', field: 'header "Authorization"' },
    ]);
  });

  test('names export files after the workflow', () => {
    expect(exportFileName('Create and verify a job')).toBe(
      'create-and-verify-a-job.neo.json',
    );
    expect(exportFileName('???')).toBe('workflow.neo.json');
  });
});
