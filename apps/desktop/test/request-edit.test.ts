import { describe, expect, test } from '@jest/globals';
import {
  type ValidationIssue,
  type ValueSpec,
  validateRequestDefinition,
} from '@project-neo/workflow-core';
import {
  bodyText,
  convertValue,
  isValueSpec,
  issuesAt,
  newInputName,
  newRequest,
  pathPlaceholders,
  renameInput,
  sampleInputs,
  simpleValue,
  usedBy,
  withPath,
} from '../src/shared/request-edit';
import { example } from './helpers';

describe('request editing helpers', () => {
  test('creates a valid request with a unique ID', () => {
    const created = newRequest('  List orders! ', []);
    expect(created).toMatchObject({
      id: 'req_list_orders',
      name: 'List orders!',
      method: 'GET',
      revision: 1,
    });
    expect(validateRequestDefinition(created)).toEqual([]);
    expect(newRequest('List orders', ['req_list_orders']).id).toBe(
      'req_list_orders_1',
    );
    expect(newRequest('???', []).id).toBe('req_request');
  });

  test('declares inputs for new path placeholders, and never removes any', () => {
    const base = newRequest('Get order', []);
    expect(pathPlaceholders('/orders/{orderId}/lines/{line}')).toEqual([
      'orderId',
      'line',
    ]);
    const typed = withPath(base, '/orders/{orderId}');
    expect(typed.inputs).toEqual({
      orderId: { type: 'string', required: true },
    });
    expect(validateRequestDefinition(typed)).toEqual([]);
    // Invalid names are left for validation to report.
    const partial = withPath(typed, '/orders/{1x}');
    expect(Object.keys(partial.inputs)).toEqual(['orderId']);
    expect(partial.url.path).toBe('/orders/{1x}');
  });

  test('renames inputs in place and picks free names for new ones', () => {
    const request = {
      ...newRequest('x', []),
      inputs: {
        a: { type: 'string' as const, required: true },
        b: { type: 'number' as const, required: false },
      },
    };
    expect(Object.keys(renameInput(request, 'a', 'c').inputs)).toEqual([
      'c',
      'b',
    ]);
    expect(renameInput(request, 'a', 'b')).toBe(request);
    expect(renameInput(request, 'a', 'a')).toBe(request);
    expect(newInputName(request)).toBe('input');
    expect(
      newInputName({
        ...request,
        inputs: { input: { type: 'string', required: true } },
      }),
    ).toBe('input_1');
  });

  test('finds the workflows that use a request, inside loops too', () => {
    const { workflow } = example();
    expect(usedBy([workflow], 'req_get_job')).toEqual([workflow]);
    expect(usedBy([workflow], 'req_create_job')).toEqual([workflow]);
    expect(usedBy([workflow], 'req_other')).toEqual([]);
  });

  test('suggests inputs to send from defaults or empty values', () => {
    const request = {
      ...newRequest('x', []),
      inputs: {
        id: { type: 'string' as const, required: true },
        limit: { type: 'number' as const, required: false, default: 10 },
        flag: { type: 'boolean' as const, required: false },
        tags: { type: 'array' as const, required: false },
        filter: { type: 'object' as const, required: false },
      },
    };
    expect(sampleInputs(request)).toEqual({
      id: '',
      limit: 10,
      flag: false,
      tags: [],
      filter: {},
    });
  });

  test('selects issues at or below a field', () => {
    const issue = (path: ValidationIssue['path']): ValidationIssue => ({
      code: 'X',
      message: 'x',
      path,
    });
    const issues = [
      issue(['headers', 0, 'value']),
      issue(['headers', 1]),
      issue(['url']),
    ];
    expect(issuesAt(issues, ['headers', 0])).toHaveLength(1);
    expect(issuesAt(issues, ['headers'])).toHaveLength(2);
    expect(issuesAt(issues, [])).toHaveLength(3);
  });

  test('shows values in simple form where it can, else as templates', () => {
    expect(simpleValue({ kind: 'literal', value: 'abc' })).toEqual({
      kind: 'text',
      text: 'abc',
    });
    expect(simpleValue({ kind: 'secret', name: 'token' })).toEqual({
      kind: 'secret',
      name: 'token',
    });
    expect(simpleValue({ kind: 'literal', value: 3 })).toEqual({
      kind: 'template',
    });
    expect(simpleValue({ kind: 'object', entries: {} })).toEqual({
      kind: 'template',
    });

    // Templates being typed can hold anything until validation rejects them.
    for (const typed of [null, 3, 'x', [], {}, { kind: 'secret' }]) {
      const spec = typed as unknown as ValueSpec;
      expect(() => simpleValue(spec)).not.toThrow();
      expect(convertValue(spec, 'environment')).toMatchObject({
        kind: 'environment',
      });
    }
    expect(simpleValue(null as unknown as ValueSpec)).toEqual({
      kind: 'template',
    });
    expect(isValueSpec({ kind: 'literal', value: 1 })).toBe(true);
    expect(isValueSpec([])).toBe(false);

    expect(
      convertValue({ kind: 'literal', value: 'base' }, 'environment'),
    ).toEqual({ kind: 'environment', name: 'base' });
    expect(convertValue({ kind: 'requestInput', name: 'id' }, 'text')).toEqual({
      kind: 'literal',
      value: 'id',
    });
    const template = { kind: 'array' as const, items: [] };
    expect(convertValue(template, 'template')).toBe(template);
    expect(convertValue(template, 'secret')).toEqual({
      kind: 'secret',
      name: '',
    });
  });

  test('shows response bodies from JSON, base64 data or the preview', () => {
    expect(bodyText({}, { a: 1 })).toBe('{\n  "a": 1\n}');
    expect(
      bodyText(
        { data: Buffer.from('plain é').toString('base64'), preview: 'p' },
        undefined,
      ),
    ).toBe('plain é');
    expect(
      bodyText({ data: '[REDACTED]', preview: '[REDACTED]' }, undefined),
    ).toBe('[REDACTED]');
    expect(bodyText({ data: '%%%', preview: 'fallback' }, undefined)).toBe(
      'fallback',
    );
    expect(bodyText(null, undefined)).toBe('');
    expect(bodyText({}, undefined)).toBe('');
  });
});
