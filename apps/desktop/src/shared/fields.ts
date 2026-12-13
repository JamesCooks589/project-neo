import type {
  InputDeclaration,
  Invocation,
  JsonValue,
  Predicate,
  RequestDefinition,
  ValueSpec,
  Workflow,
  WorkflowGraph,
  WorkflowNode,
} from '@project-neo/workflow-core';
import {
  findNode,
  insertNode,
  type NodeType,
  type StepPlace,
  updateNode,
} from './edit';

/** The parts of a JSON pointer, unescaped. */
export function pointerParts(path: string): string[] {
  return path === ''
    ? []
    : path
        .slice(1)
        .split('/')
        .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function toPointer(parts: string[]): string {
  return parts
    .map((part) => '/' + part.replace(/~/g, '~0').replace(/\//g, '~1'))
    .join('');
}

/** Written as in most languages, such as items[0].id. */
function dotted(parts: string[]): string {
  return parts
    .map((part, index) =>
      /^\d+$/.test(part) ? '[' + part + ']' : (index === 0 ? '' : '.') + part,
    )
    .join('');
}

/**
 * What a field of a step's output is called. A response's body is what people
 * look for, so its fields go by their own names; undefined is the whole output.
 */
export function fieldLabel(path: string): string | undefined {
  const parts = pointerParts(path);
  if (parts.length === 0) return undefined;
  if (parts[0] !== 'response') return dotted(parts);
  if (parts.length === 1) return 'whole response';
  if (parts[1] === 'status' && parts.length === 2) return 'status code';
  if (parts[1] === 'json')
    return parts.length === 2 ? 'response body' : dotted(parts.slice(2));
  return dotted(parts.slice(1));
}

/** The path of a field typed by hand; a response's fields are in its body. */
export function fieldPath(text: string, ofResponse: boolean): string {
  const parts = text
    .trim()
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((part) => part !== '');
  return toPointer(ofResponse ? ['response', 'json', ...parts] : parts);
}

export interface Field {
  path: string;
  label: string;
  /** What it held in the last run. */
  sample?: JsonValue;
}

const mostFields = 150;

function object(value: JsonValue | undefined) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

/** Whether an output is that of a request step, with a response in it. */
export function isResponse(output: JsonValue | undefined) {
  return object(object(output)?.['response'])?.['status'] !== undefined;
}

/**
 * The fields to choose from in an output, outermost first. Only the start of
 * a list is offered, as its items are usually alike.
 */
export function fieldsOf(output: JsonValue | undefined): Field[] {
  if (output === undefined) return [];
  const fields: Field[] = [];
  const walk = (value: JsonValue, parts: string[]) => {
    const pending: [JsonValue, string[]][] = [[value, parts]];
    while (pending.length > 0 && fields.length < mostFields) {
      const [item, at] = pending.shift()!;
      const path = toPointer(at);
      fields.push({
        path,
        label: fieldLabel(path) ?? 'everything',
        sample: item,
      });
      const children = Array.isArray(item)
        ? item
            .slice(0, 2)
            .map((child, index) => [String(index), child] as const)
        : Object.entries(object(item) ?? {});
      for (const [key, child] of children) pending.push([child, [...at, key]]);
    }
  };
  if (isResponse(output)) {
    const response = object(object(output)!['response'])!;
    walk(response['status']!, ['response', 'status']);
    if (response['json'] !== undefined)
      walk(response['json'], ['response', 'json']);
  } else walk(output, []);
  return fields;
}

/** Whether to can be reached from the start without passing through avoid. */
function reachable(graph: WorkflowGraph, to: string, avoid?: string) {
  const seen = new Set<string>(avoid === undefined ? [] : [avoid]);
  const pending = [graph.entryNodeId];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    if (id === to) return true;
    seen.add(id);
    for (const edge of graph.edges) if (edge.from === id) pending.push(edge.to);
  }
  return false;
}

/**
 * Steps whose output a step can use: those that always run before it, in its
 * own part of the flow or around its repeat. Nearest first.
 */
export function stepsBefore(
  workflow: Workflow,
  nodeId: string,
): WorkflowNode[] {
  const found = findNode(workflow, nodeId);
  if (found === undefined) return [];
  const { graph, ownerId } = found;
  const connected = reachable(graph, nodeId);
  const before = graph.nodes.filter(
    (node) =>
      node.id !== nodeId &&
      node.type !== 'end' &&
      node.type !== 'return' &&
      // While a step is not connected yet, any of the others might lead to it.
      (!connected || !reachable(graph, nodeId, node.id)),
  );
  // Of two steps that both always come first, the later one is nearer.
  const nearest = before.sort((a, b) =>
    reachable(graph, a.id, b.id) ? 1 : reachable(graph, b.id, a.id) ? -1 : 0,
  );
  return [
    ...nearest,
    ...(ownerId === undefined ? [] : stepsBefore(workflow, ownerId)),
  ];
}

/** Each step's output in a run; for a repeat's steps, in its last round. */
export function outputsOf(
  invocations: Invocation[] | undefined,
): Map<string, JsonValue> {
  const outputs = new Map<string, JsonValue>();
  for (const item of invocations ?? [])
    if (item.output !== undefined) outputs.set(item.nodeId, item.output);
  return outputs;
}

/**
 * A fixed value as typed. Numbers, true, false and null are recognised, and
 * quotes make them text; where text is expected, everything is text.
 */
export function readLiteral(
  text: string,
  expected?: InputDeclaration['type'],
): JsonValue {
  if (expected === 'string') return text;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
}

export function literalText(
  value: JsonValue,
  expected?: InputDeclaration['type'],
): string {
  if (typeof value !== 'string') return JSON.stringify(value);
  if (expected === 'string') return value;
  return readLiteral(value) === value ? value : JSON.stringify(value);
}

export type Comparison = Extract<Predicate, { left: ValueSpec }>;
export type SimpleCheck = Comparison | Extract<Predicate, { op: 'exists' }>;

export interface CheckList {
  /** Whether all of them have to be true, or any one. */
  join: 'and' | 'or';
  checks: SimpleCheck[];
}

const isSimple = (predicate: Predicate): predicate is SimpleCheck =>
  !('args' in predicate) && predicate.op !== 'not';

/** A predicate as a list of checks; undefined when it is more involved. */
export function checkList(predicate: Predicate): CheckList | undefined {
  if (isSimple(predicate)) return { join: 'and', checks: [predicate] };
  if (!('args' in predicate) || !Array.isArray(predicate.args))
    return undefined;
  const checks = predicate.args.filter(isSimple);
  return checks.length === predicate.args.length
    ? { join: predicate.op, checks }
    : undefined;
}

export function fromCheckList({ join, checks }: CheckList): Predicate {
  return checks.length === 1 ? checks[0]! : { op: join, args: checks };
}

/** A first check to change: that the nearest request worked, if there is one. */
export function suggestedCheck(
  workflow: Workflow,
  nodeId: string,
): Comparison | undefined {
  const request = stepsBefore(workflow, nodeId).find(
    (node) => node.type === 'request',
  );
  return request === undefined
    ? undefined
    : {
        op: 'lt',
        left: {
          kind: 'stepOutput',
          nodeId: request.id,
          path: '/response/status',
        },
        right: { kind: 'literal', value: 400 },
      };
}

/**
 * Adds a step. A new condition or assertion starts by checking that the
 * request before it worked, as an example of what it can do.
 */
export function addStep(
  workflow: Workflow,
  type: NodeType,
  place: StepPlace,
  request?: RequestDefinition,
): { workflow: Workflow; nodeId: string } | undefined {
  const added = insertNode(workflow, type, place, request);
  if (added === undefined) return undefined;
  const node = findNode(added.workflow, added.nodeId)!.node;
  if (node.type !== 'condition' && node.type !== 'assert') return added;
  const predicate = suggestedCheck(added.workflow, node.id);
  return {
    ...added,
    workflow:
      (predicate && updateNode(added.workflow, { ...node, predicate })) ??
      added.workflow,
  };
}

function environmentNames(value: unknown, names: Set<string>) {
  if (Array.isArray(value)) {
    for (const item of value) environmentNames(item, names);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const { kind, name } = value as { kind?: unknown; name?: unknown };
  // A literal's value is data, even if it looks like a reference.
  if (kind === 'literal') return;
  if (kind === 'environment') {
    if (typeof name === 'string' && name !== '') names.add(name);
    return;
  }
  for (const child of Object.values(value)) environmentNames(child, names);
}

/**
 * Lists every environment value the workflow and its requests use as needed,
 * which the engine asks for, so nobody has to keep that list by hand.
 */
export function withRequirements(
  workflow: Workflow,
  requests: RequestDefinition[],
): Workflow {
  const names = new Set<string>();
  const visit = (graph: WorkflowGraph) => {
    for (const node of graph.nodes) {
      environmentNames(
        node.type === 'repeat' ? { ...node, body: null } : node,
        names,
      );
      if (node.type === 'request')
        environmentNames(
          requests.find((item) => item.id === node.requestRef.id),
          names,
        );
      if (node.type === 'repeat') visit(node.body);
    }
  };
  visit(workflow);
  const listed = workflow.environmentRequirements;
  const missing = [...names].filter((name) => !listed.includes(name));
  return missing.length === 0
    ? workflow
    : { ...workflow, environmentRequirements: [...listed, ...missing] };
}
