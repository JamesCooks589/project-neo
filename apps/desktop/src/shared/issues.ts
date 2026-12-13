import type {
  ValidationIssue,
  Workflow,
  WorkflowGraph,
} from '@project-neo/workflow-core';
import { portLabel } from './describe';
import { findNode } from './edit';

/**
 * The step an issue is about, from its nodeId or else from its bundle path
 * (workflow.nodes.2.body.nodes.0...). Issues on a connection belong to the
 * step it leaves. Returns undefined for workflow-level issues.
 */
export function issueNode(
  workflow: Workflow,
  issue: ValidationIssue,
): string | undefined {
  const path = issue.path[0] === 'workflow' ? issue.path.slice(1) : issue.path;
  let graph: WorkflowGraph = workflow;
  let found: string | undefined;
  for (let index = 0; index < path.length;) {
    const position = path[index + 1];
    if (typeof position !== 'number') break;
    if (path[index] === 'edges') {
      const from = graph.edges[position]?.from;
      if (from !== undefined && graph.nodes.some((node) => node.id === from))
        found = from;
      break;
    }
    if (path[index] !== 'nodes') break;
    const node = graph.nodes[position];
    if (node === undefined) break;
    found = node.id;
    if (path[index + 2] !== 'body' || node.type !== 'repeat') break;
    graph = node.body;
    index += 3;
  }
  if (
    issue.nodeId !== undefined &&
    findNode(workflow, issue.nodeId) !== undefined
  )
    return issue.nodeId;
  return found;
}

/**
 * Where within its step (or workflow) an issue is, such as "until.args", for
 * messages like the schema's "Invalid input" that do not say.
 */
export function issueField(issue: ValidationIssue): string {
  const path = issue.path[0] === 'workflow' ? issue.path.slice(1) : issue.path;
  let start = 0;
  for (let index = 0; index + 1 < path.length; index++)
    if (
      (path[index] === 'nodes' || path[index] === 'edges') &&
      typeof path[index + 1] === 'number'
    )
      start = index + 2;
  return path.slice(start).join('.');
}

/** The names the engine quotes in a message, such as an input's. */
function quoted(message: string) {
  return /"([^"]+)"/.exec(message)?.[1];
}

/** What to fix, in the app's words; undefined for less common issues. */
function plainText(issue: ValidationIssue): string | undefined {
  switch (issue.code) {
    case 'MISSING_CONNECTION': {
      const label = portLabel(quoted(issue.message) ?? 'response');
      return (
        'Choose what comes next' +
        (label === undefined ? '' : ' when ' + label) +
        '.'
      );
    }
    case 'MISSING_INPUT':
      return (
        'Give a value for ' + (quoted(issue.message) ?? 'each input') + '.'
      );
    case 'UNREACHABLE_NODE':
      return 'Nothing leads to this step yet.';
    case 'INVALID_TERMINAL':
      return 'This has to lead on to another step, and finally to an End step (or Return, in a repeat).';
    case 'UNKNOWN_REQUEST':
      return 'Its saved request no longer exists. Choose another.';
    case 'UNKNOWN_STEP_OUTPUT':
      return 'It uses a step that no longer exists.';
    case 'UNAVAILABLE_STEP_OUTPUT':
      return 'It uses a step that may not have run by then.';
    case 'UNDECLARED_ENVIRONMENT':
      return 'It uses an environment value that the workflow does not list yet.';
    default:
      return undefined;
  }
}

/** An issue as shown to people, saying where it is if the text does not. */
export function issueText(issue: ValidationIssue): string {
  const plain = plainText(issue);
  if (plain !== undefined) return plain;
  const field = issueField(issue);
  return issue.message + (field === '' ? '' : ' (' + field + ')');
}

export interface GroupedIssues {
  byNode: Map<string, ValidationIssue[]>;
  /** Issues about the workflow as a whole. */
  general: ValidationIssue[];
}

export function groupIssues(
  workflow: Workflow,
  issues: ValidationIssue[],
): GroupedIssues {
  const byNode = new Map<string, ValidationIssue[]>();
  const general: ValidationIssue[] = [];
  for (const issue of issues) {
    const id = issueNode(workflow, issue);
    if (id === undefined) general.push(issue);
    else byNode.set(id, [...(byNode.get(id) ?? []), issue]);
  }
  return { byNode, general };
}
