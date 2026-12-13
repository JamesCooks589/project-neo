import {
  type CSSProperties,
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
  NodeResizeControl,
  Panel,
  Position,
  ReactFlow,
  ResizeControlVariant,
  useConnection,
  useReactFlow,
  useUpdateNodeInternals,
} from '@xyflow/react';
import type { Arrangement } from '@project-neo/app-service';
import type {
  RequestDefinition,
  ValidationIssue,
  Workflow,
  WorkflowNode,
} from '@project-neo/workflow-core';
import {
  describeNode,
  nodeKindLabels,
  nodeTitle,
  portLabel,
  statusLabels,
} from '../shared/describe';
import {
  canConnect,
  defaultPlace,
  findNode,
  type NodeType,
  outputPorts,
  type StepPlace,
  typesAt,
} from '../shared/edit';
import {
  arrangementOf,
  type BoardLayout,
  boxOf,
  detours,
  dropNode,
  type FlowDirection,
  layoutWorkflow,
  moveNode,
  openingView,
  type Point,
  resizeNode,
  roundedPath,
  titleLines,
  type View,
  widthLimits,
} from '../shared/layout';
import { issueText } from '../shared/issues';
import type { NodeRunState, RunView } from '../shared/run-state';
import { AddStep } from './AddStep';

type StepData = {
  node: WorkflowNode;
  direction: FlowDirection;
  /** What it does, in one line. */
  summary: string;
  state: NodeRunState | undefined;
  selected: boolean;
  /** Whether the workflow, or the repeat it is in, starts with this step. */
  entry: boolean;
  /** The repeat it is in, if any. */
  ownerId: string | undefined;
  /** Outputs that lead nowhere yet, each offering to add a step. */
  open: string[];
  onAdd(place: StepPlace, button: HTMLElement): void;
  issues: ValidationIssue[];
  width: number;
  /** Widens the step while its edge is dragged; done on letting go. */
  onWidth(id: string, width: number, done: boolean): void;
};
type StepNode = Node<StepData, 'step' | 'repeat'>;

const entry = (direction: FlowDirection) =>
  direction === 'down' ? Position.Top : Position.Left;
const exit = (direction: FlowDirection) =>
  direction === 'down' ? Position.Bottom : Position.Right;

/** Drafts may hold settings that are not valid yet; never let them crash. */
function summarize(
  node: WorkflowNode,
  request: RequestDefinition | undefined,
  nameOf: (id: string) => string,
) {
  try {
    return describeNode(node, request, nameOf);
  } catch {
    return 'Settings need attention';
  }
}

function StatusBadge({ state }: { state: NodeRunState | undefined }) {
  if (state === undefined) return null;
  return (
    <span className={'badge status-' + state.status}>
      {statusLabels[state.status]}
      {state.invocations > 1 ? ' ×' + state.invocations : ''}
    </span>
  );
}

function Markers({ data }: { data: StepData }) {
  return (
    <>
      {data.entry ? (
        <span
          className="badge start"
          title={
            data.node.type === 'repeat' || data.direction === 'down'
              ? 'Runs start here'
              : 'Each round starts here'
          }
        >
          Start
        </span>
      ) : null}
      {data.issues.length === 0 ? null : (
        <span
          className="badge issue"
          title={data.issues.map(issueText).join('\n')}
        >
          {data.issues.length} to fix
        </span>
      )}
    </>
  );
}

/**
 * The target handle. While a connection is being drawn it covers the whole
 * step, so it can be dropped anywhere on it. Otherwise it lets the mouse
 * through, so the step can be selected and dragged.
 */
function DropTarget({ direction }: { direction: FlowDirection }) {
  const connecting = useConnection((connection) => connection.inProgress);
  return (
    <Handle
      type="target"
      className="drop-target"
      position={entry(direction)}
      isConnectableStart={false}
      style={connecting ? undefined : { pointerEvents: 'none' }}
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
  }, [update, id, data.direction, data.width, ports]);
}

/** Opens the list of steps to add, at one place in the flow. */
function AddHere({
  label,
  place,
  text,
  className,
  style,
  testId,
  onAdd,
}: {
  label: string;
  place: StepPlace;
  text?: string | undefined;
  className: string;
  style?: CSSProperties;
  testId: string;
  onAdd: StepData['onAdd'];
}) {
  return (
    <button
      type="button"
      className={'add-here nodrag nopan ' + className}
      style={style}
      aria-label={label}
      title={label}
      data-testid={testId}
      onClick={(event) => {
        event.stopPropagation();
        onAdd(place, event.currentTarget);
      }}
    >
      {text === undefined ? null : <span>{text}</span>}+
    </button>
  );
}

