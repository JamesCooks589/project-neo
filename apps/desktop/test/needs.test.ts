import { expect, test } from '@jest/globals';
import { describeMissing, missingIn } from '../src/shared/needs';
import { example } from './helpers';

test('lists what a workflow needs that its environment lacks', () => {
  const { workflow, requests } = example();
  const token = { kind: 'secret' as const, name: 'token' };
  const auth = { kind: 'bearer' as const, token };
  // Only requests the workflow uses count, including those in a repeat.
  const using = requests.map((item) => ({ ...item, auth }));
  const unused = {
    ...requests[0]!,
    id: 'unused',
    auth: { ...auth, token: { ...token, name: 'other' } },
  };
  const local = {
    id: 'local',
    revision: 1,
    name: 'Local',
    values: { baseUrl: 'http://api.test' },
  };
  expect(missingIn(workflow, [...using, unused], local, [])).toEqual({
    secrets: ['token'],
    values: [],
  });
  expect(missingIn(workflow, using, local, ['token'])).toEqual({
    secrets: [],
    values: [],
  });
  expect(missingIn(workflow, using, undefined, [])).toEqual({
    secrets: ['token'],
    values: ['baseUrl'],
  });
});

test('says what is missing', () => {
  const none = { secrets: [], values: [] };
  expect(describeMissing(none, 'Local')).toBeUndefined();
  expect(describeMissing({ ...none, secrets: ['token'] }, 'Local')).toBe(
    'Local needs the secret token before this can run',
  );
  expect(
    describeMissing({ secrets: ['a', 'b'], values: ['url'] }, undefined),
  ).toBe('Needs an environment with the secrets a, b and the value url');
});
