import { describe, expect, test } from '@jest/globals';
import {
  outputPorts as coreOutputPorts,
  validateWorkflowBundle,
  type Workflow,
} from '@project-neo/workflow-core';
import {
  addableTypes,
  addNode,
  canConnect,
  canRemove,
  connect,
  connectionTargets,
  defaultPlace,
  disconnect,
  findNode,
  insertNode,
  newWorkflow,
  outputPorts,
  removeNode,
  setEntry,
  typesAt,
  updateNode,
} from '../src/shared/edit';
import { example } from './helpers';

const bundle = example();
const workflow = bundle.workflow;
const requests = bundle.requests;

function valid(next: Workflow) {
  return validateWorkflowBundle({ ...bundle, workflow: next });
}

describe('editing steps', () => {
  test('mirrors the engine’s output ports', () => {
    expect(outputPorts).toEqual(coreOutputPorts);
  });

  test('finds steps in the main flow and inside repeat bodies', () => {
    expect(findNode(workflow, 'create_job')?.ownerId).toBeUndefined();
    expect(findNode(workflow, 'poll_request')?.ownerId).toBe('wait_for_job');
    expect(findNode(workflow, 'missing')).toBeUndefined();
  });

  test('offers only step types that are valid where they are added', () => {
    expect(addableTypes(undefined)).toContain('end');
    expect(addableTypes(undefined)).not.toContain('return');
    expect(addableTypes('wait_for_job')).toContain('return');
    expect(addableTypes('wait_for_job')).not.toContain('repeat');
    expect(addableTypes('wait_for_job')).not.toContain('end');
  });

  test('adds a step after another and connects its free output', () => {
    const start = newWorkflow('Smoke', []);
    const condition = addNode(start, 'condition', requests, 'passed');
    // An end step has no outputs, so nothing is connected.
    expect(condition?.workflow.edges).toEqual([]);

    const added = addNode(condition!.workflow, 'end', requests, 'condition_1')!;
    expect(added.nodeId).toBe('end_1');
    expect(added.workflow.edges).toEqual([
      { from: 'condition_1', port: 'true', to: 'end_1' },
    ]);
    const second = addNode(added.workflow, 'end', requests, 'condition_1')!;
    expect(second.workflow.edges.at(-1)).toEqual({
      from: 'condition_1',
      port: 'false',
      to: 'end_2',
    });
    // The original is never changed.
    expect(start.nodes).toHaveLength(1);
  });

  test('adds steps inside a repeat body next to the selected body step', () => {
    const added = addNode(workflow, 'assert', requests, 'poll_status_ok');
    const found = findNode(added!.workflow, added!.nodeId);
    expect(found?.ownerId).toBe('wait_for_job');
    expect(addNode(workflow, 'end', requests, 'poll_request')).toBeUndefined();
    expect(addNode(workflow, 'end', requests, 'missing')).toBeUndefined();
  });

  test('puts a step at the start, after an output and along a connection', () => {
    const empty = newWorkflow('Smoke', []);
    const start = { startOf: undefined };
    // An end step ahead of the rest would cut it off.
    expect(typesAt(empty, start)).not.toContain('end');
    expect(insertNode(empty, 'end', start)).toBeUndefined();

    const first = insertNode(empty, 'request', start, requests[0])!;
    expect(first.workflow.entryNodeId).toBe(first.nodeId);
    expect(first.workflow.edges).toEqual([
      { from: first.nodeId, port: 'response', to: 'passed' },
    ]);
    expect(findNode(first.workflow, first.nodeId)?.node).toMatchObject({
      name: requests[0]!.name,
      requestRef: { id: requests[0]!.id },
    });

    const between = { from: first.nodeId, port: 'response' };
    const check = insertNode(first.workflow, 'condition', between)!;
    expect(check.workflow.edges).toEqual([
      { from: first.nodeId, port: 'response', to: 'condition_1' },
      { from: 'condition_1', port: 'true', to: 'passed' },
    ]);
    const open = { from: 'condition_1', port: 'false' };
    expect(typesAt(check.workflow, open)).toContain('end');
    const done = insertNode(check.workflow, 'end', open)!;
    expect(done.workflow.edges.at(-1)).toEqual({ ...open, to: 'end_1' });
    expect(empty.nodes).toHaveLength(1);

    // Inside a repeat, at its start.
    const inner = insertNode(workflow, 'assert', { startOf: 'wait_for_job' })!;
    const found = findNode(inner.workflow, inner.nodeId)!;
    expect(found.ownerId).toBe('wait_for_job');
    expect(found.graph.entryNodeId).toBe(inner.nodeId);
    expect(valid(inner.workflow).ok).toBe(true);

    for (const place of [
      { from: 'gone', port: 'true' },
      { from: 'create_job', port: 'true' },
      { startOf: 'create_job' },
    ])
      expect(insertNode(workflow, 'assert', place)).toBeUndefined();
  });

  test('finds somewhere sensible to add a step without being told', () => {
    const at = (id?: string) => defaultPlace(workflow, id);
    expect(at()).toEqual({ startOf: undefined });
    expect(at('create_job')).toEqual({ from: 'create_job', port: 'response' });
    // Nothing can follow an end step, so ahead of it.
    expect(at('passed')).toEqual({ from: 'result_valid', port: 'pass' });
    expect(defaultPlace(newWorkflow('New', []), 'passed')).toEqual({
      startOf: undefined,
    });
    const loose = disconnect(workflow, 'job_accepted', 'false')!;
    expect(defaultPlace(loose, undefined)).toEqual({
      from: 'job_accepted',
      port: 'false',
    });
  });

  test('new steps get placeholder settings and unique IDs', () => {
    let draft = workflow;
    const ids: string[] = [];
    for (const type of ['request', 'repeat', 'repeat', 'end'] as const) {
      const added = addNode(draft, type, requests)!;
      draft = added.workflow;
      ids.push(added.nodeId);
    }
    expect(ids).toEqual(['request_1', 'repeat_1', 'repeat_2', 'end_1']);
    const request = findNode(draft, 'request_1')?.node;
    expect(request).toMatchObject({ requestRef: { id: requests[0]!.id } });
    const repeat = findNode(draft, 'repeat_2')?.node;
    expect(repeat?.type === 'repeat' && repeat.body.entryNodeId).toBe(
      'return_2',
    );
    // Placeholders are structurally valid; only graph problems remain.
    const result = valid(draft);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(
        result.errors.filter((issue) => issue.code === 'SCHEMA_ERROR'),
      ).toEqual([]);

    expect(
      addNode(newWorkflow('x', []), 'request', [])!.workflow.nodes[1],
    ).toMatchObject({ requestRef: { id: 'request' } });
    expect(addNode(newWorkflow('x', []), 'return', requests)).toBeUndefined();
  });

  test('removes a step with its connections and moves the start on', () => {
    const removed = removeNode(workflow, 'create_job')!;
    expect(findNode(removed, 'create_job')).toBeUndefined();
    expect(removed.entryNodeId).toBe('job_accepted');
    expect(
      removed.edges.some(
        (edge) => edge.from === 'create_job' || edge.to === 'create_job',
      ),
    ).toBe(false);

    const body = removeNode(workflow, 'return_poll')!;
    const repeat = findNode(body, 'wait_for_job')!.node;
    expect(repeat.type === 'repeat' && repeat.body.nodes).toHaveLength(2);

    // A start step with no outputs hands over to the first remaining step.
    const ends = addNode(newWorkflow('x', []), 'end', requests)!.workflow;
    expect(removeNode(ends, 'passed')?.entryNodeId).toBe('end_1');

    const single = newWorkflow('Only', []);
    expect(canRemove(single, 'passed')).toBe(false);
    expect(removeNode(single, 'passed')).toBeUndefined();
    expect(canRemove(workflow, 'missing')).toBe(false);
  });

  test('connects outputs within one graph, replacing the old destination', () => {
    const moved = connect(workflow, 'job_accepted', 'false', 'passed')!;
    expect(
      moved.edges.filter(
        (edge) => edge.from === 'job_accepted' && edge.port === 'false',
      ),
    ).toEqual([{ from: 'job_accepted', port: 'false', to: 'passed' }]);

    expect(canConnect(workflow, 'job_accepted', 'maybe', 'passed')).toBe(false);
    expect(canConnect(workflow, 'job_accepted', 'true', 'job_accepted')).toBe(
      false,
    );
    // Across graphs, or back to an earlier step, is refused.
    expect(canConnect(workflow, 'job_accepted', 'true', 'poll_request')).toBe(
      false,
    );
    expect(
      canConnect(workflow, 'download_result', 'response', 'create_job'),
    ).toBe(false);
    expect(canConnect(workflow, 'missing', 'true', 'passed')).toBe(false);
    expect(connect(workflow, 'passed', 'next', 'failed')).toBeUndefined();

    const targets = connectionTargets(workflow, 'poll_request', 'response');
    expect(targets.map((node) => node.id)).toEqual([
      'poll_status_ok',
      'return_poll',
    ]);
    expect(connectionTargets(workflow, 'missing', 'true')).toEqual([]);
  });

  test('disconnects an output', () => {
    const cut = disconnect(workflow, 'create_job', 'response')!;
    expect(cut.edges.some((edge) => edge.from === 'create_job')).toBe(false);
    expect(disconnect(cut, 'create_job', 'response')).toBeUndefined();
  });

  test('sets the start step of the step’s own graph', () => {
    const body = setEntry(workflow, 'poll_status_ok')!;
    const repeat = findNode(body, 'wait_for_job')!.node;
    expect(repeat.type === 'repeat' && repeat.body.entryNodeId).toBe(
      'poll_status_ok',
    );
    expect(body.entryNodeId).toBe(workflow.entryNodeId);
    expect(setEntry(workflow, workflow.entryNodeId)).toBeUndefined();
  });

  test('updates settings but keeps the type and a repeat’s body', () => {
    const repeat = findNode(workflow, 'wait_for_job')!.node;
    if (repeat.type !== 'repeat') throw new Error('Expected a repeat.');
    const updated = updateNode(workflow, {
      ...repeat,
      maxIterations: 9,
      body: { entryNodeId: 'x', nodes: [], edges: [] },
    })!;
    const after = findNode(updated, 'wait_for_job')!.node;
    expect(after).toMatchObject({ maxIterations: 9 });
    expect(after.type === 'repeat' && after.body).toEqual(repeat.body);

    expect(
      updateNode(workflow, {
        id: 'wait_for_job',
        type: 'end',
        outcome: 'passed',
      }),
    ).toBeUndefined();
    expect(
      updateNode(workflow, { id: 'missing', type: 'end', outcome: 'passed' }),
    ).toBeUndefined();
    const renamed = updateNode(workflow, {
      id: 'passed',
      type: 'end',
      outcome: 'passed',
      name: 'All good',
    })!;
    expect(findNode(renamed, 'passed')?.node.name).toBe('All good');
  });

  test('creates a valid, runnable starter workflow with a unique ID', () => {
    const created = newWorkflow('  Order checkout: happy path ', []);
    expect(created.id).toBe('wf_order_checkout_happy_path');
    expect(created.name).toBe('Order checkout: happy path');
    expect(
      validateWorkflowBundle({
        bundleVersion: 1,
        requests: [],
        workflow: created,
      }).ok,
    ).toBe(true);
    expect(newWorkflow('Smoke', ['wf_smoke']).id).toBe('wf_smoke_1');
    expect(newWorkflow('!!!', []).id).toBe('wf_workflow');
  });
});
