import { type CSSProperties, useEffect, useLayoutEffect, useMemo } from 'react';
import {
  Background,
  Controls,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  useReactFlow,
  useUpdateNodeInternals,
} from '@xyflow/react';
import type {
  RequestDefinition,
  ValidationIssue,
  Workflow,
  WorkflowNode,
} from '@project-neo/workflow-core';
import { describeNode, nodeKindLabels } from '../shared/describe';
import { canConnect, outputPorts } from '../shared/edit';
import { type FlowDirection, layoutWorkflow } from '../shared/layout';
import type { NodeRunState, RunView } from '../shared/run-state';

type StepData = {
  node: WorkflowNode;
  direction: FlowDirection;
  request: RequestDefinition | undefined;
  state: NodeRunState | undefined;
  selected: boolean;
  editing: boolean;
  entry: boolean;
  issues: ValidationIssue[];
};
type StepNode = Node<StepData, 'step' | 'repeat'>;

const entry = (direction: FlowDirection) =>
  direction === 'down' ? Position.Top : Position.Left;
const exit = (direction: FlowDirection) =>
  direction === 'down' ? Position.Bottom : Position.Right;

/** Drafts may hold settings that are not valid yet; never let them crash. */
function summary(node: WorkflowNode, request?: RequestDefinition) {
  try {
    return describeNode(node, request);
  } catch {
    return 'Settings need attention';
  }
}

function StatusBadge({ state }: { state: NodeRunState | undefined }) {
  if (state === undefined) return null;
  return (
    <span className={'badge status-' + state.status}>
      {state.status}
      {state.invocations > 1 ? ' ×' + state.invocations : ''}
    </span>
  );
}

function Markers({ data }: { data: StepData }) {
  return (
    <>
      {data.editing && data.entry ? (
        <span className="badge start" title="Runs start here">
          start
        </span>
      ) : null}
      {data.issues.length === 0 ? null : (
        <span
          className="badge issue"
          title={data.issues.map((issue) => issue.message).join('\n')}
        >
          {data.issues.length} issue{data.issues.length === 1 ? '' : 's'}
        </span>
      )}
    </>
  );
}

/**
 * The target handle. While editing it covers the whole step, so a connection
 * can be dropped anywhere on it; it never starts a connection, so clicks
 * still select the step.
 */
function DropTarget({ direction }: { direction: FlowDirection }) {
  return (
    <Handle
      type="target"
      className="drop-target"
      position={entry(direction)}
      isConnectableStart={false}
    />
  );
}

/**
 * React Flow measures handles only when a step changes size, but editing
 * moves and resizes them without resizing the step. Without measuring again,
 * a connection can be left without the handle positions it needs and is not
 * drawn at all.
 */
function useMeasuredHandles(id: string, data: StepData) {
  const update = useUpdateNodeInternals();
  const ports = outputPorts[data.node.type].join(' ');
  useLayoutEffect(() => {
    update(id);
  }, [update, id, data.editing, data.direction, ports]);
}

/** One source handle per output port, spread along the step's exit side. */
function Ports({ data }: { data: StepData }) {
  const ports = outputPorts[data.node.type];
  return ports.map((port, index) => {
    const offset = ((index + 1) / (ports.length + 1)) * 100 + '%';
    const style: CSSProperties =
      data.direction === 'down' ? { left: offset } : { top: offset };
    return (
      <Handle
        key={port}
        id={port}
        type="source"
        position={exit(data.direction)}
        style={style}
        title={'Drag to connect "' + port + '"'}
        data-testid={'port-' + data.node.id + '-' + port}
      >
        {data.editing ? <span className="handle-label">{port}</span> : null}
      </Handle>
    );
  });
}

/** Shortened to the room the layout leaves; hovering shows all of it. */
function Note({ node }: { node: WorkflowNode }) {
  return node.note === undefined ? null : (
    <div className="step-note" title={node.note}>
      {node.note}
    </div>
  );
}

function classes(data: StepData, base: string) {
  const status = data.state?.status ?? 'idle';
  return (
    base +
    ' is-' +
    status +
    (data.selected ? ' is-selected' : '') +
    (data.issues.length > 0 ? ' has-issues' : '')
  );
}

function StepCard({ id, data }: NodeProps<StepNode>) {
  const { node, request, state } = data;
  useMeasuredHandles(id, data);
  return (
    <div
      className={classes(
        data,
        'step kind-' +
          node.type +
          (node.type === 'end' ? ' outcome-' + node.outcome : ''),
      )}
      data-testid={'node-' + id}
      data-status={state?.status ?? 'idle'}
      data-issues={data.issues.length}
    >
      <DropTarget direction={data.direction} />
      <div className="step-head">
        <span className="kind">{nodeKindLabels[node.type]}</span>
        <Markers data={data} />
        <StatusBadge state={state} />
      </div>
      <div className="step-title" title={id}>
        {node.name ?? id}
      </div>
      <div className="step-detail">{summary(node, request)}</div>
      <Note node={node} />
      <Ports data={data} />
    </div>
  );
}

