import type {
  JsonValue,
  Predicate,
  RequestDefinition,
  ValueSpec,
  WorkflowNode,
} from '@project-neo/workflow-core';
import { fieldLabel } from './fields';

export function formatDuration(ms: number): string {
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60_000) return (ms / 1000).toFixed(1).replace('.0', '') + ' s';
  return (
    Math.floor(ms / 60_000) + ' min ' + Math.round((ms % 60_000) / 1000) + ' s'
  );
}

/** Names a step for people: its own name, or else its ID made readable. */
export function nodeTitle(node: { id: string; name?: string | undefined }) {
  return node.name ?? readableId(node.id);
}

/** create_job becomes Create job. */
function readableId(id: string) {
  const words = id.replace(/[_-]+/g, ' ').trim();
  return words === '' ? id : words[0]!.toUpperCase() + words.slice(1);
}

/** Looks a step's name up by its ID. */
export type NameStep = (id: string) => string;

/** A step, or what a round returned, and one of its fields. */
function at(source: string, path: string) {
  const field = fieldLabel(path);
  return field === undefined ? source : source + ' › ' + field;
}

const operators: Record<string, string> = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: 'includes',
};

function short(text: string, max = 48) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** A compact, human-readable form of a value reference. */
export function describeValue(
  spec: ValueSpec,
  nameOf: NameStep = readableId,
): string {
  switch (spec.kind) {
    case 'literal':
      return short(JSON.stringify(spec.value), 32);
    case 'workflowInput':
      return 'input ' + spec.name;
    case 'requestInput':
      return 'input ' + spec.name;
    case 'environment':
      return 'environment ' + spec.name;
    case 'secret':
      return 'secret ' + spec.name;
    case 'stepOutput':
      return at(nameOf(spec.nodeId), spec.path);
    case 'loopContext':
      return spec.path === '/iteration'
        ? 'round number'
        : at('round', spec.path);
    case 'bodyResult':
      return at('result', spec.path);
    case 'object':
      return '{…}';
    case 'array':
      return '[…]';
  }
}

export function describePredicate(
  predicate: Predicate,
  nameOf: NameStep = readableId,
): string {
  switch (predicate.op) {
    case 'exists':
      return describeValue(predicate.value, nameOf) + ' is there';
    case 'not':
      return 'not (' + describePredicate(predicate.arg, nameOf) + ')';
    case 'and':
    case 'or':
      return predicate.args
        .map((arg) => describePredicate(arg, nameOf))
        .join(' ' + predicate.op + ' ');
    default:
      return (
        describeValue(predicate.left, nameOf) +
        ' ' +
        operators[predicate.op] +
        ' ' +
        describeValue(predicate.right, nameOf)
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

/** What each step type is for, when choosing one to add. */
export const stepChoices: Record<
  WorkflowNode['type'],
  { label: string; hint: string }
> = {
  request: { label: 'Request', hint: 'Call one of your saved requests' },
  condition: {
    label: 'Condition',
    hint: 'Go one way or another, depending on a value',
  },
  assert: {
    label: 'Assert',
    hint: 'Check that something is true, or fail the run',
  },
  repeat: {
    label: 'Repeat',
    hint: 'Do some steps again until something is true',
  },
  end: { label: 'End', hint: 'Finish the run as passed or failed' },
  return: {
    label: 'Return',
    hint: 'Finish this round and hand back a value',
  },
};

/**
 * What an output is called on the board. A step with a single output needs no
 * name for it, as there is only one way to go.
 */
export function portLabel(port: string): string | undefined {
  switch (port) {
    case 'response':
    case 'pass':
      return undefined;
    case 'completed':
      return 'finished';
    case 'exhausted':
      return 'gave up';
    default:
      return port;
  }
}

/** Run and step statuses as people read them. */
export const statusLabels: Record<string, string> = {
  running: 'Running',
  completed: 'Done',
  passed: 'Passed',
  failed: 'Failed',
  errored: 'Error',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  skipped: 'Not reached',
};

/** One line under a node's title on the board. */
export function describeNode(
  node: WorkflowNode,
  request?: RequestDefinition,
  nameOf?: NameStep,
): string {
  switch (node.type) {
    case 'request':
      return request === undefined
        ? 'Missing request ' + node.requestRef.id
        : request.method + ' ' + request.url.path;
    case 'condition':
    case 'assert':
      return short(describePredicate(node.predicate, nameOf), 300);
    case 'repeat':
      return (
        'Until ' +
        short(describePredicate(node.until, nameOf), 300) +
        ' · up to ' +
        node.maxIterations +
        ' times, ' +
        formatDuration(node.intervalMs) +
        ' apart'
      );
    case 'end':
      return node.outcome === 'passed' ? 'Run passes' : 'Run fails';
    case 'return':
      return 'Returns ' + describeValue(node.value, nameOf);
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
