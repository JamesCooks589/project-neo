import type { WorkflowGraph, WorkflowNode } from '@project-neo/workflow-core';

export const nodeSize = { width: 220, height: 76 } as const;
export const spacing = { columnGap: 72, rowGap: 36, padding: 24, header: 52 };
/** Room for a note: two lines on a step, one across the top of a repeat. */
export const noteHeight = { step: 44, repeat: 20 } as const;

const headerHeight = (node: WorkflowNode) =>
  spacing.header + (node.note === undefined ? 0 : noteHeight.repeat);

export type FlowDirection = 'down' | 'right';

export interface LaidOutNode {
  id: string;
  /** The direction of the graph this node belongs to; sets its handles. */
  direction: FlowDirection;
  /** The repeat node that contains this node, if any. */
  parentId?: string;
  /** Relative to the parent, or to the board for top-level nodes. */
  x: number;
  y: number;
  width: number;
  height: number;
  node: WorkflowNode;
}

export interface LaidOutEdge {
  id: string;
  source: string;
  target: string;
  port: string;
}

export interface BoardLayout {
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  width: number;
  height: number;
}

export function edgeId(from: string, port: string, to: string) {
  return from + ':' + port + '->' + to;
}

/**
 * Longest-path rank from the entry node, so every edge points forwards.
 * Nodes that cannot be reached (only possible in unfinished drafts, including
 * cycles) are placed in an extra column at the end.
 */
function ranks(graph: WorkflowGraph): Map<string, number> {
  const ids = new Set(graph.nodes.map((node) => node.id));
  const edges = graph.edges.filter(
    (edge) => ids.has(edge.from) && ids.has(edge.to),
  );
  const incoming = new Map([...ids].map((id) => [id, 0]));
  for (const edge of edges)
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);

  // Kahn's algorithm over the nodes reachable from the entry.
  const reachable = new Set<string>();
  const visit = [graph.entryNodeId];
  while (visit.length > 0) {
    const id = visit.pop()!;
    if (!ids.has(id) || reachable.has(id)) continue;
    reachable.add(id);
    for (const edge of edges) if (edge.from === id) visit.push(edge.to);
  }
  for (const edge of edges)
    if (!reachable.has(edge.from))
      incoming.set(edge.to, incoming.get(edge.to)! - 1);

  const rank = new Map<string, number>();
  const processed = new Set<string>();
  const ready = ids.has(graph.entryNodeId) ? [graph.entryNodeId] : [];
  rank.set(graph.entryNodeId, 0);
  while (ready.length > 0) {
    const id = ready.shift()!;
    processed.add(id);
    for (const edge of edges) {
      if (edge.from !== id) continue;
      rank.set(edge.to, Math.max(rank.get(edge.to) ?? 0, rank.get(id)! + 1));
      const left = incoming.get(edge.to)! - 1;
      incoming.set(edge.to, left);
      if (left === 0) ready.push(edge.to);
    }
  }
  // Nodes never processed are unreachable or part of a cycle.
  const last = Math.max(-1, ...[...processed].map((id) => rank.get(id)!));
  for (const id of ids) if (!processed.has(id)) rank.set(id, last + 1);
  return rank;
}

function layoutGraph(
  graph: WorkflowGraph,
  direction: FlowDirection,
  parentId?: string,
): BoardLayout {
  const nodes: LaidOutNode[] = [];
  const edges: LaidOutEdge[] = graph.edges.map((edge) => ({
    id: edgeId(edge.from, edge.port, edge.to),
    source: edge.from,
    target: edge.to,
    port: edge.port,
  }));

  // Repeat bodies flow across the parent's direction, keeping groups compact.
  const inner: FlowDirection = direction === 'down' ? 'right' : 'down';
  const bodies = new Map<string, BoardLayout>();
  const size = (node: WorkflowNode) => {
    if (node.type !== 'repeat')
      return node.note === undefined
        ? nodeSize
        : { ...nodeSize, height: nodeSize.height + noteHeight.step };
    const body = layoutGraph(node.body, inner, node.id);
    bodies.set(node.id, body);
    return {
      width: body.width + spacing.padding * 2,
      height: body.height + headerHeight(node) + spacing.padding,
    };
  };

  // Work in flow coordinates: "along" follows the edges, "across" stacks the
  // nodes that share a rank.
  const down = direction === 'down';
  const along = (item: { width: number; height: number }) =>
    down ? item.height : item.width;
  const across = (item: { width: number; height: number }) =>
    down ? item.width : item.height;
  const gapAlong = down ? spacing.rowGap * 1.5 : spacing.columnGap;
  const gapAcross = down ? spacing.columnGap / 2 : spacing.rowGap;

  const rank = ranks(graph);
  const layers: { node: WorkflowNode; width: number; height: number }[][] = [];
  for (const node of graph.nodes)
    (layers[rank.get(node.id)!] ??= []).push({ node, ...size(node) });
  const filled = layers.filter((layer) => layer !== undefined);
  const breadth = (layer: (typeof filled)[number]) =>
    layer.reduce((sum, item) => sum + across(item), 0) +
    gapAcross * (layer.length - 1);
  const widest = Math.max(0, ...filled.map(breadth));

  let position = 0;
  for (const layer of filled) {
    let offset = (widest - breadth(layer)) / 2;
    const depth = Math.max(...layer.map(along));
    for (const item of layer) {
      const centred = position + (depth - along(item)) / 2;
      nodes.push({
        id: item.node.id,
        ...(parentId === undefined ? {} : { parentId }),
        x: down ? offset : centred,
        y: down ? centred : offset,
        width: item.width,
        height: item.height,
        direction,
        node: item.node,
      });
      // Children follow their parent, as React Flow requires.
      const body = bodies.get(item.node.id);
      if (body !== undefined) {
        for (const child of body.nodes)
          nodes.push(
            child.parentId === item.node.id
              ? {
                  ...child,
                  x: child.x + spacing.padding,
                  y: child.y + headerHeight(item.node),
                }
              : child,
          );
        edges.push(...body.edges);
      }
      offset += across(item) + gapAcross;
    }
    position += depth + gapAlong;
  }
  const length = Math.max(0, position - gapAlong);
  return {
    nodes,
    edges,
    width: down ? widest : length,
    height: down ? length : widest,
  };
}

/**
 * Positions for a workflow's nodes. The main flow runs top to bottom; each
 * repeat body is nested in its group and runs left to right.
 */
export function layoutWorkflow(graph: WorkflowGraph): BoardLayout {
  return layoutGraph(graph, 'down');
}
