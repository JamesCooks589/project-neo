import type { Environment } from '@project-neo/app-service';
import type {
  JsonValue,
  RequestDefinition,
  Workflow,
} from '@project-neo/workflow-core';
import { uniqueId } from './edit';

/** A new, empty environment with an ID made from its name. */
export function newEnvironment(
  name: string,
  takenIds: Iterable<string>,
): Environment {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'environment';
  // IDs must start with a letter or underscore, so "2026 Staging" works.
  const base = /^[a-z_]/.test(slug) ? slug : 'env_' + slug;
  const taken = new Set(takenIds);
  return {
    id: taken.has(base) ? uniqueId(taken, base) : base,
    revision: 1,
    name: name.trim(),
    values: { baseUrl: 'https://' },
  };
}

/** Renames a value, keeping its position. Refused if the name is taken. */
export function renameValue(
  environment: Environment,
  from: string,
  to: string,
): Environment {
  if (from === to || Object.hasOwn(environment.values, to)) return environment;
  return {
    ...environment,
    values: Object.fromEntries(
      Object.entries(environment.values).map(([name, value]) => [
        name === from ? to : name,
        value,
      ]),
    ),
  };
}

/** Sets or adds a value; new names go last. */
export function setValue(
  environment: Environment,
  name: string,
  value: JsonValue,
): Environment {
  return { ...environment, values: { ...environment.values, [name]: value } };
}

export function removeValue(
  environment: Environment,
  name: string,
): Environment {
  const { [name]: _removed, ...values } = environment.values;
  return { ...environment, values };
}

/** A name for a new value that the environment does not use yet. */
export function newValueName(environment: Environment, base = 'value') {
  const taken = new Set(Object.keys(environment.values));
  return taken.has(base) ? uniqueId(taken, base) : base;
}

/** Text values are edited as text; anything else as JSON. */
export function valueText(value: JsonValue): { json: boolean; text: string } {
  return typeof value === 'string'
    ? { json: false, text: value }
    : { json: true, text: JSON.stringify(value) };
}

/** Parses JSON typed for a value, or undefined while it is not valid. */
export function parseJsonValue(text: string): JsonValue | undefined {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

/** Where environment values and secrets are referenced, by name. */
export interface References {
  environment: Map<string, string[]>;
  secret: Map<string, string[]>;
}

function add(map: Map<string, string[]>, name: string, user: string) {
  const users = map.get(name);
  if (users === undefined) map.set(name, [user]);
  else if (!users.includes(user)) users.push(user);
}

/**
 * Finds value specs that name an environment value or a secret. Literal
 * values are data, so references inside them are not counted.
 */
function visit(value: unknown, found: (kind: string, name: string) => void) {
  if (Array.isArray(value)) {
    for (const item of value) visit(item, found);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (record['kind'] === 'literal') return;
  if (
    (record['kind'] === 'environment' || record['kind'] === 'secret') &&
    typeof record['name'] === 'string'
  ) {
    found(record['kind'], record['name']);
    return;
  }
  for (const child of Object.values(record)) visit(child, found);
}

/** The names requests and workflows need from an environment, and who needs them. */
export function references(
  requests: RequestDefinition[],
  workflows: Workflow[],
): References {
  const result: References = { environment: new Map(), secret: new Map() };
  for (const request of requests)
    visit(request, (kind, name) =>
      add(
        kind === 'secret' ? result.secret : result.environment,
        name,
        request.name,
      ),
    );
  for (const workflow of workflows) {
    for (const name of workflow.environmentRequirements)
      add(result.environment, name, workflow.name);
    visit(workflow.nodes, (kind, name) =>
      add(
        kind === 'secret' ? result.secret : result.environment,
        name,
        workflow.name,
      ),
    );
  }
  return result;
}

/** Referenced names an environment does not provide, sorted. */
export function missingNames(
  referenced: Map<string, string[]>,
  provided: Iterable<string>,
): string[] {
  const have = new Set(provided);
  return [...referenced.keys()].filter((name) => !have.has(name)).sort();
}
