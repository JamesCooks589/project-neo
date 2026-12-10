import { describe, expect, test } from '@jest/globals';
import type { Environment } from '@project-neo/app-service';
import {
  missingNames,
  newEnvironment,
  newValueName,
  parseJsonValue,
  references,
  removeValue,
  renameValue,
  setValue,
  valueText,
} from '../src/shared/environment-edit';
import { example } from './helpers';

const staging: Environment = {
  id: 'staging',
  revision: 1,
  name: 'Staging',
  values: { baseUrl: 'https://staging.test', retries: 3 },
};

describe('environment editing helpers', () => {
  test('creates environments with a baseUrl and a unique ID', () => {
    expect(newEnvironment(' Staging EU ', [])).toEqual({
      id: 'staging_eu',
      revision: 1,
      name: 'Staging EU',
      values: { baseUrl: 'https://' },
    });
    expect(newEnvironment('Staging', ['staging']).id).toBe('staging_1');
    expect(newEnvironment('!!!', []).id).toBe('environment');
    expect(newEnvironment('2026 Staging', []).id).toBe('env_2026_staging');
    expect(newEnvironment('2026 Staging', ['env_2026_staging']).id).toBe(
      'env_2026_staging_1',
    );
  });

  test('renames, sets and removes values in place', () => {
    expect(Object.keys(renameValue(staging, 'baseUrl', 'url').values)).toEqual([
      'url',
      'retries',
    ]);
    expect(renameValue(staging, 'baseUrl', 'retries')).toBe(staging);
    expect(setValue(staging, 'retries', 5).values).toEqual({
      baseUrl: 'https://staging.test',
      retries: 5,
    });
    expect(removeValue(staging, 'retries').values).toEqual({
      baseUrl: 'https://staging.test',
    });
    expect(newValueName(staging)).toBe('value');
    expect(newValueName(setValue(staging, 'value', ''))).toBe('value_1');
  });

  test('edits text as text and everything else as JSON', () => {
    expect(valueText('abc')).toEqual({ json: false, text: 'abc' });
    expect(valueText(3)).toEqual({ json: true, text: '3' });
    expect(valueText({ a: [1] })).toEqual({ json: true, text: '{"a":[1]}' });
    expect(parseJsonValue('[1, 2]')).toEqual([1, 2]);
    expect(parseJsonValue('null')).toBeNull();
    expect(parseJsonValue('{')).toBeUndefined();
  });

  test('finds the environment values and secrets that are referenced', () => {
    const { workflow, requests } = example();
    const withSecret = {
      ...requests[0]!,
      name: 'Secured',
      auth: {
        kind: 'bearer' as const,
        token: { kind: 'secret' as const, name: 'api_token' },
      },
      // References inside literal data are not references.
      body: {
        kind: 'json' as const,
        value: {
          kind: 'literal' as const,
          value: { kind: 'secret', name: 'not_a_reference' },
        },
      },
    };
    const found = references([...requests, withSecret], [workflow]);
    expect(found.environment.get('baseUrl')).toEqual(
      expect.arrayContaining(['Secured', workflow.name]),
    );
    expect(found.secret.get('api_token')).toEqual(['Secured']);
    expect(found.secret.has('not_a_reference')).toBe(false);

    expect(missingNames(found.environment, ['baseUrl'])).toEqual([]);
    expect(missingNames(found.secret, [])).toEqual(['api_token']);
  });
});
