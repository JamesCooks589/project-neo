import { describe, expect, test } from '@jest/globals';
import type { WorkflowGraph } from '@project-neo/workflow-core';
import {
  arrangementOf,
  boxOf,
  detours,
  dropNode,
  edgeId,
  layoutWorkflow,
  maxTitleLines,
  moveNode,
  nodeSize,
  noteHeight,
  openingView,
  resizeNode,
  roundedPath,
  titleLines,
  widthLimits,
} from '../src/shared/layout';
import { outputPorts } from '../src/shared/edit';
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

describe('connections around other steps', () => {
  const ways = (layout: ReturnType<typeof layoutWorkflow>) =>
    detours(layout, (node) => outputPorts[node.type]);

  test('goes around a step in the way, and only then', () => {
    const layout = layoutWorkflow(example().workflow);
    const around = ways(layout);
    expect([...around.keys()]).toEqual([
      edgeId('job_accepted', 'false', 'failed'),
    ]);
    const repeat = layout.nodes.find((node) => node.id === 'wait_for_job')!;
    const [, out, back] = [...around.values()][0]!;
    // Down its side, clear of it, from above to below.
    expect(out!.x).toBe(back!.x);
    expect(out!.x).toBeGreaterThan(repeat.x + repeat.width);
    expect(out!.y).toBeLessThan(repeat.y);
    expect(back!.y).toBeGreaterThan(repeat.y + repeat.height);
  });

  test('leaves connections that pass nothing, or go backwards', () => {
    const check = (id: string) => ({
      id,
      type: 'assert' as const,
      predicate: {
        op: 'exists' as const,
        value: { kind: 'literal' as const, value: 1 },
      },
    });
    const graph: WorkflowGraph = {
      entryNodeId: 'a',
      nodes: [check('a'), check('b'), end('c')],
      edges: [{ from: 'a', port: 'pass', to: 'c' }],
    };
    const row = (ys: number[]) =>
      layoutWorkflow(
        graph,
        Object.fromEntries(
          ['a', 'b', 'c'].map((id, index) => [
            id,
            { x: 0, y: ys[index]!, width: 220 },
          ]),
        ),
      );
    expect(ways(row([0, 150, 300])).size).toBe(1);
    expect(ways(row([0, 600, 300])).size).toBe(0);
    expect(ways(row([300, 150, 0])).size).toBe(0);
  });

  test('rounds corners without overshooting short stretches', () => {
    expect(roundedPath([])).toBe('');
    expect(
      roundedPath([
        { x: 0, y: 0 },
        { x: 0, y: 10 },
        { x: 100, y: 10 },
      ]),
    ).toBe('M0,0 L0,5 Q0,10 10,10 L100,10');
  });
});

