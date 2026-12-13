import type {
  Predicate,
  RequestDefinition,
  Workflow,
  WorkflowGraph,
  WorkflowNode,
} from '@project-neo/workflow-core';

export type NodeType = WorkflowNode['type'];

/**
 * The output ports of each step type. This mirrors workflow-core's
 * outputPorts, which the renderer cannot import without bundling the engine;
 * a unit test keeps the two equal.
 */
export const outputPorts: Record<NodeType, readonly string[]> = {
  request: ['response'],
  condition: ['true', 'false'],
  assert: ['pass'],
  repeat: ['completed', 'exhausted'],
  end: [],
  return: [],
};

export interface FoundNode {
  node: WorkflowNode;
  /** The repeat step whose body holds the node; undefined for the main flow. */
  ownerId: string | undefined;
  graph: WorkflowGraph;
}

export function findNode(
  graph: WorkflowGraph,
  id: string,
  ownerId?: string,
): FoundNode | undefined {
  for (const node of graph.nodes) {
    if (node.id === id) return { node, ownerId, graph };
    if (node.type === 'repeat') {
      const found = findNode(node.body, id, node.id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function allIds(graph: WorkflowGraph, ids = new Set<string>()) {
  for (const node of graph.nodes) {
    ids.add(node.id);
    if (node.type === 'repeat') allIds(node.body, ids);
  }
  return ids;
}

/** An ID based on base that no other node in the workflow uses. */
export function uniqueId(taken: Set<string>, base: string): string {
  for (let n = 1; ; n++) {
    const id = base + '_' + n;
    if (!taken.has(id)) return id;
  }
}

/**
 * Step types that may be added to a graph. Repeat bodies end with return
 * steps and cannot nest another repeat; the main flow ends with end steps.
 */
export function addableTypes(ownerId: string | undefined): NodeType[] {
  return ownerId === undefined
    ? ['request', 'condition', 'assert', 'repeat', 'end']
    : ['request', 'condition', 'assert', 'return'];
}

const placeholderPredicate = (): Predicate => ({
  op: 'eq',
  left: { kind: 'literal', value: true },
  right: { kind: 'literal', value: true },
});

function defaultNode(
  type: NodeType,
  id: string,
  taken: Set<string>,
  requests: RequestDefinition[],
): WorkflowNode {
  switch (type) {
    case 'request':
      return {
        id,
        type,
        requestRef: { id: requests[0]?.id ?? 'request' },
        bindings: {},
      };
    case 'condition':
    case 'assert':
      return { id, type, predicate: placeholderPredicate() };
    case 'repeat': {
      const bodyId = uniqueId(taken, 'return');
      taken.add(bodyId);
      return {
        id,
        type,
        maxIterations: 3,
        intervalMs: 1000,
        until: placeholderPredicate(),
        body: {
          entryNodeId: bodyId,
          nodes: [
            {
              id: bodyId,
              type: 'return',
              value: { kind: 'literal', value: null },
            },
          ],
          edges: [],
        },
      };
    }
    case 'end':
      return { id, type, outcome: 'passed' };
    case 'return':
      return { id, type, value: { kind: 'literal', value: null } };
  }
}

/** Edits are applied to a copy; the workflow passed in is never changed. */
function edit(
  workflow: Workflow,
  nodeId: string,
  change: (found: FoundNode) => boolean,
): Workflow | undefined {
  const next = structuredClone(workflow);
  const found = findNode(next, nodeId);
  return found !== undefined && change(found) ? next : undefined;
}

function freePort(found: FoundNode): string | undefined {
  return outputPorts[found.node.type].find(
    (port) =>
      !found.graph.edges.some(
        (edge) => edge.from === found.node.id && edge.port === port,
      ),
  );
}

/**
 * Adds a step with placeholder settings. With after, the step joins that
 * step's graph and is connected to its first unconnected output.
 */
export function addNode(
  workflow: Workflow,
  type: NodeType,
  requests: RequestDefinition[],
  after?: string,
): { workflow: Workflow; nodeId: string } | undefined {
  const next = structuredClone(workflow);
  const anchor = after === undefined ? undefined : findNode(next, after);
  if (after !== undefined && anchor === undefined) return undefined;
  const ownerId = anchor?.ownerId;
  if (!addableTypes(ownerId).includes(type)) return undefined;
  const graph = anchor?.graph ?? next;

  const taken = allIds(next);
  const nodeId = uniqueId(taken, type);
  taken.add(nodeId);
  graph.nodes.push(defaultNode(type, nodeId, taken, requests));
  const port = anchor === undefined ? undefined : freePort(anchor);
  if (anchor !== undefined && port !== undefined)
    graph.edges.push({ from: anchor.node.id, port, to: nodeId });
  return { workflow: next, nodeId };
}

/**
 * Where a new step goes: on a step's output, ahead of whatever that output
 * led to, or at the start of the workflow or of a repeat's steps.
 */
export type StepPlace =
  { from: string; port: string } | { startOf: string | undefined };

function graphAt(workflow: Workflow, place: StepPlace) {
  if ('from' in place) {
    const found = findNode(workflow, place.from);
    return found === undefined ||
      !outputPorts[found.node.type].includes(place.port)
      ? undefined
      : { graph: found.graph, ownerId: found.ownerId };
  }
  if (place.startOf === undefined)
    return { graph: workflow as WorkflowGraph, ownerId: undefined };
  const owner = findNode(workflow, place.startOf)?.node;
  return owner?.type === 'repeat'
    ? { graph: owner.body, ownerId: owner.id }
    : undefined;
}

/** The step that a new one at this place would lead on to, if any. */
function following(graph: WorkflowGraph, place: StepPlace) {
  return 'from' in place
    ? graph.edges.find(
        (edge) => edge.from === place.from && edge.port === place.port,
      )?.to
    : graph.entryNodeId;
}

/**
 * Step types that fit at a place. A step with no outputs cannot go ahead of
 * another, as the rest would be cut off.
 */
export function typesAt(workflow: Workflow, place: StepPlace): NodeType[] {
  const at = graphAt(workflow, place);
  if (at === undefined) return [];
  const last = following(at.graph, place) === undefined;
  return addableTypes(at.ownerId).filter(
    (type) => last || outputPorts[type].length > 0,
  );
}

/**
 * Adds a step with placeholder settings at a place, connected on both sides.
 * A request step calls the given request and is named after it.
 */
export function insertNode(
  workflow: Workflow,
  type: NodeType,
  place: StepPlace,
  request?: RequestDefinition,
): { workflow: Workflow; nodeId: string } | undefined {
  if (!typesAt(workflow, place).includes(type)) return undefined;
  const next = structuredClone(workflow);
  const { graph } = graphAt(next, place)!;
  const taken = allIds(next);
  const nodeId = uniqueId(taken, type);
  taken.add(nodeId);
  const node = defaultNode(
    type,
    nodeId,
    taken,
    request === undefined ? [] : [request],
  );
  if (request !== undefined) node.name = request.name;
  graph.nodes.push(node);

  const after = following(graph, place);
  if ('from' in place) {
    graph.edges = graph.edges.filter(
      (edge) => !(edge.from === place.from && edge.port === place.port),
    );
    graph.edges.push({ from: place.from, port: place.port, to: nodeId });
  } else graph.entryNodeId = nodeId;
  const port = outputPorts[type][0];
  if (after !== undefined && port !== undefined)
    graph.edges.push({ from: nodeId, port, to: after });
  return { workflow: next, nodeId };
}

/**
 * Where "Add step" puts one: after the selected step, or ahead of it when it
 * ends the flow. With nothing selected, on the first output that leads
 * nowhere yet, or else at the start.
 */
export function defaultPlace(
  workflow: Workflow,
  selectedId: string | undefined,
): StepPlace {
  const selected =
    selectedId === undefined ? undefined : findNode(workflow, selectedId);
  if (selected === undefined) {
    for (const node of workflow.nodes) {
      const port = freePort({ node, graph: workflow, ownerId: undefined });
      if (port !== undefined) return { from: node.id, port };
    }
    return { startOf: undefined };
  }
  const { node, graph, ownerId } = selected;
  const port = freePort(selected) ?? outputPorts[node.type][0];
  if (port !== undefined) return { from: node.id, port };
  const into = graph.edges.find((edge) => edge.to === node.id);
  return into === undefined
    ? { startOf: ownerId }
    : { from: into.from, port: into.port };
}

/** A graph must keep at least one step, so its last step cannot be removed. */
export function canRemove(workflow: Workflow, nodeId: string) {
  const found = findNode(workflow, nodeId);
  return found !== undefined && found.graph.nodes.length > 1;
}

/**
 * Removes a step and its connections. If it was the graph's start step, the
 * step it led to, or else the first remaining step, becomes the start.
 */
export function removeNode(workflow: Workflow, nodeId: string) {
  return edit(workflow, nodeId, ({ graph }) => {
    if (graph.nodes.length === 1) return false;
    const next = graph.edges.find((edge) => edge.from === nodeId)?.to;
    graph.nodes = graph.nodes.filter((node) => node.id !== nodeId);
    graph.edges = graph.edges.filter(
      (edge) => edge.from !== nodeId && edge.to !== nodeId,
    );
    if (graph.entryNodeId === nodeId)
      graph.entryNodeId =
        next !== undefined && graph.nodes.some((node) => node.id === next)
          ? next
          : graph.nodes[0]!.id;
    return true;
  });
}

function reaches(graph: WorkflowGraph, from: string, to: string) {
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of graph.edges) if (edge.from === id) pending.push(edge.to);
  }
  return false;
}

/**
 * Whether from's port may lead to to: both in the same graph, a port the step
 * has, and no loop back (loops are expressed with repeat steps).
 */
export function canConnect(
  workflow: Workflow,
  from: string,
  port: string,
  to: string,
) {
  const source = findNode(workflow, from);
  const target = findNode(workflow, to);
  return (
    source !== undefined &&
    target !== undefined &&
    from !== to &&
    source.ownerId === target.ownerId &&
    outputPorts[source.node.type].includes(port) &&
    !reaches(source.graph, to, from)
  );
}

/** Each port has one destination, so this replaces any existing connection. */
export function connect(
  workflow: Workflow,
  from: string,
  port: string,
  to: string,
) {
  if (!canConnect(workflow, from, port, to)) return undefined;
  return edit(workflow, from, ({ graph }) => {
    graph.edges = graph.edges.filter(
      (edge) => !(edge.from === from && edge.port === port),
    );
    graph.edges.push({ from, port, to });
    return true;
  });
}

export function disconnect(workflow: Workflow, from: string, port: string) {
  return edit(workflow, from, ({ graph }) => {
    const before = graph.edges.length;
    graph.edges = graph.edges.filter(
      (edge) => !(edge.from === from && edge.port === port),
    );
    return graph.edges.length < before;
  });
}

/** Steps that from's port could lead to, in board order. */
export function connectionTargets(
  workflow: Workflow,
  from: string,
  port: string,
): WorkflowNode[] {
  const source = findNode(workflow, from);
  if (source === undefined) return [];
  return source.graph.nodes.filter((node) =>
    canConnect(workflow, from, port, node.id),
  );
}

export function setEntry(workflow: Workflow, nodeId: string) {
  return edit(workflow, nodeId, ({ graph }) => {
    if (graph.entryNodeId === nodeId) return false;
    graph.entryNodeId = nodeId;
    return true;
  });
}

/**
 * Replaces a step's settings. Its ID and type stay the same, and a repeat
 * step keeps its body, which is edited step by step on the board.
 */
export function updateNode(workflow: Workflow, node: WorkflowNode) {
  return edit(workflow, node.id, (found) => {
    if (found.node.type !== node.type) return false;
    const index = found.graph.nodes.indexOf(found.node);
    found.graph.nodes[index] =
      node.type === 'repeat' && found.node.type === 'repeat'
        ? { ...structuredClone(node), body: found.node.body }
        : structuredClone(node);
    return true;
  });
}

/** A new workflow that passes immediately, ready to be built on. */
export function newWorkflow(
  name: string,
  takenIds: Iterable<string>,
): Workflow {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'workflow';
  const taken = new Set(takenIds);
  const base = 'wf_' + slug;
  return {
    schemaVersion: 1,
    id: taken.has(base) ? uniqueId(taken, base) : base,
    revision: 1,
    name: name.trim(),
    inputs: {},
    environmentRequirements: [],
    entryNodeId: 'passed',
    nodes: [{ id: 'passed', type: 'end', outcome: 'passed' }],
    edges: [],
    limits: { maxRunDurationMs: 60_000, maxNodeInvocations: 100 },
  };
}
