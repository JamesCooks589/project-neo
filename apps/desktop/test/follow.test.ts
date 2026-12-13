import { describe, expect, test } from '@jest/globals';
import type { RunSummary, ServiceEvent } from '@project-neo/app-service';
import { createLatest, routeRunEvent } from '../src/shared/follow';

const here = { workflowId: 'wf_a', environmentId: undefined };
const run = (runId: string, workflowId = 'wf_a'): RunSummary => ({
  runId,
  workflowId,
  workflowRevision: 1,
  status: 'running',
  startedAt: '2026-12-03T00:00:00.000Z',
});
const started = (summary: RunSummary): ServiceEvent => ({
  type: 'run.started',
  run: summary,
});
const finished = (summary: RunSummary): ServiceEvent => ({
  type: 'run.finished',
  run: { ...summary, status: 'passed' },
});

describe('latest-only loads', () => {
  test('only the newest load may apply its result', () => {
    const loads = createLatest();
    const first = loads.begin();
    expect(first()).toBe(true);
    const second = loads.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  test('a slow earlier response is discarded after a quick later one', async () => {
    const loads = createLatest();
    const applied: string[] = [];
    const load = async (name: string, ms: number) => {
      const isCurrent = loads.begin();
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (isCurrent()) applied.push(name);
    };
    await Promise.all([load('workflow A', 30), load('workflow B', 1)]);
    expect(applied).toEqual(['workflow B']);
  });

  test('separate guards do not interfere', () => {
    const workflows = createLatest();
    const runs = createLatest();
    const workflow = workflows.begin();
    runs.begin();
    expect(workflow()).toBe(true);
  });
});

describe('following runs', () => {
  test('loads the record of a run that finishes before any render', () => {
    // Both events arrive back to back, so the followed ID must come from the
    // first event, not from React state that has not re-rendered yet.
    const instant = run('run_instant');
    let followed: string | undefined = 'run_previous';
    const first = routeRunEvent(followed, here, started(instant));
    followed = first.followedRunId;
    expect(first.effect).toEqual({ kind: 'show-live', run: instant });
    const second = routeRunEvent(followed, here, finished(instant));
    expect(second.effect).toEqual({
      kind: 'load-record',
      runId: 'run_instant',
    });
  });

  test('ignores runs in another environment', () => {
    const elsewhere = { ...run('run_1'), environmentId: 'staging' };
    expect(routeRunEvent(undefined, here, started(elsewhere))).toEqual({
      followedRunId: undefined,
    });
    const staging = { workflowId: 'wf_a', environmentId: 'staging' };
    expect(
      routeRunEvent(undefined, staging, started(elsewhere)).followedRunId,
    ).toBe('run_1');
  });

  test('ignores runs of other workflows and finishes of runs not followed', () => {
    const other = run('run_other', 'wf_b');
    expect(routeRunEvent('run_1', here, started(other))).toEqual({
      followedRunId: 'run_1',
    });
    expect(routeRunEvent('run_1', here, finished(run('run_2')))).toEqual({
      followedRunId: 'run_1',
    });
    expect(
      routeRunEvent(
        undefined,
        { workflowId: undefined, environmentId: undefined },
        started(run('run_3')),
      ),
    ).toEqual({
      followedRunId: undefined,
    });
  });

  test('passes other events through unchanged', () => {
    const event: ServiceEvent = {
      type: 'definition.changed',
      kind: 'workflow',
      id: 'wf_a',
      change: 'updated',
      revision: 2,
    };
    expect(routeRunEvent('run_1', here, event)).toEqual({
      followedRunId: 'run_1',
    });
  });
});
