import type { Invocation, RunReport } from './runner';
import type {
  JsonValue,
  Predicate,
  ValueSpec,
  WorkflowBundle,
  WorkflowGraph,
  WorkflowNode,
} from './schema';

/** Names a step for people: its own name, or else its ID made readable. */
export function nodeTitle(node: { id: string; name?: string | undefined }) {
  if (node.name !== undefined) return node.name;
  // create_job becomes Create job.
  const words = node.id.replace(/[_-]+/g, ' ').trim();
  return words === '' ? node.id : words[0]!.toUpperCase() + words.slice(1);
}

function object(value: JsonValue | undefined) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

function shown(value: JsonValue | undefined) {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > 80 ? text.slice(0, 79) + '…' : text;
}

const wanted: Record<string, string> = {
  eq: 'expected ',
  neq: 'expected anything but ',
  gt: 'expected more than ',
  gte: 'expected at least ',
  lt: 'expected less than ',
  lte: 'expected at most ',
  contains: 'expected it to include ',
};

/** The comparison that made a check false: the last one it got to. */
function deciding(
  predicate: Predicate,
  evidence: JsonValue | undefined,
):
  { predicate: Predicate; evidence: { [key: string]: JsonValue } } | undefined {
  const found = object(evidence);
  if (found === undefined) return undefined;
  if (!('args' in predicate)) return { predicate, evidence: found };
  const children = Array.isArray(found['children']) ? found['children'] : [];
  const last = predicate.args[children.length - 1];
  return last === undefined ? undefined : deciding(last, children.at(-1));
}

/**
 * Says in one line why a run did not pass, naming the step and, for a check,
 * what was found. It only reads the report, so anything redacted stays so.
 */
export function describeProblem(report: RunReport): string | undefined {
  const { error } = report;
  if (error === undefined) return undefined;
  // A step inside a repeat also stops the repeat, and comes after it.
  const step = report.invocations.findLast(
    (item) => item.error?.code === error.code,
  );
  if (step === undefined) return error.message;

  const steps = new Map<string, WorkflowNode>();
  const collect = (graph: WorkflowGraph) => {
    for (const node of graph.nodes) {
      steps.set(node.id, node);
      if (node.type === 'repeat') collect(node.body);
    }
  };
  const snapshot = object(report.snapshot)?.['bundle'] as unknown as
    WorkflowBundle | undefined;
  if (snapshot !== undefined) collect(snapshot.workflow);
  const title = (id: string) => nodeTitle(steps.get(id) ?? { id });
  const why =
    error.code === 'ASSERTION_FAILED'
      ? (describeCheck(step, report.invocations, title) ?? 'was not true')
      : error.message;
  return title(step.nodeId) + ': ' + why;
}

function describeCheck(
  step: Invocation,
  invocations: Invocation[],
  title: (id: string) => string,
): string | undefined {
  const predicate = object(step.inputs)?.['predicate'] as unknown as
    Predicate | undefined;
  if (predicate === undefined) return undefined;
  const found = deciding(predicate, object(step.output)?.['evidence']);
  if (found === undefined) return undefined;
  const check = found.predicate;
  if ('args' in check || check.op === 'not') return undefined;
  const value: ValueSpec = check.op === 'exists' ? check.value : check.left;

  /** The status a request step last got before this check. */
  const before = invocations.slice(0, invocations.indexOf(step));
  const status =
    value.kind === 'stepOutput'
      ? object(
          object(
            before.findLast((item) => item.nodeId === value.nodeId)?.output,
          )?.['response'],
        )?.['status']
      : undefined;
  const expectation =
    check.op === 'exists'
      ? ''
      : ', ' + wanted[check.op] + shown(found.evidence['expected']);
  if (value.kind === 'stepOutput' && value.path === '/response/status')
    return (
      title(value.nodeId) +
      ' returned ' +
      shown(found.evidence['actual']) +
      expectation
    );

  const field =
    'path' in value
      ? value.path.replace(/^\/response\/(json(\/|$))?/, '').replace(/^\//, '')
      : value.kind === 'literal'
        ? shown(value.value)
        : 'name' in value
          ? value.name
          : '';
  const of = value.kind === 'stepOutput' ? ' from ' + title(value.nodeId) : '';
  // An error status usually explains why a field is not as expected.
  const context =
    typeof status === 'number' && status >= 400
      ? ', which returned ' + status
      : '';
  return (
    (field === '' ? 'the value' : field.replaceAll('/', '.')) +
    of +
    context +
    (check.op === 'exists'
      ? (context === '' ? '' : ',') + ' was missing'
      : (context === '' ? '' : ',') +
        ' was ' +
        shown(found.evidence['actual']) +
        expectation)
  );
}
