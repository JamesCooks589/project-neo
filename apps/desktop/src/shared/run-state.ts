import type { RunRecord, RunRecordStatus } from '@project-neo/app-service';
import type { RunEvent } from '@project-neo/workflow-core';
import { edgeId } from './layout';

export type NodeRunStatus =
  'running' | 'completed' | 'failed' | 'errored' | 'cancelled' | 'skipped';

export interface NodeRunState {
  status: NodeRunStatus;
  /** How many times the node has started in this run. */
  invocations: number;
  /** Repeat nodes only: the current or last iteration. */
  iteration?: number;
  maxIterations?: number;
}

/** What the board and side panel show for one run. */
export interface RunView {
  runId: string;
  status: RunRecordStatus;
  nodes: Record<string, NodeRunState>;
  /** Edges the run has followed, as edgeId values. */
  takenEdges: string[];
  events: RunEvent[];
}

export function emptyRunView(runId: string): RunView {
  return { runId, status: 'running', nodes: {}, takenEdges: [], events: [] };
}

const finishedStatuses: Record<string, NodeRunStatus> = {
  'node.completed': 'completed',
  'node.failed': 'failed',
  'node.errored': 'errored',
  'node.cancelled': 'cancelled',
};

function payloadField(event: RunEvent, name: string): unknown {
  const { payload } = event;
  return payload !== null &&
    typeof payload === 'object' &&
    !Array.isArray(payload)
    ? payload[name]
    : undefined;
}

/**
 * Folds one engine event into the view without mutating it. Events for other
 * runs and repeated sequence numbers are ignored, so replaying is safe.
 */
export function applyEvent(view: RunView, event: RunEvent): RunView {
  if (event.runId !== view.runId) return view;
  const lastSequence = view.events.at(-1)?.sequence ?? 0;
  if (event.sequence <= lastSequence) return view;
  const next: RunView = { ...view, events: [...view.events, event] };
  const id = event.nodeId;
  const current = id === undefined ? undefined : view.nodes[id];
  const update = (changes: Partial<NodeRunState>) => {
    next.nodes = {
      ...view.nodes,
      [id!]: { status: 'running', invocations: 0, ...current, ...changes },
    };
  };

  if (event.type === 'node.started' && id !== undefined)
    update({ status: 'running', invocations: (current?.invocations ?? 0) + 1 });
  else if (event.type in finishedStatuses && id !== undefined)
    update({ status: finishedStatuses[event.type]! });
  else if (event.type === 'iteration.started' && id !== undefined) {
    const iteration = payloadField(event, 'iteration');
    const maxIterations = payloadField(event, 'maxIterations');
    update({
      ...(typeof iteration === 'number' ? { iteration } : {}),
      ...(typeof maxIterations === 'number' ? { maxIterations } : {}),
    });
  } else if (event.type === 'edge.selected' && id !== undefined) {
    const port = payloadField(event, 'port');
    const to = payloadField(event, 'to');
    if (typeof port === 'string' && typeof to === 'string') {
      const taken = edgeId(id, port, to);
      if (!view.takenEdges.includes(taken))
        next.takenEdges = [...view.takenEdges, taken];
    }
  } else if (event.type === 'run.finished') {
    const status = payloadField(event, 'status');
    if (typeof status === 'string') next.status = status as RunRecordStatus;
  }
  return next;
}

/** One time a step ran, for the list of what happened in a run. */
export interface StepRun {
  invocationId: string;
  nodeId: string;
  /** Which round of a repeat it was part of. */
  iteration?: number;
  status: NodeRunStatus;
  startedAt: string;
  finishedAt?: string;
  port?: string;
}

/** Every time a step ran, in the order they started. */
export function stepRuns(view: RunView): StepRun[] {
  const runs = new Map<string, StepRun>();
  for (const event of view.events) {
    if (event.nodeId === undefined || event.invocationId === undefined)
      continue;
    if (event.type === 'node.started') {
      runs.set(event.invocationId, {
        invocationId: event.invocationId,
        nodeId: event.nodeId,
        ...(event.iteration === undefined
          ? {}
          : { iteration: event.iteration }),
        status: 'running',
        startedAt: event.timestamp,
      });
      continue;
    }
    const run = runs.get(event.invocationId);
    const status = finishedStatuses[event.type];
    if (run === undefined || status === undefined) continue;
    run.status = status;
    run.finishedAt = event.timestamp;
    const port = payloadField(event, 'port');
    if (typeof port === 'string') run.port = port;
  }
  return [...runs.values()];
}

/** Rebuilds the view of a stored run from its report. */
export function viewFromRecord(record: RunRecord): RunView {
  let view = emptyRunView(record.runId);
  for (const event of record.report?.events ?? [])
    view = applyEvent(view, event);
  const nodes = { ...view.nodes };
  for (const id of record.report?.skippedNodeIds ?? [])
    nodes[id] ??= { status: 'skipped', invocations: 0 };
  return { ...view, nodes, status: record.status };
}