/**
 * One source handle per output port, spread along the step's exit side, and
 * a button to add a step after each one that leads nowhere yet.
 */
function Ports({ data }: { data: StepData }) {
  const ports = outputPorts[data.node.type];
  return ports.map((port, index) => {
    const offset = ((index + 1) / (ports.length + 1)) * 100 + '%';
    const style: CSSProperties =
      data.direction === 'down' ? { left: offset } : { top: offset };
    const label = portLabel(port);
    return (
      <Fragment key={port}>
        <Handle
          id={port}
          type="source"
          position={exit(data.direction)}
          style={style}
          title={
            'Drag to the step that comes next' +
            (label === undefined ? '' : ' when ' + label)
          }
          data-testid={'port-' + data.node.id + '-' + port}
        />
        {data.open.includes(port) ? (
          <AddHere
            label={
              'Add a step after ' +
              nodeTitle(data.node) +
              (label === undefined ? '' : ', when ' + label)
            }
            place={{ from: data.node.id, port }}
            text={label}
            className={'after ' + data.direction}
            style={style}
            testId={'add-after-' + data.node.id + '-' + port}
            onAdd={data.onAdd}
          />
        ) : null}
      </Fragment>
    );
  });
}

/** Adds a step ahead of the one the workflow, or a repeat, starts with. */
function AddFirst({ data }: { data: StepData }) {
  return data.entry ? (
    <AddHere
      label={'Add a step before ' + nodeTitle(data.node)}
      place={{ startOf: data.ownerId }}
      className={'before ' + data.direction}
      testId={'add-before-' + data.node.id}
      onAdd={data.onAdd}
    />
  ) : null;
}

/** The right edge, dragged to make room for long text. */
function WidthHandle({ id, data }: { id: string; data: StepData }) {
  return (
    <NodeResizeControl
      nodeId={id}
      position={Position.Right}
      variant={ResizeControlVariant.Line}
      className="width-handle"
      minWidth={widthLimits.min}
      maxWidth={data.node.type === 'repeat' ? 10_000 : widthLimits.max}
      onResize={(_event, { width }) => data.onWidth(id, width, false)}
      onResizeEnd={(_event, { width }) => data.onWidth(id, width, true)}
    />
  );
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
  const { node, state } = data;
  const title = nodeTitle(node);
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
      <AddFirst data={data} />
      <div className="step-head">
        <span className="kind">{nodeKindLabels[node.type]}</span>
        <Markers data={data} />
        <StatusBadge state={state} />
      </div>
      <div
        className="step-title"
        title={title}
        style={{ WebkitLineClamp: titleLines(title, data.width) }}
      >
        {title}
      </div>
      <div className="step-detail" title={data.summary}>
        {data.summary}
      </div>
      <Note node={node} />
      <WidthHandle id={id} data={data} />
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
      <AddFirst data={data} />
      <div className="repeat-head">
        <span className="kind">Repeat</span>
        <span className="repeat-title">{nodeTitle(node)}</span>
        <Markers data={data} />
        {state?.iteration === undefined ? null : (
          <span className="badge status-running" data-testid="iteration">
            Round {state.iteration} of {state.maxIterations ?? '?'}
          </span>
        )}
        <StatusBadge state={state} />
      </div>
      <div className="repeat-detail" title={data.summary}>
        {data.summary}
      </div>
      <Note node={node} />
      <WidthHandle id={id} data={data} />
      <Ports data={data} />
    </div>
  );
}

const nodeTypes = { step: StepCard, repeat: RepeatGroup };

type FlowEdge = Edge<
  {
    from: string;
    port: string;
    to: string;
    onAdd: StepData['onAdd'];
    /** Corners to go around, when the direct way is behind other steps. */
    around: Point[] | undefined;
  },
  'flow'
>;

