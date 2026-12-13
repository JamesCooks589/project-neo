import type {
  InputDeclaration,
  JsonValue,
  RequestDefinition,
  ValidationIssue,
  ValueSpec,
  Workflow,
  WorkflowGraph,
} from '@project-neo/workflow-core';
import { uniqueId } from './edit';

export const methods: RequestDefinition['method'][] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'TRACE',
];

export const inputTypes: InputDeclaration['type'][] = [
  'string',
  'number',
  'boolean',
  'array',
  'object',
];

const identifier = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** A new GET request against the environment's baseUrl. */
export function newRequest(
  name: string,
  takenIds: Iterable<string>,
): RequestDefinition {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'request';
  const taken = new Set(takenIds);
  const base = 'req_' + slug;
  return {
    id: taken.has(base) ? uniqueId(taken, base) : base,
    revision: 1,
    name: name.trim(),
    method: 'GET',
    inputs: {},
    url: { base: { kind: 'environment', name: 'baseUrl' }, path: '/' },
    headers: [],
    query: [],
    timeoutMs: 30_000,
  };
}

/** Input names used as {placeholders} in a path. */
export function pathPlaceholders(path: string): string[] {
  return [...path.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1]!);
}

/**
 * Sets the path and declares a required string input for each new, valid
 * placeholder, so typing /jobs/{jobId} is enough. Inputs are never removed
 * here, since bindings in workflows may still use them.
 */
export function withPath(
  request: RequestDefinition,
  path: string,
): RequestDefinition {
  const inputs = { ...request.inputs };
  for (const name of pathPlaceholders(path))
    if (identifier.test(name) && !Object.hasOwn(inputs, name))
      inputs[name] = { type: 'string', required: true };
  return { ...request, url: { ...request.url, path }, inputs };
}

/** Renames an input, keeping its position and declaration. */
export function renameInput<
  T extends { inputs: Record<string, InputDeclaration> },
>(request: T, from: string, to: string): T {
  if (from === to || Object.hasOwn(request.inputs, to)) return request;
  return {
    ...request,
    inputs: Object.fromEntries(
      Object.entries(request.inputs).map(([name, declaration]) => [
        name === from ? to : name,
        declaration,
      ]),
    ),
  };
}

/** A name for a new input that the request does not use yet. */
export function newInputName(request: {
  inputs: Record<string, InputDeclaration>;
}) {
  const taken = new Set(Object.keys(request.inputs));
  return taken.has('input') ? uniqueId(taken, 'input') : 'input';
}

function usesRequest(graph: WorkflowGraph, id: string): boolean {
  return graph.nodes.some(
    (node) =>
      (node.type === 'request' && node.requestRef.id === id) ||
      (node.type === 'repeat' && usesRequest(node.body, id)),
  );
}

/** Workflows with a step that uses the request, including in repeat bodies. */
export function usedBy(workflows: Workflow[], requestId: string): Workflow[] {
  return workflows.filter((workflow) => usesRequest(workflow, requestId));
}

const sample: Record<InputDeclaration['type'], JsonValue> = {
  string: '',
  number: 0,
  boolean: false,
  array: [],
  object: {},
};

/** Starting values for trying a request: defaults, else an empty value. */
export function sampleInputs(
  request: RequestDefinition,
): Record<string, JsonValue> {
  return Object.fromEntries(
    Object.entries(request.inputs).map(([name, declaration]) => [
      name,
      declaration.default ?? sample[declaration.type],
    ]),
  );
}

/** Issues at or below a field, such as ['headers', 0]. */
export function issuesAt(
  issues: ValidationIssue[],
  path: (string | number)[],
): ValidationIssue[] {
  return issues.filter((issue) =>
    path.every((part, index) => issue.path[index] === part),
  );
}

/**
 * The simple ways to give a value in a form: fixed text, or a named
 * environment value, secret or request input. Anything else, including
 * literals that are not strings, is edited as a JSON template.
 */
export type SimpleValue =
  | { kind: 'text'; text: string }
  | { kind: 'environment' | 'secret' | 'requestInput'; name: string }
  | { kind: 'template' };

/**
 * Whether a value looks like a value spec at all. A JSON template being typed
 * can be anything (null, a number, an array) until validation rejects it.
 */
export function isValueSpec(value: unknown): value is ValueSpec {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

export function simpleValue(spec: ValueSpec): SimpleValue {
  if (!isValueSpec(spec)) return { kind: 'template' };
  if (spec.kind === 'literal' && typeof spec.value === 'string')
    return { kind: 'text', text: spec.value };
  if (
    spec.kind === 'environment' ||
    spec.kind === 'secret' ||
    spec.kind === 'requestInput'
  )
    return {
      kind: spec.kind,
      name: typeof spec.name === 'string' ? spec.name : '',
    };
  return { kind: 'template' };
}

/** Converts a value to another simple kind, keeping its text where it can. */
export function convertValue(
  spec: ValueSpec,
  kind: SimpleValue['kind'],
): ValueSpec {
  const current = simpleValue(spec);
  const text =
    current.kind === 'text'
      ? current.text
      : current.kind === 'template'
        ? ''
        : typeof current.name === 'string'
          ? current.name
          : '';
  switch (kind) {
    case 'text':
      return { kind: 'literal', value: text };
    case 'template':
      return spec;
    default:
      return { kind, name: text };
  }
}

/** The text of a response body, from its JSON or its base64 data. */
export function bodyText(body: unknown, json: unknown): string {
  if (json !== undefined) return JSON.stringify(json, null, 2);
  if (body === null || typeof body !== 'object') return '';
  const { data, preview } = body as { data?: unknown; preview?: unknown };
  if (typeof data === 'string' && data !== '[REDACTED]') {
    try {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch {
      // Fall back to the preview below.
    }
  }
  return typeof preview === 'string' ? preview : '';
}
