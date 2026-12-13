import { describe, expect, test } from '@jest/globals';
import type { WorkflowGraph } from '@project-neo/workflow-core';
import {
  edgeId,
  layoutWorkflow,
  nodeSize,
  noteHeight,
} from '../src/shared/layout';
import { example } from './helpers';

const end = (id: string) => ({
  id,
  type: 'end' as const,
  outcome: 'passed' as const,
});
function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

describe('board layout', () => {
  const layout = layoutWorkflow(example().workflow);
  const byId = new Map(layout.nodes.map((node) => [node.id, node]));

  test('places every node once, with each parent before its children', () => {
    const ids = layout.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(10);
    for (const [index, node] of layout.nodes.entries())
      if (node.parentId !== undefined)
        expect(ids.indexOf(node.parentId)).toBeLessThan(index);
    expect(byId.get('poll_request')?.parentId).toBe('wait_for_job');
    expect(byId.get('create_job')?.parentId).toBeUndefined();
  });

  test('flows the main graph downwards and the repeat body across', () => {
    const y = (id: string) => byId.get(id)!.y;
    expect(y('create_job')).toBeLessThan(y('job_accepted'));
    expect(y('job_accepted')).toBeLessThan(y('wait_for_job'));
    expect(y('wait_for_job')).toBeLessThan(y('download_result'));
    expect(y('download_result')).toBeLessThan(y('result_valid'));
    // failed is reachable from both the condition and the repeat.
    expect(y('failed')).toBeGreaterThan(y('wait_for_job'));
    expect(byId.get('create_job')?.direction).toBe('down');

    const x = (id: string) => byId.get(id)!.x;
    expect(x('poll_request')).toBeLessThan(x('poll_status_ok'));
    expect(x('poll_status_ok')).toBeLessThan(x('return_poll'));
    expect(byId.get('poll_request')?.direction).toBe('right');
  });

  test('sizes the repeat group around its body and keeps nodes apart', () => {
    const group = byId.get('wait_for_job')!;
    for (const child of layout.nodes.filter(
      (node) => node.parentId === group.id,
    )) {
      expect(child.x).toBeGreaterThan(0);
      expect(child.y).toBeGreaterThan(0);
      expect(child.x + child.width).toBeLessThan(group.width);
      expect(child.y + child.height).toBeLessThan(group.height);
    }
    const top = layout.nodes.filter((node) => node.parentId === undefined);
    for (const [i, a] of top.entries())
      for (const b of top.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    for (const node of top) {
      expect(node.x + node.width).toBeLessThanOrEqual(layout.width);
      expect(node.y + node.height).toBeLessThanOrEqual(layout.height);
    }
  });

  test('includes outer and body edges with stable IDs', () => {
    expect(layout.edges).toHaveLength(9);
    expect(layout.edges.map((edge) => edge.id)).toContain(
      edgeId('poll_request', 'response', 'poll_status_ok'),
    );
    expect(layout.edges.map((edge) => edge.id)).toContain(
      edgeId('job_accepted', 'false', 'failed'),
    );
  });

  test('still lays out unfinished drafts with cycles or unreachable nodes', () => {
    const graph: WorkflowGraph = {
      entryNodeId: 'a',
      nodes: [end('a'), end('b'), end('c'), end('orphan')],
      edges: [
        { from: 'a', port: 'x', to: 'b' },
        { from: 'b', port: 'x', to: 'c' },
        { from: 'c', port: 'x', to: 'b' },
        { from: 'a', port: 'x', to: 'missing' },
      ],
    };
    const draft = layoutWorkflow(graph);
    const rows = new Map(draft.nodes.map((node) => [node.id, node.y]));
    expect(draft.nodes).toHaveLength(4);
    expect(rows.get('a')).toBeLessThan(rows.get('b')!);
    // The cycle and the orphan share a final row after the entry.
    expect(rows.get('b')).toBe(rows.get('orphan'));
    expect(rows.get('c')).toBe(rows.get('orphan'));
  });

  test('makes room for notes on steps and repeats', () => {
    const { workflow } = example();
    for (const id of ['wait_for_job', 'create_job'])
      workflow.nodes.find((node) => node.id === id)!.note = 'Why it is here';
    const noted = new Map(
      layoutWorkflow(workflow).nodes.map((node) => [node.id, node]),
    );
    const grown = (id: string) => noted.get(id)!.height - byId.get(id)!.height;
    expect(grown('create_job')).toBe(noteHeight.step);
    expect(grown('wait_for_job')).toBe(noteHeight.repeat);
    expect(grown('job_accepted')).toBe(0);
    expect(noted.get('poll_request')!.y - byId.get('poll_request')!.y).toBe(
      noteHeight.repeat,
    );
    const top = [...noted.values()].filter((node) => !node.parentId);
    for (const [i, a] of top.entries())
      for (const b of top.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
  });

  test('handles a single node and a missing entry', () => {
    expect(
      layoutWorkflow({ entryNodeId: 'a', nodes: [end('a')], edges: [] }),
    ).toMatchObject({ width: nodeSize.width, height: nodeSize.height });
    const lost = layoutWorkflow({
      entryNodeId: 'gone',
      nodes: [end('a'), end('b')],
      edges: [],
    });
    expect(lost.nodes.map((node) => node.y)).toEqual([0, 0]);
  });
});
