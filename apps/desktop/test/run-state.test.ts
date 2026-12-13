import { describe, expect, test } from '@jest/globals';
import type { RunEvent } from '@project-neo/workflow-core';
import { edgeId } from '../src/shared/layout';
import {
  applyEvent,
  emptyRunView,
  stepRuns,
  viewFromRecord,
} from '../src/shared/run-state';
import { report } from './helpers';

let sequence = 0;
function event(type: string, extra: Partial<RunEvent> = {}): RunEvent {
  sequence += 1;
  return {
    runId: 'run_1',
    sequence,
    timestamp: '2026-11-30T00:00:00.000Z',
    type,
    payload: {},
    ...extra,
  };
}

describe('run view', () => {
  test('lists every time a step ran, in order', () => {
    sequence = 0;
    const at = (time: string) => '2026-11-30T00:00:0' + time + '.000Z';
    const step = (
      nodeId: string,
      invocationId: string,
      iteration?: number,
    ) => ({
      nodeId,
      invocationId,
      ...(iteration === undefined ? {} : { iteration }),
    });
    let view = emptyRunView('run_1');
    for (const item of [
      event('node.started', { ...step('loop', '1'), timestamp: at('0') }),
      event('node.started', { ...step('poll', '2', 1), timestamp: at('1') }),
      event('node.completed', {
        ...step('poll', '2', 1),
        timestamp: at('2'),
        payload: { port: 'response' },
      }),
      event('node.started', { ...step('poll', '3', 2), timestamp: at('3') }),
    ])
      view = applyEvent(view, item);
    expect(stepRuns(view)).toEqual([
      {
        invocationId: '1',
        nodeId: 'loop',
        status: 'running',
        startedAt: at('0'),
      },
      {
        invocationId: '2',
        nodeId: 'poll',
        iteration: 1,
        status: 'completed',
        startedAt: at('1'),
        finishedAt: at('2'),
        port: 'response',
      },
      {
        invocationId: '3',
        nodeId: 'poll',
        iteration: 2,
        status: 'running',
        startedAt: at('3'),
      },
    ]);
  });

  test('tracks node status, repeat counts, iterations and taken edges', () => {
    sequence = 0;
    const events = [
      event('run.started'),
      event('node.started', { nodeId: 'create' }),
      event('node.completed', { nodeId: 'create' }),
      event('edge.selected', {
        nodeId: 'create',
        payload: { port: 'response', to: 'loop' },
      }),
      event('node.started', { nodeId: 'loop' }),
      event('iteration.started', {
        nodeId: 'loop',
        payload: { iteration: 1, maxIterations: 5 },
      }),
      event('node.started', { nodeId: 'poll' }),
      event('node.completed', { nodeId: 'poll' }),
      event('iteration.started', {
        nodeId: 'loop',
        payload: { iteration: 2, maxIterations: 5 },
      }),
      event('node.started', { nodeId: 'poll' }),
      event('node.errored', { nodeId: 'poll' }),
      event('node.errored', { nodeId: 'loop' }),
      event('run.finished', { payload: { status: 'errored' } }),
    ];
    let view = emptyRunView('run_1');
    for (const item of events) view = applyEvent(view, item);

    expect(view.status).toBe('errored');
    expect(view.nodes['create']).toEqual({
      status: 'completed',
      invocations: 1,
    });
    expect(view.nodes['poll']).toEqual({ status: 'errored', invocations: 2 });
    expect(view.nodes['loop']).toEqual({
      status: 'errored',
      invocations: 1,
      iteration: 2,
      maxIterations: 5,
    });
    expect(view.takenEdges).toEqual([edgeId('create', 'response', 'loop')]);
    expect(view.events).toHaveLength(events.length);
  });

  test('ignores other runs, replays and malformed payloads without mutating', () => {
    sequence = 0;
    const start = applyEvent(
      emptyRunView('run_1'),
      event('node.started', { nodeId: 'a' }),
    );
    const frozen = JSON.stringify(start);
    expect(
      applyEvent(start, {
        ...event('node.completed', { nodeId: 'a' }),
        runId: 'other',
      }),
    ).toBe(start);
    expect(applyEvent(start, { ...start.events[0]! })).toBe(start);

    const odd = [
      event('edge.selected', { nodeId: 'a', payload: { port: 1 } }),
      event('edge.selected', { nodeId: 'a', payload: [] }),
      event('iteration.started', { nodeId: 'a', payload: null }),
      event('run.finished', { payload: { status: 7 } }),
      event('response.received', { nodeId: 'a' }),
    ];
    let view = start;
    for (const item of odd) view = applyEvent(view, item);
    expect(view.takenEdges).toEqual([]);
    expect(view.status).toBe('running');
    expect(view.nodes['a']).toEqual({ status: 'running', invocations: 1 });
    expect(JSON.stringify(start)).toBe(frozen);

    const twice = applyEvent(
      applyEvent(
        view,
        event('edge.selected', {
          nodeId: 'a',
          payload: { port: 'p', to: 'b' },
        }),
      ),
      event('edge.selected', { nodeId: 'a', payload: { port: 'p', to: 'b' } }),
    );
    expect(twice.takenEdges).toEqual([edgeId('a', 'p', 'b')]);
  });

  test('rebuilds a stored run, marking skipped nodes and using its final status', () => {
    sequence = 0;
    const view = viewFromRecord({
      runId: 'run_1',
      workflowId: 'wf',
      workflowRevision: 1,
      status: 'interrupted',
      startedAt: '2026-11-30T00:00:00.000Z',
      report: report(
        [
          event('node.started', { nodeId: 'a' }),
          event('node.completed', { nodeId: 'a' }),
        ],
        { skippedNodeIds: ['a', 'b'] },
      ),
    });
    expect(view.status).toBe('interrupted');
    expect(view.nodes['a']?.status).toBe('completed');
    expect(view.nodes['b']).toEqual({ status: 'skipped', invocations: 0 });

    const empty = viewFromRecord({
      runId: 'run_2',
      workflowId: 'wf',
      workflowRevision: 1,
      status: 'interrupted',
      startedAt: '2026-11-30T00:00:00.000Z',
    });
    expect(empty).toEqual({ ...emptyRunView('run_2'), status: 'interrupted' });
  });
});
