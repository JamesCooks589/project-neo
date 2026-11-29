import { useEffect, useMemo } from 'react';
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
} from '@xyflow/react';
import type {
  RequestDefinition,
  Workflow,
  WorkflowNode,
} from '@project-neo/workflow-core';
import { describeNode, nodeKindLabels } from '../shared/describe';
import { type FlowDirection, layoutWorkflow } from '../shared/layout';
import type { NodeRunState, RunView } from '../shared/run-state';

type StepData = {
  node: WorkflowNode;
  direction: FlowDirection;
  request: RequestDefinition | undefined;
  state: NodeRunState | undefined;
  selected: boolean;
};
type StepNode = Node<StepData, 'step' | 'repeat'>;

const entry = (direction: FlowDirection) =>
  direction === 'down' ? Position.Top : Position.Left;
const exit = (direction: FlowDirection) =>
  direction === 'down' ? Position.Bottom : Position.Right;

function StatusBadge({ state }: { state: NodeRunState | undefined }) {
  if (state === undefined) return null;
  return (
    <span className={'badge status-' + state.status}>
      {state.status}
      {state.invocations > 1 ? ' ×' + state.invocations : ''}
    </span>
  );
}

function StepCard({ id, data }: NodeProps<StepNode>) {
  const { node, request, state } = data;
  const status = state?.status ?? 'idle';
  return (
    <div
      className={
        'step kind-' +
        node.type +
        (node.type === 'end' ? ' outcome-' + node.outcome : '') +
        ' is-' +
        status +
        (data.selected ? ' is-selected' : '')
      }
      data-testid={'node-' + id}
      data-status={status}
    >
      <Handle type="target" position={entry(data.direction)} />
      <div className="step-head">
        <span className="kind">{nodeKindLabels[node.type]}</span>
        <StatusBadge state={state} />
      </div>
      <div className="step-title" title={id}>
        {node.name ?? id}
      </div>
      <div className="step-detail">{describeNode(node, request)}</div>
      {node.type === 'end' || node.type === 'return' ? null : (
        <Handle type="source" position={exit(data.direction)} />
      )}
    </div>
  );
}

function RepeatGroup({ id, data }: NodeProps<StepNode>) {
  const { node, state } = data;
  const status = state?.status ?? 'idle';
  return (
    <div
      className={'repeat is-' + status + (data.selected ? ' is-selected' : '')}
      data-testid={'node-' + id}
      data-status={status}
    >
      <Handle type="target" position={entry(data.direction)} />
      <div className="repeat-head">
        <span className="kind">Repeat</span>
        <span className="repeat-title">{node.name ?? id}</span>
        {state?.iteration === undefined ? null : (
          <span className="badge status-running" data-testid="iteration">
            iteration {state.iteration}/{state.maxIterations ?? '?'}
          </span>
        )}
        <StatusBadge state={state} />
      </div>
      <div className="repeat-detail">{describeNode(node)}</div>
      <Handle type="source" position={exit(data.direction)} />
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

export function Board({
  workflow,
  requests,
  view,
  selectedNodeId,
  onSelectNode,
}: {
  workflow: Workflow;
  requests: RequestDefinition[];
  view: RunView | undefined;
  selectedNodeId: string | undefined;
  onSelectNode(id: string | undefined): void;
}) {
  const layout = useMemo(() => layoutWorkflow(workflow), [workflow]);
  const byId = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  );

  const nodes: StepNode[] = layout.nodes.map((item) => ({
    id: item.id,
    type: item.node.type === 'repeat' ? 'repeat' : 'step',
    position: { x: item.x, y: item.y },
    width: item.width,
    height: item.height,
    ...(item.parentId === undefined
      ? {}
      : { parentId: item.parentId, extent: 'parent' as const }),
    draggable: false,
    connectable: false,
    data: {
      node: item.node,
      direction: item.direction,
      request:
        item.node.type === 'request'
          ? byId.get(item.node.requestRef.id)
          : undefined,
      state: view?.nodes[item.id],
      selected: item.id === selectedNodeId,
    },
  }));

  const running = view?.status === 'running';
  const edges: Edge[] = layout.edges.map((edge) => {
    const taken = view?.takenEdges.includes(edge.id) ?? false;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      label: edge.port,
      className: taken ? 'is-taken' : view === undefined ? '' : 'is-untaken',
      animated: taken && running,
      // Keep edges inside repeat groups above the group's background.
      zIndex: 1,
      markerEnd: { type: MarkerType.ArrowClosed },
      selectable: false,
    };
  });

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      minZoom={0.2}
      nodesDraggable={false}
      nodesConnectable={false}
      edgesFocusable={false}
      onNodeClick={(_event, node) =>
        onSelectNode(node.id === selectedNodeId ? undefined : node.id)
      }
      onPaneClick={() => onSelectNode(undefined)}
      proOptions={{ hideAttribution: true }}
    >
      <FitToLayout width={layout.width} height={layout.height} />
      <Background gap={24} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