/** A connection, with a button to add a step along it. */
function Connection(props: EdgeProps<FlowEdge>) {
  const { id, data, markerEnd } = props;
  const [direct, middleX, middleY] = getBezierPath(props);
  const around = data?.around;
  const [, out, back] = around ?? [];
  const path =
    around === undefined
      ? direct
      : roundedPath([
          { x: props.sourceX, y: props.sourceY },
          ...around,
          { x: props.targetX, y: props.targetY },
        ]);
  const x = out && back ? (out.x + back.x) / 2 : middleX;
  const y = out && back ? (out.y + back.y) / 2 : middleY;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        {...(markerEnd === undefined ? {} : { markerEnd })}
      />
      {data === undefined ? null : (
        <EdgeLabelRenderer>
          <div
            className="edge-label"
            style={{
              transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
            }}
          >
            {portLabel(data.port)}
            <AddHere
              label="Add a step here"
              place={{ from: data.from, port: data.port }}
              className="between"
              testId={'add-between-' + data.from + '-' + data.port}
              onAdd={data.onAdd}
            />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const edgeTypes = { flow: Connection };

/**
 * Shows a workflow when it is opened, tidied up or given a new amount of
 * room, unless the user has moved the view. Where not all of it fits, it
 * follows a run from step to step and shows a step that is selected.
 */
function FitToLayout({
  layout,
  steps,
  tidied,
  runId,
  reachedId,
  selectedId,
}: {
  layout: BoardLayout;
  steps: string;
  tidied: number;
  runId: string | undefined;
  /** The step the run on the board has got to. */
  reachedId: string | undefined;
  selectedId: string | undefined;
}) {
  const { setViewport, getViewport } = useReactFlow();
  const fitted = useRef<View>(undefined);
  const lastTidied = useRef(tidied);
  const lastSize = useRef('');
  const latest = useRef(layout);
  latest.current = layout;
  const moved = () => {
    const now = getViewport();
    const last = fitted.current;
    return (
      last !== undefined &&
      (Math.abs(now.x - last.x) > 1 ||
        Math.abs(now.y - last.y) > 1 ||
        Math.abs(now.zoom - last.zoom) > 0.001)
    );
  };
  const go = (view: View) => {
    fitted.current = { x: view.x, y: view.y, zoom: view.zoom };
    void setViewport(fitted.current);
  };
  useEffect(() => {
    const pane = document.querySelector('.react-flow');
    if (pane === null) return;
    const fit = () => {
      const size = pane.clientWidth + ' ' + pane.clientHeight;
      const resized = size !== lastSize.current;
      lastSize.current = size;
      const tidying = lastTidied.current !== tidied;
      lastTidied.current = tidied;
      if (!tidying && moved()) return;
      const last = fitted.current;
      const next = openingView(
        latest.current,
        { width: pane.clientWidth, height: pane.clientHeight },
        largestZoom,
      );
      if (last !== undefined && !tidying && !resized) {
        const { x, y, width, height } = latest.current;
        const visible =
          x * last.zoom + last.x >= 0 &&
          y * last.zoom + last.y >= 0 &&
          (x + width) * last.zoom + last.x <= pane.clientWidth &&
          (y + height) * last.zoom + last.y <= pane.clientHeight;
        // One that has to be scrolled stays where it was scrolled to.
        if (visible || !next.whole) return;
      }
      const scrolled =
        last !== undefined &&
        !tidying &&
        !next.whole &&
        last.zoom === next.zoom;
      go(scrolled ? { ...next, y: last.y } : next);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    fit();
    return () => observer.disconnect();
  }, [setViewport, getViewport, steps, tidied]);

  /** Scrolls only as needed, and only when the step's middle is out of view. */
  const reveal = (id: string) => {
    const pane = document.querySelector('.react-flow');
    const box = boxOf(latest.current, id);
    if (pane === null || box === undefined) return;
    const now = getViewport();
    const x = (box.x + box.width / 2) * now.zoom + now.x;
    const y = (box.y + box.height / 2) * now.zoom + now.y;
    const across = x >= 0 && x <= pane.clientWidth;
    const down = y >= 0 && y <= pane.clientHeight;
    if (across && down) return;
    go({
      zoom: now.zoom,
      x: across ? now.x : now.x + pane.clientWidth / 2 - x,
      // Leaves more room below, where the steps that follow are.
      y: down ? now.y : now.y + pane.clientHeight / 3 - y,
    });
  };
  // A run is followed from its start, until the user looks elsewhere or at
  // one step in particular.
  useEffect(() => {
    if (runId !== undefined) fitted.current = getViewport();
  }, [runId]);
  useEffect(() => {
    if (reachedId !== undefined && selectedId === undefined && !moved())
      reveal(reachedId);
  }, [runId, reachedId]);
  useEffect(() => {
    if (selectedId !== undefined) reveal(selectedId);
  }, [selectedId]);
  return null;
}

export interface EdgeRef {
  from: string;
  port: string;
  to: string;
}

const largestZoom = 1.2;
const noIssues: ValidationIssue[] = [];

/** A step being added: where in the flow, and where on screen it was asked. */
interface Adding {
  place: StepPlace;
  at: { x: number; y: number };
  /** Set when a connection was dropped on the board, to put the step there. */
  drop?: { x: number; y: number };
}

export function Board({
  workflow,
  requests,
  view,
  selectedNodeId,
  onSelectNode,
  issues,
  selectedEdgeId,
  onSelectEdge,
  onConnect,
  onInsert,
  onNewRequest,
  arrangement,
  onArrange,
}: {
  workflow: Workflow;
  requests: RequestDefinition[];
  view: RunView | undefined;
  selectedNodeId: string | undefined;
  onSelectNode(id: string | undefined): void;
  issues: Map<string, ValidationIssue[]>;
  selectedEdgeId: string | undefined;
  onSelectEdge(edge: EdgeRef & { id: string }): void;
  onConnect(edge: EdgeRef): void;
  /** Adds a step and returns its ID, or undefined when it does not fit. */
  onInsert(
    type: NodeType,
    place: StepPlace,
    request: RequestDefinition | undefined,
  ): string | undefined;
  onNewRequest(): void;
  /** Where steps were put by hand, if any were. */
  arrangement: Arrangement | undefined;
  /** Keeps where steps are now; undefined goes back to the tidy layout. */
  onArrange(arrangement: Arrangement | undefined): void;
}) {
  // Follows the mouse during a drag, and is handed over when it ends.
  const [moving, setMoving] = useState<Arrangement>();
  const [tidied, setTidied] = useState(0);
  const layout = useMemo(
    () => layoutWorkflow(workflow, moving ?? arrangement),
    [workflow, moving, arrangement],
  );
  // Several changes can arrive before the next render, so they build on this.
  const gesture = useRef<Arrangement>(undefined);
  const change = (
    work: (current: Arrangement) => Arrangement,
    done = false,
  ) => {
    // Every step keeps its place, not only the one being moved.
    const next = work(gesture.current ?? arrangementOf(layout));
    gesture.current = done ? undefined : next;
    setMoving(done ? undefined : next);
    if (done) onArrange(next);
  };
  const move = (dragged: StepNode[], done = false) =>
    change(
      (current) =>
        dragged.reduce(
          (all, { id, position }) => moveNode(all, layout, id, position),
          current,
        ),
      done,
    );
  const host = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<StepNode, FlowEdge>>(undefined);
  const [adding, setAdding] = useState<Adding>();
  const within = (x: number, y: number) => {
    const box = host.current!.getBoundingClientRect();
    return { x: x - box.left, y: y - box.top };
  };
  const startAdding = (place: StepPlace, button: HTMLElement) => {
    const box = button.getBoundingClientRect();
    setAdding({ place, at: within(box.left, box.bottom + 4) });
  };
  const add = (type: NodeType, request?: RequestDefinition) => {
    if (adding === undefined) return;
    const { place, drop } = adding;
    setAdding(undefined);
    const id = onInsert(type, place, request);
    if (id === undefined || drop === undefined) return;
    const owner =
      'from' in place ? findNode(workflow, place.from)?.ownerId : place.startOf;
    onArrange(dropNode(layout, id, owner, drop));
  };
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

  const connected = useMemo(
    () => new Set(layout.edges.map((edge) => edge.source + ':' + edge.port)),
    [layout],
  );

  const nameOf = (id: string) =>
    nodeTitle(layout.nodes.find((item) => item.id === id)?.node ?? { id });
  const nodes: StepNode[] = layout.nodes.map((item) => ({
    id: item.id,
    type: item.node.type === 'repeat' ? 'repeat' : 'step',
    position: { x: item.x, y: item.y },
    width: item.width,
    height: item.height,
    // React Flow forgets where a step's handles are, and stops drawing its
    // connections, whenever it is given the step without a measured size.
    measured: { width: item.width, height: item.height },
    ...(item.parentId === undefined ? {} : { parentId: item.parentId }),
    data: {
      node: item.node,
      direction: item.direction,
      summary: summarize(
        item.node,
        item.node.type === 'request'
          ? byId.get(item.node.requestRef.id)
          : undefined,
        nameOf,
      ),
      state: view?.nodes[item.id],
      selected: item.id === selectedNodeId,
      entry: entries.has(item.id),
      ownerId: item.parentId,
      open: outputPorts[item.node.type].filter(
        (port) => !connected.has(item.id + ':' + port),
      ),
      onAdd: startAdding,
      issues: issues.get(item.id) ?? noIssues,
      width: item.width,
      onWidth: (id, width, done) =>
        change((current) => resizeNode(current, id, width), done),
    },
  }));

  const running = view?.status === 'running';
  // The events say where a run got to even when it was too quick to be drawn
  // on the way. A repeat only starts and ends around the steps in it.
  const reachedId = useMemo(
    () =>
      view?.events.findLast(
        (event) =>
          event.type === 'node.started' &&
          layout.nodes.some(
            (item) => item.id === event.nodeId && item.node.type !== 'repeat',
          ),
      )?.nodeId,
    [view?.events, layout],
  );
  const around = useMemo(
    () => detours(layout, (node) => outputPorts[node.type]),
    [layout],
  );
  const edges: FlowEdge[] = layout.edges.map((edge) => {
    const taken = view?.takenEdges.includes(edge.id) ?? false;
    const selected = edge.id === selectedEdgeId;
    return {
      id: edge.id,
      type: 'flow',
      source: edge.source,
      sourceHandle: edge.port,
      target: edge.target,
      className:
        (taken ? 'is-taken' : view === undefined ? '' : 'is-untaken') +
        (selected ? ' is-selected' : ''),
      animated: taken && running,
      // Keep edges inside repeat groups above the group's background.
      zIndex: 1,
      markerEnd: { type: MarkerType.ArrowClosed },
      data: {
        from: edge.source,
        port: edge.port,
        to: edge.target,
        onAdd: startAdding,
        around: around.get(edge.id),
      },
    };
  });

  return (
    <div className="board-host" ref={host}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={(instance) => {
          flow.current = instance;
        }}
        minZoom={0.2}
        // The wheel scrolls; with Ctrl, or by pinching, it zooms.
        panOnScroll
        nodesDraggable
        nodeDragThreshold={4}
        onNodeDrag={(_event, _node, dragged) => move(dragged)}
        onNodeDragStop={(_event, _node, dragged) => move(dragged, true)}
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
          onConnect({
            from: connection.source,
            port: connection.sourceHandle,
            to: connection.target,
          });
        }}
        onConnectEnd={(event, connection) => {
          // Let go over the board rather than a step: add one there.
          const from = connection.fromHandle;
          if (
            connection.toNode !== null ||
            from?.type !== 'source' ||
            from.id == null ||
            !(event instanceof MouseEvent)
          )
            return;
          const drop = flow.current?.screenToFlowPosition({
            x: event.clientX,
            y: event.clientY,
          });
          setAdding({
            place: { from: from.nodeId, port: from.id },
            at: within(event.clientX, event.clientY),
            ...(drop === undefined ? {} : { drop }),
          });
        }}
        onNodeClick={(_event, node) => onSelectNode(node.id)}
        onEdgeClick={(_event, edge) => {
          if (edge.data === undefined) return;
          const { from, port, to } = edge.data;
          onSelectEdge({ id: edge.id, from, port, to });
        }}
        onPaneClick={() => onSelectNode(undefined)}
        // Production builds drop React Flow's warnings, such as an edge that
        // cannot be drawn; keep them visible.
        onError={(code, text) =>
          console.warn('React Flow ' + code + ': ' + text)
        }
        proOptions={{ hideAttribution: true }}
      >
        <FitToLayout
          layout={layout}
          steps={layout.nodes
            .map((item) => item.id)
            .sort()
            .join(' ')}
          tidied={tidied}
          runId={view?.runId}
          reachedId={reachedId}
          selectedId={selectedNodeId}
        />
        <Panel position="top-left">
          <button
            type="button"
            className="board-button"
            title={
              selectedNodeId === undefined
                ? 'Add a step to the workflow'
                : 'Add a step next to the selected one'
            }
            onClick={(event) =>
              startAdding(
                defaultPlace(workflow, selectedNodeId),
                event.currentTarget,
              )
            }
          >
            + Add step
          </button>
        </Panel>
        {arrangement === undefined ? null : (
          <Panel position="top-right">
            <button
              type="button"
              className="board-button"
              title="Put every step back in the automatic layout"
              onClick={() => {
                onArrange(undefined);
                setTidied(tidied + 1);
              }}
            >
              Tidy up
            </button>
          </Panel>
        )}
        <Background gap={24} />
        <Controls
          showInteractive={false}
          fitViewOptions={{ maxZoom: largestZoom, padding: '36px' }}
        />
      </ReactFlow>
      {adding === undefined ? null : (
        <AddStep
          at={adding.at}
          types={typesAt(workflow, adding.place)}
          requests={requests}
          onAdd={add}
          onNewRequest={() => {
            setAdding(undefined);
            onNewRequest();
          }}
          onClose={() => setAdding(undefined)}
        />
      )}
    </div>
  );
}
