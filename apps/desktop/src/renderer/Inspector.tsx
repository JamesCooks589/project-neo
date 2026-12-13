import { useState } from 'react';
import type {
  InputDeclaration,
  JsonValue,
  RequestDefinition,
  ValidationIssue,
  ValueSpec,
  Workflow,
  WorkflowNode,
} from '@project-neo/workflow-core';
import { nodeTitle, portLabel } from '../shared/describe';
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
import { literalText, readLiteral, stepsBefore } from '../shared/fields';
import { inputTypes, newInputName, renameInput } from '../shared/request-edit';
import type { EdgeRef } from './Board';
import { IssueList, NoteField, NumberField, TextField } from './Fields';
import { CheckEditor, ValuePicker, type ValueSources } from './ValuePicker';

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

/** One value for each input the request declares. */
function RequestValues({
  node,
  request,
  sources,
  onNode,
}: {
  node: Extract<WorkflowNode, { type: 'request' }>;
  request: RequestDefinition;
  sources: ValueSources;
  onNode(node: WorkflowNode, field: string): void;
}) {
  const declared = Object.entries(request.inputs);
  // Left over from another request, or an input since removed from this one.
  const extra = Object.keys(node.bindings).filter(
    (name) => !Object.hasOwn(request.inputs, name),
  );
  if (declared.length + extra.length === 0) return null;
  const set = (name: string, value?: ValueSpec) => {
    const { [name]: _old, ...others } = node.bindings;
    onNode(
      {
        ...node,
        bindings:
          value === undefined ? others : { ...node.bindings, [name]: value },
      },
      'bindings:' + name,
    );
  };
  return (
    <fieldset className="table-field" data-testid="request-values">
      <legend>Values to send</legend>
      {declared.map(([name, declaration]) => {
        const value = Object.hasOwn(node.bindings, name)
          ? node.bindings[name]
          : undefined;
        return (
          <div key={name} className="request-value">
            <div>
              <strong>{name}</strong>
              {value === undefined || declaration.required ? null : (
                <button
                  type="button"
                  className="link"
                  onClick={() => set(name)}
                >
                  Clear
                </button>
              )}
            </div>
            {value === undefined ? (
              <button
                type="button"
                className="link"
                onClick={() =>
                  set(name, {
                    kind: 'literal',
                    value: declaration.default ?? '',
                  })
                }
              >
                {declaration.default !== undefined
                  ? 'Uses ' + JSON.stringify(declaration.default) + ' – change'
                  : declaration.required
                    ? 'Needs a value – set it'
                    : 'Not sent – set it'}
              </button>
            ) : (
              <ValuePicker
                label={name}
                value={value}
                sources={sources}
                expected={declaration.type}
                onChange={(next) => set(name, next)}
              />
            )}
          </div>
        );
      })}
      {extra.map((name) => (
        <div key={name} className="request-value">
          <div>
            <strong>{name}</strong>
            <button type="button" className="link" onClick={() => set(name)}>
              Remove
            </button>
          </div>
          <small className="muted">This request has no such input.</small>
        </div>
      ))}
    </fieldset>
  );
}

function Settings({
  node,
  sources,
  requests,
  onNode,
  onOpenRequest,
}: {
  node: WorkflowNode;
  sources: ValueSources;
  requests: RequestDefinition[];
  onNode(node: WorkflowNode, field: string): void;
  onOpenRequest?: RequestOpener | undefined;
}) {
  switch (node.type) {
    case 'request': {
      const request = requests.find((item) => item.id === node.requestRef.id);
      const known = request !== undefined;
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
          {request === undefined ? null : (
            <RequestValues
              node={node}
              request={request}
              sources={sources}
              onNode={onNode}
            />
          )}
        </>
      );
    }
    case 'condition':
    case 'assert':
      return (
        <CheckEditor
          label={
            node.type === 'condition' ? 'Is this true?' : 'This must be true'
          }
          value={node.predicate}
          sources={sources}
          onChange={(predicate) => onNode({ ...node, predicate }, 'predicate')}
        />
      );
    case 'repeat':
      return (
        <>
          <NumberField
            label="Most times to repeat"
            value={node.maxIterations}
            min={1}
            onChange={(value) =>
              onNode({ ...node, maxIterations: value }, 'maxIterations')
            }
          />
          <NumberField
            label="Wait between rounds (ms)"
            value={node.intervalMs}
            min={0}
            onChange={(value) =>
              onNode({ ...node, intervalMs: value }, 'intervalMs')
            }
          />
          <CheckEditor
            label="Repeat until this is true"
            value={node.until}
            sources={sources}
            onChange={(until) => onNode({ ...node, until }, 'until')}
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
        <div className="field">
          <span>Value to hand back to the repeat</span>
          <ValuePicker
            label="Returned value"
            value={node.value}
            sources={sources}
            onChange={(value) => onNode({ ...node, value }, 'value')}
          />
        </div>
      );
  }
}

