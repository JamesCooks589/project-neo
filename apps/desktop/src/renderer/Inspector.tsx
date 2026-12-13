import type {
  RequestDefinition,
  ValidationIssue,
  Workflow,
  WorkflowNode,
} from '@project-neo/workflow-core';
import { nodeKindLabels } from '../shared/describe';
import {
  canRemove,
  connect,
  connectionTargets,
  disconnect,
  findNode,
  outputPorts,
  removeNode,
  setEntry,
  updateNode,
} from '../shared/edit';
import type { EdgeRef } from './Board';
import {
  IssueList,
  JsonField,
  NoteField,
  NumberField,
  TextField,
} from './Fields';

/**
 * Opens a saved request in the requests view. blocked says why it cannot be
 * opened right now, such as another request having unsaved changes.
 */
export interface RequestOpener {
  open(id: string): void;
  blocked(id: string): string | undefined;
}

/** Applies a new draft. Changes with the same key are undone together. */
export type ApplyEdit = (next: Workflow | undefined, key?: string) => void;

function Settings({
  node,
  requests,
  onNode,
  onOpenRequest,
}: {
  node: WorkflowNode;
  requests: RequestDefinition[];
  onNode(node: WorkflowNode, field: string): void;
  onOpenRequest?: RequestOpener | undefined;
}) {
  switch (node.type) {
    case 'request': {
      const known = requests.some((item) => item.id === node.requestRef.id);
      return (
        <>
          <label className="field">
            <span>Saved request</span>
            <select
              aria-label="Saved request"
              value={node.requestRef.id}
              onChange={(event) =>
                onNode(
                  { ...node, requestRef: { id: event.target.value } },
                  'request',
                )
              }
            >
              {known ? null : (
                <option value={node.requestRef.id}>
                  Missing: {node.requestRef.id}
                </option>
              )}
              {requests.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({item.method} {item.url.path})
                </option>
              ))}
            </select>
          </label>
          {known && onOpenRequest !== undefined ? (
            <button
              type="button"
              className="link"
              disabled={onOpenRequest.blocked(node.requestRef.id) !== undefined}
              title={onOpenRequest.blocked(node.requestRef.id)}
              onClick={() => onOpenRequest.open(node.requestRef.id)}
            >
              Open saved request
            </button>
          ) : null}
          <JsonField
            label="Bindings"
            value={node.bindings}
            onChange={(value) =>
              onNode(
                { ...node, bindings: value as typeof node.bindings },
                'bindings',
              )
            }
          />
        </>
      );
    }
    case 'condition':
    case 'assert':
      return (
        <JsonField
          label={node.type === 'condition' ? 'Condition' : 'Assertion'}
          value={node.predicate}
          onChange={(value) =>
            onNode(
              { ...node, predicate: value as typeof node.predicate },
              'predicate',
            )
          }
        />
      );
    case 'repeat':
      return (
        <>
          <NumberField
            label="Maximum iterations"
            value={node.maxIterations}
            min={1}
            onChange={(value) =>
              onNode({ ...node, maxIterations: value }, 'maxIterations')
            }
          />
          <NumberField
            label="Interval (ms)"
            value={node.intervalMs}
            min={0}
            onChange={(value) =>
              onNode({ ...node, intervalMs: value }, 'intervalMs')
            }
          />
          <JsonField
            label="Repeat until"
            value={node.until}
            onChange={(value) =>
              onNode({ ...node, until: value as typeof node.until }, 'until')
            }
          />
        </>
      );
    case 'end':
      return (
        <>
          <label className="field">
            <span>Outcome</span>
            <select
              aria-label="Outcome"
              value={node.outcome}
              onChange={(event) =>
                onNode(
                  {
                    ...node,
                    outcome: event.target.value as typeof node.outcome,
                  },
                  'outcome',
                )
              }
            >
              <option value="passed">Run passes</option>
              <option value="failed">Run fails</option>
            </select>
          </label>
          <TextField
            label="Reason"
            value={node.reason ?? ''}
            placeholder="Optional"
            onChange={(value) => {
              const { reason: _reason, ...rest } = node;
              onNode(
                value === '' ? rest : { ...rest, reason: value },
                'reason',
              );
            }}
          />
        </>
      );
    case 'return':
      return (
        <JsonField
          label="Returned value"
          value={node.value}
          onChange={(value) =>
            onNode({ ...node, value: value as typeof node.value }, 'value')
          }
        />
      );
  }
}

