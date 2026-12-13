import type { Environment } from '@project-neo/app-service';
import {
  bundleReferences,
  type RequestDefinition,
  type Workflow,
} from '@project-neo/workflow-core';

/** What a workflow names that its environment does not have. */
export interface Missing {
  secrets: string[];
  values: string[];
}

/**
 * What must be added before a workflow can run. Some of it may only matter on
 * a path that is not taken, but finding out halfway through is worse.
 */
export function missingIn(
  workflow: Workflow,
  requests: RequestDefinition[],
  environment: Environment | undefined,
  secretNames: string[],
): Missing {
  const used = new Set<string>();
  const visit = (nodes: Workflow['nodes']) => {
    for (const node of nodes)
      if (node.type === 'request') used.add(node.requestRef.id);
      else if (node.type === 'repeat') visit(node.body.nodes);
  };
  visit(workflow.nodes);
  const references = bundleReferences({
    bundleVersion: 1,
    requests: requests.filter((item) => used.has(item.id)),
    workflow,
  });
  const names = (kind: 'secret' | 'environment') =>
    references.filter((item) => item.kind === kind).map((item) => item.name);
  const without = (wanted: string[], has: (name: string) => boolean) =>
    [...new Set(wanted)].filter((name) => !has(name));
  return {
    secrets: without(names('secret'), (name) => secretNames.includes(name)),
    values: without(
      [...workflow.environmentRequirements, ...names('environment')],
      (name) =>
        environment !== undefined && Object.hasOwn(environment.values, name),
    ),
  };
}

/** Such as "Local needs the secret token before this can run". */
export function describeMissing(
  { secrets, values }: Missing,
  environment: string | undefined,
): string | undefined {
  const part = (names: string[], one: string, many: string) =>
    names.length === 0
      ? []
      : ['the ' + (names.length === 1 ? one : many) + ' ' + names.join(', ')];
  const parts = [
    ...part(secrets, 'secret', 'secrets'),
    ...part(values, 'value', 'values'),
  ];
  if (parts.length === 0) return undefined;
  return environment === undefined
    ? 'Needs an environment with ' + parts.join(' and ')
    : environment + ' needs ' + parts.join(' and ') + ' before this can run';
}
