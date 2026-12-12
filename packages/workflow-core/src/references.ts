import type { WorkflowBundle, WorkflowGraph } from './schema';

export type ReferencePath = (string | number)[];

/**
 * One place a bundle names a secret or an environment value. Bundles never
 * carry secret values, so whoever opens one has to supply them.
 */
export interface BundleReference {
  kind: 'secret' | 'environment';
  name: string;
  /** Set when the reference is in a saved request. */
  requestId?: string;
  /** Set when the reference is in a workflow step, including loop bodies. */
  nodeId?: string;
  /** Path within the request or the step. */
  path: ReferencePath;
}

/**
 * Finds value specs naming a secret or an environment value. Literal values
 * are data, so a literal that looks like a reference is not one.
 */
function visit(
  value: unknown,
  path: ReferencePath,
  found: (
    kind: BundleReference['kind'],
    name: string,
    at: ReferencePath,
  ) => void,
) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => visit(item, [...path, index], found));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (record['kind'] === 'literal') return;
  if (
    (record['kind'] === 'secret' || record['kind'] === 'environment') &&
    typeof record['name'] === 'string'
  ) {
    found(record['kind'], record['name'], path);
    return;
  }
  for (const [key, child] of Object.entries(record))
    visit(child, [...path, key], found);
}

/** Every secret and environment reference in a bundle, in document order. */
export function bundleReferences(bundle: WorkflowBundle): BundleReference[] {
  const references: BundleReference[] = [];
  for (const request of bundle.requests) {
    const { id: _id, name: _name, ...fields } = request;
    visit(fields, [], (kind, name, path) =>
      references.push({ kind, name, requestId: request.id, path }),
    );
  }
  const graph = (owner: WorkflowGraph) => {
    for (const node of owner.nodes) {
      const {
        id: _id,
        name: _name,
        body,
        ...fields
      } = node as typeof node & {
        body?: WorkflowGraph;
      };
      visit(fields, [], (kind, name, path) =>
        references.push({ kind, name, nodeId: node.id, path }),
      );
      if (body !== undefined) graph(body);
    }
  };
  graph(bundle.workflow);
  return references;
}