export function StepSettings({
  workflow,
  nodeId,
  requests,
  issues,
  apply,
  onSelectNode,
  onOpenRequest,
  environmentNames,
  outputs,
}: {
  workflow: Workflow;
  nodeId: string;
  requests: RequestDefinition[];
  issues: ValidationIssue[];
  apply: ApplyEdit;
  onSelectNode(id: string | undefined): void;
  onOpenRequest?: RequestOpener | undefined;
  environmentNames: string[];
  outputs: Map<string, JsonValue>;
}) {
  const found = findNode(workflow, nodeId)!;
  const { node, graph, ownerId } = found;
  const onNode = (next: WorkflowNode, field: string) =>
    apply(updateNode(workflow, next), field + ':' + node.id);
  const isEntry = graph.entryNodeId === node.id;
  const owner = ownerId === undefined ? 'the workflow' : 'each round';
  const repeated = outputs.get(nodeId);
  const sources: ValueSources = {
    steps: stepsBefore(workflow, nodeId),
    outputs,
    inputs: Object.keys(workflow.inputs),
    environment: environmentNames,
    inRepeat: ownerId !== undefined || node.type === 'repeat',
    ...(node.type === 'repeat'
      ? {
          roundResult: {
            output:
              repeated !== null &&
              typeof repeated === 'object' &&
              !Array.isArray(repeated)
                ? repeated['result']
                : undefined,
          },
        }
      : {}),
  };

  return (
    <div className="inspector" data-testid="inspector">
      <IssueList issues={issues} />
      <TextField
        label="Name"
        value={node.name ?? ''}
        placeholder={nodeTitle(node)}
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
        sources={sources}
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
                <span>{portLabel(port) ?? 'Next step'}</span>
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
                      {nodeTitle(target)}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </fieldset>
      )}

      <p className="muted">
        Other steps refer to this one as <code>{node.id}</code>.
      </p>
      <div className="actions">
        {isEntry ? (
          <p className="muted">
            {ownerId === undefined ? 'The workflow' : 'Each round'} starts here.
          </p>
        ) : (
          <button
            type="button"
            onClick={() => apply(setEntry(workflow, node.id))}
          >
            Start {owner} with this
          </button>
        )}
        <button
          type="button"
          className="danger"
          disabled={!canRemove(workflow, node.id)}
          title={
            canRemove(workflow, node.id)
              ? undefined
              : 'It is the only step there, and there must be one.'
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

export function EdgeSettings({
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
  const name = (id: string) =>
    nodeTitle(findNode(workflow, id)?.node ?? { id });
  const label = portLabel(edge.port);
  return (
    <div className="inspector" data-testid="inspector">
      <header>
        <span className="kind">Connection</span>
      </header>
      <p>
        After <strong>{name(edge.from)}</strong>
        {label === undefined ? '' : ', when ' + label}, go to{' '}
        <strong>{name(edge.to)}</strong>.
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

/** The default as it is typed, checked against the input's type. */
function DefaultField({
  name,
  declaration,
  onChange,
}: {
  name: string;
  declaration: InputDeclaration;
  onChange(value: JsonValue | undefined): void;
}) {
  const shown =
    declaration.default === undefined
      ? ''
      : literalText(declaration.default, declaration.type);
  const [text, setText] = useState(shown);
  const same =
    text === ''
      ? declaration.default === undefined
      : JSON.stringify(readLiteral(text, declaration.type)) ===
        JSON.stringify(declaration.default);
  return (
    <input
      aria-label={'Default for ' + name}
      placeholder="Asked for when run"
      value={same ? text : shown}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        onChange(next === '' ? undefined : readLiteral(next, declaration.type));
      }}
    />
  );
}

/** Values the workflow is given each time it runs. */
function WorkflowInputs({
  workflow,
  apply,
}: {
  workflow: Workflow;
  apply: ApplyEdit;
}) {
  const entries = Object.entries(workflow.inputs);
  const set = (name: string, declaration: InputDeclaration, key?: string) =>
    apply(
      {
        ...workflow,
        inputs: { ...workflow.inputs, [name]: declaration },
      },
      key,
    );
  return (
    <fieldset className="table-field" data-testid="workflow-inputs">
      <legend>Inputs</legend>
      <p className="muted">
        Values you give the workflow each time it runs, for its steps to use.
      </p>
      {entries.map(([name, declaration], index) => {
        const { default: _default, ...rest } = declaration;
        return (
          <div key={index} className="workflow-input">
            <input
              aria-label={'Input ' + (index + 1) + ' name'}
              value={name}
              onChange={(event) =>
                apply(
                  renameInput(workflow, name, event.target.value),
                  'input:' + index,
                )
              }
            />
            <select
              aria-label={'Input ' + (index + 1) + ' type'}
              value={declaration.type}
              onChange={(event) =>
                set(name, {
                  ...rest,
                  type: event.target.value as InputDeclaration['type'],
                })
              }
            >
              {inputTypes.map((type) => (
                <option key={type} value={type}>
                  {type === 'string' ? 'text' : type}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="icon"
              aria-label={'Remove input ' + name}
              onClick={() =>
                apply({
                  ...workflow,
                  inputs: Object.fromEntries(
                    entries.filter(([other]) => other !== name),
                  ),
                })
              }
            >
              ×
            </button>
            <DefaultField
              key={declaration.type}
              name={name}
              declaration={declaration}
              onChange={(value) =>
                set(
                  name,
                  value === undefined
                    ? { ...rest, required: true }
                    : { ...rest, required: false, default: value },
                  'input-default:' + name,
                )
              }
            />
          </div>
        );
      })}
      <button
        type="button"
        className="link"
        onClick={() =>
          set(newInputName(workflow), { type: 'string', required: true })
        }
      >
        Add input
      </button>
    </fieldset>
  );
}

export function WorkflowSettings({
  workflow,
  issues,
  generalIssues,
  apply,
  onSelectNode,
}: {
  workflow: Workflow;
  issues: Map<string, ValidationIssue[]>;
  generalIssues: ValidationIssue[];
  apply: ApplyEdit;
  onSelectNode(id: string | undefined): void;
}) {
  return (
    <div className="inspector" data-testid="inspector">
      {generalIssues.length + issues.size === 0 ? null : (
        <section className="to-fix" data-testid="to-fix">
          <strong>To fix before it can run</strong>
          {[generalIssues, ...issues.values()]
            .flat()
            .some((issue) => issue.code === 'UNDECLARED_ENVIRONMENT') ? (
            // Every change lists what is used, so this only has to be one.
            <button type="button" onClick={() => apply(workflow)}>
              List the environment values it uses
            </button>
          ) : null}
          <IssueList issues={generalIssues} />
          {[...issues].map(([id, found]) => (
            <div key={id}>
              <button
                type="button"
                className="link"
                onClick={() => onSelectNode(id)}
              >
                {nodeTitle(findNode(workflow, id)?.node ?? { id })}
              </button>
              <IssueList issues={found} />
            </div>
          ))}
        </section>
      )}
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
      <WorkflowInputs workflow={workflow} apply={apply} />
      <details>
        <summary>Limits</summary>
        <div className="limits">
          <p className="muted">
            A run that goes past these is stopped, so a mistake cannot call your
            API forever.
          </p>
          <NumberField
            label="Longest run (ms)"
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
            label="Most steps in a run, counting repeats"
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
        </div>
      </details>
    </div>
  );
}
