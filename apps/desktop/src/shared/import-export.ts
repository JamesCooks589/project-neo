import type {
  BundleReference,
  RequestDefinition,
  ValueSpec,
  WorkflowBundle,
  WorkflowGraph,
  WorkflowNode,
} from '@project-neo/workflow-core';

/** Where a reference is used, in words: "request "Create job" → bearer token". */
export interface ReferenceUse {
  owner: string;
  field: string;
}

/** The secrets or environment values a bundle needs, each with its uses. */
export interface NeededName {
  name: string;
  uses: ReferenceUse[];
}

function findNode(
  graph: WorkflowGraph,
  id: string,
): { node: WorkflowNode; inLoop: boolean } | undefined {
  for (const node of graph.nodes) {
    if (node.id === id) return { node, inLoop: false };
    if (node.type === 'repeat') {
      const inner = findNode(node.body, id);
      if (inner !== undefined) return { node: inner.node, inLoop: true };
    }
  }
  return undefined;
}

function requestField(
  request: RequestDefinition,
  path: BundleReference['path'],
) {
  const [first, second] = path;
  switch (first) {
    case 'url':
      return 'base URL';
    case 'headers':
    case 'query': {
      const list = first === 'headers' ? request.headers : request.query;
      const name = typeof second === 'number' ? list[second]?.name : undefined;
      const kind = first === 'headers' ? 'header' : 'query parameter';
      return name === undefined ? kind : kind + ' "' + name + '"';
    }
    case 'body':
      return 'body';
    case 'auth':
      if (request.auth?.kind === 'bearer') return 'bearer token';
      if (request.auth?.kind === 'basic')
        return second === 'username'
          ? 'username (basic auth)'
          : 'password (basic auth)';
      if (request.auth?.kind === 'apiKey')
        return 'API key "' + request.auth.name + '"';
      return 'authentication';
    case 'inputs':
      return 'default for input "' + String(second) + '"';
    default:
      return path.join('.');
  }
}

function nodeField(path: BundleReference['path']) {
  const [first, second] = path;
  switch (first) {
    case 'bindings':
      return 'input "' + String(second) + '"';
    case 'predicate':
      return 'condition';
    case 'until':
      return 'loop condition';
    case 'value':
      return 'returned value';
    default:
      return path.join('.');
  }
}

/** Describes where in the bundle a reference is used. */
export function describeUse(
  reference: BundleReference,
  bundle: WorkflowBundle,
): ReferenceUse {
  if (reference.requestId !== undefined) {
    const request = bundle.requests.find(
      (item) => item.id === reference.requestId,
    );
    return request === undefined
      ? { owner: 'request ' + reference.requestId, field: '' }
      : {
          owner: 'request "' + request.name + '"',
          field: requestField(request, reference.path),
        };
  }
  const found =
    reference.nodeId === undefined
      ? undefined
      : findNode(bundle.workflow, reference.nodeId);
  return {
    owner:
      found === undefined
        ? 'step ' + String(reference.nodeId)
        : 'step "' +
          (found.node.name ?? found.node.id) +
          '"' +
          (found.inLoop ? ' (in a loop)' : ''),
    field: nodeField(reference.path),
  };
}

/** Groups references by kind and name, sorted by name. */
export function neededNames(
  references: BundleReference[],
  bundle: WorkflowBundle,
): { secrets: NeededName[]; environment: NeededName[] } {
  const group = (kind: BundleReference['kind']) => {
    const byName = new Map<string, ReferenceUse[]>();
    for (const reference of references) {
      if (reference.kind !== kind) continue;
      const uses = byName.get(reference.name) ?? [];
      const use = describeUse(reference, bundle);
      if (
        !uses.some(
          (item) => item.owner === use.owner && item.field === use.field,
        )
      )
        uses.push(use);
      byName.set(reference.name, uses);
    }
    return [...byName.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, uses]) => ({ name, uses }));
  };
  return { secrets: group('secret'), environment: group('environment') };
}

/** A file name for an exported workflow, from its name. */
export function exportFileName(name: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'workflow';
  return slug + '.neo.json';
}

const sensitive =
  /authorization|token|secret|password|passwd|api[-_]?key|cookie/i;

function typedText(value: ValueSpec | undefined): boolean {
  return (
    value?.kind === 'literal' &&
    typeof value.value === 'string' &&
    value.value.trim() !== ''
  );
}

/**
 * Credentials typed in as fixed text rather than taken from a secret. They
 * would be written into an exported file, so exporting warns about them.
 */
export function typedCredentials(bundle: WorkflowBundle): ReferenceUse[] {
  const found: ReferenceUse[] = [];
  for (const request of bundle.requests) {
    const owner = 'request "' + request.name + '"';
    const auth = request.auth;
    if (auth?.kind === 'bearer' && typedText(auth.token))
      found.push({ owner, field: 'bearer token' });
    if (auth?.kind === 'basic' && typedText(auth.password))
      found.push({ owner, field: 'password (basic auth)' });
    if (auth?.kind === 'apiKey' && typedText(auth.value))
      found.push({ owner, field: 'API key "' + auth.name + '"' });
    for (const [list, kind] of [
      [request.headers, 'header'],
      [request.query, 'query parameter'],
    ] as const)
      for (const parameter of list)
        if (sensitive.test(parameter.name) && typedText(parameter.value))
          found.push({ owner, field: kind + ' "' + parameter.name + '"' });
  }
  return found;
}
