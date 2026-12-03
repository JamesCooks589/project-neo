import type {
  JsonValue,
  Predicate,
  RequestDefinition,
  ValueSpec,
  WorkflowNode,
} from '@project-neo/workflow-core';

const operators: Record<string, string> = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: 'contains',
};

function short(text: string, max = 48) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** A compact, human-readable form of a value reference. */
export function describeValue(spec: ValueSpec): string {
  switch (spec.kind) {
    case 'literal':
      return short(JSON.stringify(spec.value), 32);
    case 'workflowInput':
      return 'input.' + spec.name;
    case 'requestInput':
      return 'request.' + spec.name;
    case 'environment':
      return 'env.' + spec.name;
    case 'secret':
      return 'secret.' + spec.name;
    case 'stepOutput':
      return spec.nodeId + spec.path;
    case 'loopContext':
      return 'loop' + spec.path;
    case 'bodyResult':
      return 'result' + spec.path;
    case 'object':
      return '{…}';
    case 'array':
      return '[…]';
  }
}

export function describePredicate(predicate: Predicate): string {
  switch (predicate.op) {
    case 'exists':
      return describeValue(predicate.value) + ' exists';
    case 'not':
      return 'not (' + describePredicate(predicate.arg) + ')';
    case 'and':
    case 'or':
      return predicate.args
        .map((arg) => describePredicate(arg))
        .join(' ' + predicate.op + ' ');
    default:
      return (
        describeValue(predicate.left) +
        ' ' +
        operators[predicate.op] +
        ' ' +
        describeValue(predicate.right)
      );
  }
}

export const nodeKindLabels: Record<WorkflowNode['type'], string> = {
  request: 'Request',
  condition: 'Condition',
  assert: 'Assert',
  repeat: 'Repeat',
  end: 'End',
  return: 'Return',
};

/** One line under a node's title on the board. */
export function describeNode(
  node: WorkflowNode,
  request?: RequestDefinition,
): string {
  switch (node.type) {
    case 'request':
      return request === undefined
        ? 'Missing request ' + node.requestRef.id
        : request.method + ' ' + request.url.path;
    case 'condition':
    case 'assert':
      return short(describePredicate(node.predicate), 60);
    case 'repeat':
      return (
        'Up to ' +
        node.maxIterations +
        '× · every ' +
        node.intervalMs +
        ' ms · until ' +
        short(describePredicate(node.until), 40)
      );
    case 'end':
      return node.outcome === 'passed' ? 'Run passes' : 'Run fails';
    case 'return':
      return 'Returns ' + describeValue(node.value);
  }
}

/** A short summary of an engine event payload for the event log. */
export function describePayload(payload: JsonValue): string {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
    return short(JSON.stringify(payload), 80);
  const parts: string[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'evidence') continue;
    parts.push(key + ' ' + (typeof value === 'object' ? '…' : String(value)));
  }
  return short(parts.join(' · '), 80);
}
