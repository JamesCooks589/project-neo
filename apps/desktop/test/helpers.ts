import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type RunReport,
  validateWorkflowBundle,
  type WorkflowBundle,
} from '@project-neo/workflow-core';

export function example(): WorkflowBundle {
  const result = validateWorkflowBundle(
    JSON.parse(
      readFileSync(
        resolve(__dirname, '../../../../examples/job-polling.bundle.json'),
        'utf8',
      ),
    ),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.value;
}

/** A minimal report, as stored for a finished run. */
export function report(
  events: RunReport['events'],
  extra: Partial<RunReport> = {},
): RunReport {
  return {
    runId: 'run_1',
    runnerVersion: 'test',
    status: 'passed',
    startedAt: '2026-11-30T00:00:00.000Z',
    finishedAt: '2026-11-30T00:00:01.000Z',
    durationMs: 1000,
    snapshot: {},
    invocations: [],
    events,
    skippedNodeIds: [],
    warnings: [],
    ...extra,
  };
}
