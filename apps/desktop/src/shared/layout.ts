import type { Arrangement } from '@project-neo/app-service';
import type { WorkflowGraph, WorkflowNode } from '@project-neo/workflow-core';
import { nodeTitle } from './describe';

export const nodeSize = { width: 220, height: 76 } as const;
export const spacing = { columnGap: 72, rowGap: 36, padding: 24, header: 52 };
/** Room for a note: two lines on a step, one across the top of a repeat. */
export const noteHeight = { step: 44, repeat: 20 } as const;

/** How far a step can be narrowed or widened by hand. */
export const widthLimits = { min: 160, max: 720 } as const;
const titleLineHeight = 20;
export const maxTitleLines = 4;

/**
 * How many lines a step's title needs. Characters are counted at a generous
 * width, so the room left is never too little for the text as drawn.
 */
export function titleLines(title: string, width: number): number {
  const room = Math.max(1, Math.floor((width - 28) / 8.2));
  let lines = 1;
  let used = 0;
  for (const word of title.split(/\s+/)) {
    if (used > 0 && used + 1 + word.length > room) {
      lines++;
      used = 0;
    }
    used += (used > 0 ? 1 : 0) + word.length;
    // A single long word, such as an ID, is broken across lines.
    while (used > room) {
      lines++;
      used -= room;
    }
  }
  return Math.min(lines, maxTitleLines);
}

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

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a step is on the board itself, wherever its repeat is. */
export function boxOf(layout: { nodes: LaidOutNode[] }, id: string) {
  const node = layout.nodes.find((item) => item.id === id);
  if (node === undefined) return undefined;
  const box: Box = {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
  };
  let parent = node.parentId;
  while (parent !== undefined) {
    const owner = layout.nodes.find((item) => item.id === parent);
    if (owner === undefined) break;
    box.x += owner.x;
    box.y += owner.y;
    parent = owner.parentId;
  }
  return box;
}

export interface View {
  x: number;
  y: number;
  zoom: number;
}
const viewMargin = 36;
/** Below this, seeing everything at once means being able to read nothing. */
const smallestReadable = 0.55;
const comfortable = 0.85;

/**
 * How a workflow is first shown: all of it when that can be read, and else
 * from its start, as wide as fits, to be scrolled through.
 */
export function openingView(
  bounds: Box,
  pane: { width: number; height: number },
  largest: number,
): View & { whole: boolean } {
  const across = (pane.width - 2 * viewMargin) / bounds.width;
  const down = (pane.height - 2 * viewMargin) / bounds.height;
  const all = Math.max(0.2, Math.min(across, down, largest));
  const whole = all >= smallestReadable;
  const zoom = whole ? all : Math.max(all, Math.min(across, comfortable));
  // A workflow that is too wide rather than too long still fits in height.
  const centred = whole || zoom === all;
  return {
    zoom,
    whole,
    x: pane.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: centred
      ? pane.height / 2 - (bounds.y + bounds.height / 2) * zoom
      : viewMargin - bounds.y * zoom,
  };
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
  /** The top left corner of everything, once steps have been moved. */
  x: number;
  y: number;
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

/** The smallest rectangle around some nodes. */
function bounds(nodes: LaidOutNode[]) {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...nodes.map((node) => node.x));
  const y = Math.min(...nodes.map((node) => node.y));
  return {
    x,
    y,
    width: Math.max(...nodes.map((node) => node.x + node.width)) - x,
    height: Math.max(...nodes.map((node) => node.y + node.height)) - y,
  };
}

/**
 * Moves one graph's nodes to where they were put. A node that was not there
 * at the time goes below the step leading to it, clear of the others.
 */
function place(nodes: LaidOutNode[], graph: WorkflowGraph, put: Arrangement) {
  const placed: LaidOutNode[] = [];
  for (const node of nodes) {
    const at = Object.hasOwn(put, node.id) ? put[node.id] : undefined;
    if (at === undefined) continue;
    node.x = at.x;
    node.y = at.y;
    placed.push(node);
  }
  for (const node of nodes) {
    if (placed.includes(node)) continue;
    const before = placed.find((item) =>
      graph.edges.some((edge) => edge.from === item.id && edge.to === node.id),
    );
    const around = bounds(placed);
    node.x = before?.x ?? around.x;
    node.y =
      before === undefined
        ? around.y + around.height + spacing.rowGap
        : before.y + before.height + spacing.rowGap;
    const overlaps = (item: LaidOutNode) =>
      node.x < item.x + item.width + spacing.rowGap / 2 &&
      item.x < node.x + node.width + spacing.rowGap / 2 &&
      node.y < item.y + item.height &&
      item.y < node.y + node.height;
    for (let hit = placed.find(overlaps); hit; hit = placed.find(overlaps))
      node.x = hit.x + hit.width + spacing.rowGap;
    placed.push(node);
  }
}