function RepeatGroup({ id, data }: NodeProps<StepNode>) {
  const { node, state } = data;
  useMeasuredHandles(id, data);
  return (
    <div
      className={classes(data, 'repeat')}
      data-testid={'node-' + id}
      data-status={state?.status ?? 'idle'}
      data-issues={data.issues.length}
    >
      <DropTarget direction={data.direction} />
      <div className="repeat-head">
        <span className="kind">Repeat</span>
        <span className="repeat-title">{node.name ?? id}</span>
        <Markers data={data} />
        {state?.iteration === undefined ? null : (
          <span className="badge status-running" data-testid="iteration">
            iteration {state.iteration}/{state.maxIterations ?? '?'}
          </span>
        )}
        <StatusBadge state={state} />
      </div>
      <div className="repeat-detail">{summary(node)}</div>
      <Note node={node} />
      <Ports data={data} />
    </div>
  );
}

const nodeTypes = { step: StepCard, repeat: RepeatGroup };

/**
 * Fits the whole layout into the pane: initially, for a new layout and when
 * the pane is resized. The layout's own bounds are used, so this does not
 * depend on when React Flow finishes measuring nodes.
 */
function FitToLayout({ width, height }: { width: number; height: number }) {
  const { fitBounds } = useReactFlow();
  useEffect(() => {
    const pane = document.querySelector('.react-flow');
    if (pane === null) return;
    const fit = () =>
      void fitBounds({ x: 0, y: 0, width, height }, { padding: '24px' });
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    fit();
    return () => observer.disconnect();
  }, [fitBounds, width, height]);
  return null;
}

export interface EdgeRef {
  from: string;
  port: string;
  to: string;
}

const noIssues: ValidationIssue[] = [];

export function Board({
  workflow,
  requests,
  view,
  selectedNodeId,
  onSelectNode,
  editing = false,
  issues,
  selectedEdgeId,
  onSelectEdge,
  onConnect,
}: {
  workflow: Workflow;
  requests: RequestDefinition[];
  view: RunView | undefined;
  selectedNodeId: string | undefined;
  onSelectNode(id: string | undefined): void;
  editing?: boolean;
  issues?: Map<string, ValidationIssue[]>;
  selectedEdgeId?: string | undefined;
  onSelectEdge?(edge: (EdgeRef & { id: string }) | undefined): void;
  onConnect?(edge: EdgeRef): void;
}) {
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const byId = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  );
  const entries = useMemo(() => {
    const ids = new Set([workflow.entryNodeId]);
    for (const item of layout.nodes)
      if (item.node.type === 'repeat') ids.add(item.node.body.entryNodeId);
    return ids;
  }, [workflow, layout]);

  const nodes: StepNode[] = layout.nodes.map((item) => ({
    id: item.id,
    type: item.node.type === 'repeat' ? 'repeat' : 'step',
    position: { x: item.x, y: item.y },
    width: item.width,
    height: item.height,
    // React Flow forgets where a step's handles are, and stops drawing its
    // connections, whenever it is given the step without a measured size.
    measured: { width: item.width, height: item.height },
    ...(item.parentId === undefined
      ? {}
      : { parentId: item.parentId, extent: 'parent' as const }),
    draggable: false,
    connectable: editing,
    data: {
      node: item.node,
      direction: item.direction,
      request:
        item.node.type === 'request'
          ? byId.get(item.node.requestRef.id)
          : undefined,
      state: view?.nodes[item.id],
      selected: item.id === selectedNodeId,
      editing,
      entry: entries.has(item.id),
      issues: issues?.get(item.id) ?? noIssues,
    },
  }));

  const running = view?.status === 'running';
  const edges: Edge[] = layout.edges.map((edge) => {
    const taken = view?.takenEdges.includes(edge.id) ?? false;
    const selected = editing && edge.id === selectedEdgeId;
    return {
      id: edge.id,
      source: edge.source,
      sourceHandle: edge.port,
      target: edge.target,
      // While editing, the output handles carry the port names instead.
      ...(editing ? {} : { label: edge.port }),
      className:
        (taken ? 'is-taken' : view === undefined ? '' : 'is-untaken') +
        (selected ? ' is-selected' : ''),
      animated: taken && running,
      // Keep edges inside repeat groups above the group's background.
      zIndex: 1,
      markerEnd: { type: MarkerType.ArrowClosed },
      selectable: editing,
      data: { from: edge.source, port: edge.port, to: edge.target },
    };
  });

  return (
    <ReactFlow
      className={editing ? 'is-editing' : ''}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      minZoom={0.2}
      nodesDraggable={false}
      nodesConnectable={editing}
      edgesFocusable={false}
      deleteKeyCode={null}
      isValidConnection={(connection) =>
        connection.sourceHandle != null &&
        canConnect(
          workflow,
          connection.source,
          connection.sourceHandle,
          connection.target,
        )
      }
      onConnect={(connection) => {
        if (connection.sourceHandle == null) return;
        onConnect?.({
          from: connection.source,
          port: connection.sourceHandle,
          to: connection.target,
        });
      }}
      onNodeClick={(_event, node) =>
        onSelectNode(
          node.id === selectedNodeId && !editing ? undefined : node.id,
        )
      }
      onEdgeClick={(_event, edge) => {
        if (!editing) return;
        const ref = edge.data as unknown as EdgeRef;
        onSelectEdge?.({ id: edge.id, ...ref });
      }}
      onPaneClick={() => {
        onSelectNode(undefined);
        onSelectEdge?.(undefined);
      }}
      // Production builds drop React Flow's warnings, such as an edge that
      // cannot be drawn; keep them visible.
      onError={(code, text) => console.warn('React Flow ' + code + ': ' + text)}
      proOptions={{ hideAttribution: true }}
    >
      <FitToLayout width={layout.width} height={layout.height} />
      <Background gap={24} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