function StepInspector({
  workflow,
  nodeId,
  requests,
  issues,
  apply,
  onSelectNode,
  onOpenRequest,
}: {
  workflow: Workflow;
  nodeId: string;
  requests: RequestDefinition[];
  issues: ValidationIssue[];
  apply: ApplyEdit;
  onSelectNode(id: string | undefined): void;
  onOpenRequest?: RequestOpener | undefined;
}) {
  const found = findNode(workflow, nodeId)!;
  const { node, graph, ownerId } = found;
  const onNode = (next: WorkflowNode, field: string) =>
    apply(updateNode(workflow, next), field + ':' + node.id);
  const isEntry = graph.entryNodeId === node.id;
  const owner =
    ownerId === undefined ? 'the workflow' : 'the ' + ownerId + ' loop';

  return (
    <div className="inspector" data-testid="inspector">
      <header>
        <span className="kind">{nodeKindLabels[node.type]} step</span>
        <code>{node.id}</code>
      </header>
      <IssueList issues={issues} />
      <TextField
        label="Name"
        value={node.name ?? ''}
        placeholder={node.id}
        onChange={(value) => {
          const { name: _name, ...rest } = node;
          onNode(
            (value === '' ? rest : { ...rest, name: value }) as WorkflowNode,
            'name',
          );
        }}
      />
      <NoteField
        value={node.note}
        placeholder="Why this step is here"
        onChange={(note) => {
          const { note: _note, ...rest } = node;
          onNode(
            (note === undefined ? rest : { ...rest, note }) as WorkflowNode,
            'note',
          );
        }}
      />
      <Settings
        node={node}
        requests={requests}
        onNode={onNode}
        onOpenRequest={onOpenRequest}
      />

      {outputPorts[node.type].length === 0 ? null : (
        <fieldset className="outputs">
          <legend>Then</legend>
          {outputPorts[node.type].map((port) => {
            const current = graph.edges.find(
              (edge) => edge.from === node.id && edge.port === port,
            )?.to;
            const targets = connectionTargets(workflow, node.id, port);
            return (
              <label key={port} className="field inline">
                <span>{port} →</span>
                <select
                  aria-label={'Output ' + port}
                  value={current ?? ''}
                  onChange={(event) =>
                    apply(
                      event.target.value === ''
                        ? disconnect(workflow, node.id, port)
                        : connect(workflow, node.id, port, event.target.value),
                    )
                  }
                >
                  <option value="">Not connected</option>
                  {targets.map((target) => (
                    <option key={target.id} value={target.id}>
                      {target.name ?? target.id}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </fieldset>
      )}

      <div className="actions">
        {isEntry ? (
          <p className="muted">Runs of {owner} start here.</p>
        ) : (
          <button
            type="button"
            onClick={() => apply(setEntry(workflow, node.id))}
          >
            Start {owner} here
          </button>
        )}
        <button
          type="button"
          className="danger"
          disabled={!canRemove(workflow, node.id)}
          title={
            canRemove(workflow, node.id)
              ? undefined
              : 'A graph needs at least one step.'
          }
          onClick={() => {
            apply(removeNode(workflow, node.id));
            onSelectNode(undefined);
          }}
        >
          Delete step
        </button>
      </div>
    </div>
  );
}

function EdgeInspector({
  workflow,
  edge,
  apply,
  onClear,
}: {
  workflow: Workflow;
  edge: EdgeRef;
  apply: ApplyEdit;
  onClear(): void;
}) {
  const name = (id: string) => findNode(workflow, id)?.node.name ?? id;
  return (
    <div className="inspector" data-testid="inspector">
      <header>
        <span className="kind">Connection</span>
      </header>
      <p>
        <strong>{name(edge.from)}</strong> → <code>{edge.port}</code> →{' '}
        <strong>{name(edge.to)}</strong>
      </p>
      <div className="actions">
        <button
          type="button"
          className="danger"
          onClick={() => {
            apply(disconnect(workflow, edge.from, edge.port));
            onClear();
          }}
        >
          Delete connection
        </button>
      </div>
    </div>
  );
}

function WorkflowInspector({
  workflow,
  issues,
  apply,
  onDelete,
}: {
  workflow: Workflow;
  issues: ValidationIssue[];
  apply: ApplyEdit;
  onDelete(): void;
}) {
  return (
    <div className="inspector" data-testid="inspector">
      <header>
        <span className="kind">Workflow</span>
        <code>{workflow.id}</code>
      </header>
      <IssueList issues={issues} />
      <p className="muted">
        Select a step or connection to edit it. Drag from a step’s output to
        another step to connect them.
      </p>
      <TextField
        label="Workflow name"
        value={workflow.name}
        onChange={(name) => apply({ ...workflow, name }, 'workflow-name')}
      />
      <NoteField
        value={workflow.note}
        placeholder="What this workflow shows"
        onChange={(note) => {
          const { note: _note, ...rest } = workflow;
          apply(note === undefined ? rest : { ...rest, note }, 'workflow-note');
        }}
      />
      <NumberField
        label="Maximum run time (ms)"
        value={workflow.limits.maxRunDurationMs}
        min={1}
        onChange={(value) =>
          apply(
            {
              ...workflow,
              limits: { ...workflow.limits, maxRunDurationMs: value },
            },
            'limit-duration',
          )
        }
      />
      <NumberField
        label="Maximum step runs"
        value={workflow.limits.maxNodeInvocations}
        min={1}
        onChange={(value) =>
          apply(
            {
              ...workflow,
              limits: { ...workflow.limits, maxNodeInvocations: value },
            },
            'limit-invocations',
          )
        }
      />
      <JsonField
        label="Inputs"
        value={workflow.inputs}
        onChange={(inputs) =>
          apply({ ...workflow, inputs: inputs as Workflow['inputs'] }, 'inputs')
        }
      />
      <JsonField
        label="Required environment values"
        value={workflow.environmentRequirements}
        onChange={(value) =>
          apply(
            { ...workflow, environmentRequirements: value as string[] },
            'environment',
          )
        }
      />
      <div className="actions">
        <button type="button" className="danger" onClick={onDelete}>
          Delete workflow…
        </button>
      </div>
    </div>
  );
}

export function Inspector({
  workflow,
  requests,
  selectedNodeId,
  selectedEdge,
  issues,
  generalIssues,
  apply,
  onSelectNode,
  onClearEdge,
  onDeleteWorkflow,
  onOpenRequest,
}: {
  workflow: Workflow;
  requests: RequestDefinition[];
  selectedNodeId: string | undefined;
  selectedEdge: EdgeRef | undefined;
  issues: Map<string, ValidationIssue[]>;
  generalIssues: ValidationIssue[];
  apply: ApplyEdit;
  onSelectNode(id: string | undefined): void;
  onClearEdge(): void;
  onDeleteWorkflow(): void;
  onOpenRequest?: RequestOpener | undefined;
}) {
  const edgeExists =
    selectedEdge !== undefined &&
    findNode(workflow, selectedEdge.from)?.graph.edges.some(
      (edge) =>
        edge.from === selectedEdge.from &&
        edge.port === selectedEdge.port &&
        edge.to === selectedEdge.to,
    ) === true;
  return (
    <aside className="panel">
      {selectedNodeId !== undefined &&
      findNode(workflow, selectedNodeId) !== undefined ? (
        <StepInspector
          key={selectedNodeId}
          workflow={workflow}
          nodeId={selectedNodeId}
          requests={requests}
          issues={issues.get(selectedNodeId) ?? []}
          apply={apply}
          onSelectNode={onSelectNode}
          onOpenRequest={onOpenRequest}
        />
      ) : edgeExists ? (
        <EdgeInspector
          workflow={workflow}
          edge={selectedEdge}
          apply={apply}
          onClear={onClearEdge}
        />
      ) : (
        <WorkflowInspector
          workflow={workflow}
          issues={generalIssues}
          apply={apply}
          onDelete={onDeleteWorkflow}
        />
      )}
    </aside>
  );
}