function layoutGraph(
  graph: WorkflowGraph,
  direction: FlowDirection,
  put: Arrangement | undefined,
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
    const wanted =
      put !== undefined && Object.hasOwn(put, node.id)
        ? put[node.id]!.width
        : undefined;
    if (node.type !== 'repeat') {
      const width = Math.min(
        widthLimits.max,
        Math.max(widthLimits.min, wanted ?? nodeSize.width),
      );
      return {
        width,
        height:
          nodeSize.height +
          (titleLines(nodeTitle(node), width) - 1) * titleLineHeight +
          (node.note === undefined ? 0 : noteHeight.step),
      };
    }
    const body = layoutGraph(node.body, inner, put, node.id);
    bodies.set(node.id, body);
    // Grows to the right and down with its steps, and never hides one.
    return {
      width: Math.max(body.x + body.width + spacing.padding * 2, wanted ?? 0),
      height: body.y + body.height + headerHeight(node) + spacing.padding,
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
  const own = nodes.filter((node) => node.parentId === parentId);
  if (put !== undefined && own.some((node) => Object.hasOwn(put, node.id)))
    place(own, graph, put);
  // Inside a repeat, the corner stays put and only the far sides move.
  if (parentId !== undefined)
    for (const node of own) {
      node.x = Math.max(0, node.x);
      node.y = Math.max(0, node.y);
    }
  return { nodes, edges, ...bounds(own) };
}

/**
 * Positions for a workflow's nodes. The main flow runs top to bottom; each
 * repeat body is nested in its group and runs left to right. Steps someone
 * has moved or widened stay as they left them.
 */
export function layoutWorkflow(
  graph: WorkflowGraph,
  arrangement?: Arrangement,
): BoardLayout {
  return layoutGraph(graph, 'down', arrangement);
}

export interface Point {
  x: number;
  y: number;
}

/** A smooth curve leaves and arrives along the flow; some points on it. */
function curve(from: Point, to: Point, down: boolean): Point[] {
  const reach = down ? (to.y - from.y) / 2 : (to.x - from.x) / 2;
  const a = down
    ? { x: from.x, y: from.y + reach }
    : { x: from.x + reach, y: from.y };
  const b = down ? { x: to.x, y: to.y - reach } : { x: to.x - reach, y: to.y };
  return Array.from({ length: 23 }, (_item, index) => {
    const t = (index + 1) / 24;
    const u = 1 - t;
    const mix = (p: 'x' | 'y') =>
      u * u * u * from[p] +
      3 * u * u * t * a[p] +
      3 * u * t * t * b[p] +
      t * t * t * to[p];
    return { x: mix('x'), y: mix('y') };
  });
}

/**
 * Ways around for connections that would otherwise run behind other steps:
 * out to the nearer side, past them, and back. Corner points by edge ID,
 * leaving out the ends, which are wherever the handles are.
 */
export function detours(
  layout: BoardLayout,
  outputs: (node: WorkflowNode) => readonly string[],
): Map<string, Point[]> {
  const found = new Map<string, Point[]>();
  const byId = new Map(layout.nodes.map((node) => [node.id, node]));
  const used = { before: 0, after: 0 };
  for (const edge of layout.edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (source === undefined || target === undefined) continue;
    const down = source.direction === 'down';
    const parent = byId.get(source.parentId ?? '') ?? { x: 0, y: 0 };
    const ports = outputs(source.node);
    const share = (ports.indexOf(edge.port) + 1) / (ports.length + 1);
    const from = down
      ? { x: source.x + source.width * share, y: source.y + source.height }
      : { x: source.x + source.width, y: source.y + source.height * share };
    const to = down
      ? { x: target.x + target.width / 2, y: target.y }
      : { x: target.x, y: target.y + target.height / 2 };
    const gap = 20;
    // Too close, or going backwards, where there is no room to turn.
    if (down ? to.y - from.y < gap * 2 : to.x - from.x < gap * 2) continue;
    const points = curve(from, to, down);
    const others = layout.nodes.filter(
      (node) =>
        node.parentId === source.parentId && node !== source && node !== target,
    );
    const inTheWay = others.filter((node) =>
      points.some(
        (point) =>
          point.x > node.x - 4 &&
          point.x < node.x + node.width + 4 &&
          point.y > node.y - 4 &&
          point.y < node.y + node.height + 4,
      ),
    );
    if (inTheWay.length === 0) continue;

    // Everything the straight part passes has to be cleared, not only what
    // the curve would have crossed.
    const passed = others.filter((node) =>
      down
        ? node.y < to.y - gap && node.y + node.height > from.y + gap
        : node.x < to.x - gap && node.x + node.width > from.x + gap,
    );
    const low = Math.min(...passed.map((node) => (down ? node.x : node.y)));
    const high = Math.max(
      ...passed.map((node) =>
        down ? node.x + node.width : node.y + node.height,
      ),
    );
    const start = down ? from.x : from.y;
    const end = down ? to.x : to.y;
    const before = Math.abs(start - low) + Math.abs(end - low);
    const after = Math.abs(start - high) + Math.abs(end - high);
    const side = before < after ? 'before' : 'after';
    const lane =
      side === 'before'
        ? low - gap - used.before++ * 12
        : high + gap + used.after++ * 12;
    const corners = down
      ? [
          { x: from.x, y: from.y + gap },
          { x: lane, y: from.y + gap },
          { x: lane, y: to.y - gap },
          { x: to.x, y: to.y - gap },
        ]
      : [
          { x: from.x + gap, y: from.y },
          { x: from.x + gap, y: lane },
          { x: to.x - gap, y: lane },
          { x: to.x - gap, y: to.y },
        ];
    found.set(
      edge.id,
      corners.map((point) => ({
        x: point.x + parent.x,
        y: point.y + parent.y,
      })),
    );
  }
  return found;
}

/** An SVG path through some points, with its corners rounded off. */
export function roundedPath(points: Point[], radius = 10): string {
  const [first, ...rest] = points;
  if (first === undefined) return '';
  let d = 'M' + first.x + ',' + first.y;
  for (const [index, corner] of rest.entries()) {
    const next = rest[index + 1];
    if (next === undefined) {
      d += ' L' + corner.x + ',' + corner.y;
      continue;
    }
    const previous = points[index]!;
    const toward = (other: Point) => {
      const length = Math.hypot(other.x - corner.x, other.y - corner.y);
      const part = length === 0 ? 0 : Math.min(radius, length / 2) / length;
      return (
        corner.x +
        (other.x - corner.x) * part +
        ',' +
        (corner.y + (other.y - corner.y) * part)
      );
    };
    d += ' L' + toward(previous);
    d += ' Q' + corner.x + ',' + corner.y + ' ' + toward(next);
  }
  return d;
}

/** Every step as it is now laid out, to keep when one of them is moved. */
export function arrangementOf(layout: BoardLayout): Arrangement {
  const header = new Map(
    layout.nodes.map((item) => [item.id, headerHeight(item.node)]),
  );
  return Object.fromEntries(
    layout.nodes.map((item) => [
      item.id,
      item.parentId === undefined
        ? { x: item.x, y: item.y, width: item.width }
        : {
            // Kept relative to the room inside the repeat.
            x: item.x - spacing.padding,
            y: item.y - header.get(item.parentId)!,
            width: item.width,
          },
    ]),
  );
}

/** Puts one step at a position on screen, within its repeat if it has one. */
export function moveNode(
  arrangement: Arrangement,
  layout: BoardLayout,
  id: string,
  to: { x: number; y: number },
): Arrangement {
  const item = layout.nodes.find((node) => node.id === id);
  const current = arrangement[id];
  if (item === undefined || current === undefined) return arrangement;
  const parent = layout.nodes.find((node) => node.id === item.parentId);
  return {
    ...arrangement,
    [id]: {
      ...current,
      x: parent === undefined ? to.x : Math.max(0, to.x - spacing.padding),
      y:
        parent === undefined
          ? to.y
          : Math.max(0, to.y - headerHeight(parent.node)),
    },
  };
}

/**
 * Keeps a step where it was dropped on the board, though it is not laid out
 * yet: every other step keeps its place, and it goes into its repeat if it
 * has one.
 */
export function dropNode(
  layout: BoardLayout,
  id: string,
  parentId: string | undefined,
  at: { x: number; y: number },
): Arrangement {
  const parent = layout.nodes.find((node) => node.id === parentId);
  return {
    ...arrangementOf(layout),
    [id]: {
      width: nodeSize.width,
      x:
        parent === undefined
          ? at.x
          : Math.max(0, at.x - parent.x - spacing.padding),
      y:
        parent === undefined
          ? at.y
          : Math.max(0, at.y - parent.y - headerHeight(parent.node)),
    },
  };
}

export function resizeNode(
  arrangement: Arrangement,
  id: string,
  width: number,
): Arrangement {
  const current = arrangement[id];
  return current === undefined
    ? arrangement
    : { ...arrangement, [id]: { ...current, width: Math.round(width) } };
}