describe('steps arranged by hand', () => {
  const { workflow } = example();
  const tidy = layoutWorkflow(workflow);
  const start = arrangementOf(tidy);
  const find = (layout: typeof tidy, id: string) =>
    layout.nodes.find((node) => node.id === id)!;

  test('keeps everything where it is until something is moved', () => {
    expect(layoutWorkflow(workflow, start)).toEqual(tidy);
    expect(layoutWorkflow(workflow, {})).toEqual(tidy);
  });

  test('moves only the step that was dragged, anywhere on the board', () => {
    const moved = layoutWorkflow(
      workflow,
      moveNode(start, tidy, 'create_job', { x: -400, y: -50 }),
    );
    expect(find(moved, 'create_job')).toMatchObject({ x: -400, y: -50 });
    expect(moved).toMatchObject({ x: -400, y: -50 });
    for (const node of tidy.nodes)
      if (node.id !== 'create_job') expect(find(moved, node.id)).toEqual(node);
  });

  test('grows a repeat with its steps and keeps them inside it', () => {
    const before = find(tidy, 'wait_for_job');
    const far = layoutWorkflow(
      workflow,
      moveNode(start, tidy, 'return_poll', { x: 1500, y: 600 }),
    );
    const group = find(far, 'wait_for_job');
    const child = find(far, 'return_poll');
    expect(child).toMatchObject({ x: 1500, y: 600 });
    expect(group).toMatchObject({ x: before.x, y: before.y });
    expect(group.width).toBeGreaterThan(1500 + child.width);
    expect(group.height).toBeGreaterThan(600 + child.height);

    const out = layoutWorkflow(
      workflow,
      moveNode(start, tidy, 'poll_request', { x: -300, y: -300 }),
    );
    expect(find(out, 'poll_request').x).toBeGreaterThan(0);
    expect(find(out, 'poll_request').y).toBeGreaterThan(0);
  });

  test('puts a new step where it was dropped, in its repeat if it has one', () => {
    const body = find(tidy, 'wait_for_job');
    const changed = structuredClone(workflow);
    changed.nodes.push(end('outer'));
    const repeat = changed.nodes.find((node) => node.id === body.id)!;
    if (repeat.type !== 'repeat') throw new Error('not a repeat');
    repeat.body.nodes.push(end('inner'));
    const at = { x: body.x + 400, y: body.y + 300 };
    const outer = layoutWorkflow(
      changed,
      dropNode(tidy, 'outer', undefined, at),
    );
    expect(find(outer, 'outer')).toMatchObject(at);
    const inner = layoutWorkflow(changed, dropNode(tidy, 'inner', body.id, at));
    expect(find(inner, 'inner')).toMatchObject({ x: 400, y: 300 });
  });

  test('widens a step, within limits', () => {
    const width = (id: string, to: number) =>
      find(layoutWorkflow(workflow, resizeNode(start, id, to)), id).width;
    expect(width('create_job', 400)).toBe(400);
    expect(width('create_job', 5)).toBe(widthLimits.min);
    expect(width('create_job', 5000)).toBe(widthLimits.max);
    // A repeat is never narrower than the steps in it.
    const group = find(tidy, 'wait_for_job').width;
    expect(width('wait_for_job', 5)).toBe(group);
    expect(width('wait_for_job', group + 200)).toBe(group + 200);
  });

  test('puts a new step below the one leading to it, clear of others', () => {
    const changed: WorkflowGraph = {
      ...workflow,
      nodes: [...workflow.nodes, end('one'), end('two')],
      edges: [
        ...workflow.edges,
        { from: 'create_job', port: 'failure', to: 'one' },
        { from: 'create_job', port: 'other', to: 'two' },
      ],
    };
    const next = layoutWorkflow(changed, start);
    const from = find(next, 'create_job');
    for (const id of ['one', 'two']) {
      expect(find(next, id).y).toBeGreaterThanOrEqual(from.y + from.height);
      for (const other of next.nodes)
        if (other.id !== id && other.parentId === undefined)
          expect(overlaps(find(next, id), other)).toBe(false);
    }
    expect(find(next, 'result_valid')).toEqual(find(tidy, 'result_valid'));
  });

  test('makes a step taller when its title wraps, and shorter when widened', () => {
    const long = 'Confirm the refund was recorded against the right order';
    const graph: WorkflowGraph = {
      entryNodeId: 'a',
      nodes: [{ ...end('a'), name: long }],
      edges: [],
    };
    const narrow = layoutWorkflow(graph);
    expect(narrow.height).toBeGreaterThan(nodeSize.height);
    expect(
      layoutWorkflow(graph, { a: { x: 0, y: 0, width: 600 } }).height,
    ).toBe(nodeSize.height);
    expect(titleLines('Short', 220)).toBe(1);
    expect(titleLines('x'.repeat(40), 220)).toBe(2);
    expect(titleLines('word '.repeat(200), 220)).toBe(maxTitleLines);
  });
});

describe('how a workflow is first shown', () => {
  const pane = { width: 750, height: 600 };

  test('whole, centred and not blown up, when it can be read', () => {
    const view = openingView(
      { x: 0, y: 0, width: 200, height: 100 },
      pane,
      1.2,
    );
    expect(view).toEqual({ whole: true, zoom: 1.2, x: 255, y: 240 });
  });

  test('from its start, at a readable size, when it is long', () => {
    const view = openingView(
      { x: -20, y: 10, width: 220, height: 2000 },
      pane,
      1.2,
    );
    expect(view.whole).toBe(false);
    expect(view.zoom).toBe(0.85);
    // Its top is just inside the pane, and its middle in the middle.
    expect(10 * view.zoom + view.y).toBeCloseTo(36);
    expect(90 * view.zoom + view.x).toBeCloseTo(375);
  });

  test('never wider than the pane', () => {
    const long = openingView(
      { x: 0, y: 0, width: 1100, height: 3000 },
      pane,
      1.2,
    );
    expect(long.x).toBeCloseTo(36);
    expect(long.zoom).toBeCloseTo(678 / 1100);
    const wide = openingView(
      { x: 0, y: 0, width: 2000, height: 300 },
      pane,
      1.2,
    );
    expect(wide.zoom).toBeCloseTo(678 / 2000);
    expect(150 * wide.zoom + wide.y).toBeCloseTo(300);
  });

  test('finds steps inside a repeat on the board itself', () => {
    const layout = layoutWorkflow(example().workflow);
    const group = boxOf(layout, 'wait_for_job')!;
    const inside = boxOf(layout, 'poll_request')!;
    expect(inside.x).toBeGreaterThan(group.x);
    expect(inside.y).toBeGreaterThan(group.y);
    expect(inside.x + inside.width).toBeLessThan(group.x + group.width);
    expect(boxOf(layout, 'gone')).toBeUndefined();
  });
});
