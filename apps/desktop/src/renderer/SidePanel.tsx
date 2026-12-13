import type { RunRecord, RunSummary } from '@project-neo/app-service';
import {
  describeProblem,
  type JsonValue,
  type RequestDefinition,
  type ValidationIssue,
  type Workflow,
} from '@project-neo/workflow-core';
import { nodeKindLabels, nodeTitle } from '../shared/describe';
import { findNode } from '../shared/edit';
import type { RunView, StepRun } from '../shared/run-state';
import { elapsed } from '../shared/step-result';
import type { EdgeRef } from './Board';
import {
  type ApplyEdit,
  EdgeSettings,
  type RequestOpener,
  StepSettings,
  WorkflowSettings,
} from './Inspector';
import { RunSteps, StatusBadge, StepResult } from './Results';

/** Runs the user started are the usual case, so only an agent's are marked. */
export function byAgent(run: RunSummary) {
  return run.startedBy === 'agent' ? ' · by an agent' : '';
}

/** What is shown for the workflow, and for a selected step. */
export type PanelTab = 'workflow' | 'run' | 'history';
export type StepTab = 'settings' | 'result';

/** The time, with the date unless it was today. */
export function when(iso: string | undefined) {
  if (iso === undefined) return 'earlier';
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString()
    : date.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
}

function History({
  runs,
  selectedRunId,
  onSelectRun,
}: {
  runs: RunSummary[];
  selectedRunId: string | undefined;
  onSelectRun(runId: string): void;
}) {
  if (runs.length === 0)
    return <p className="empty">Not run in this environment yet.</p>;
  return (
    <ul className="history" data-testid="history">
      {runs.map((run) => (
        <li key={run.runId}>
          <button
            type="button"
            className={run.runId === selectedRunId ? 'is-current' : ''}
            onClick={() => onSelectRun(run.runId)}
          >
            <StatusBadge status={run.status} />
            <span>{when(run.startedAt)}</span>
            <span className="muted">
              {elapsed(run.startedAt, run.finishedAt)}
              {byAgent(run)}
            </span>
            {run.problem === undefined ? null : (
              <small title={run.problem}>{run.problem}</small>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Tabs<Name extends string>({
  current,
  tabs,
  onTab,
}: {
  current: Name;
  tabs: { name: Name; label: string }[];
  onTab(name: Name): void;
}) {
  return (
    <div className="tabs" role="tablist" aria-label="Details">
      {tabs.map(({ name, label }) => (
        <button
          key={name}
          type="button"
          role="tab"
          aria-selected={current === name}
          onClick={() => onTab(name)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * The right-hand side: the selected step's settings and result, the selected
 * connection, or else the workflow, its run and its history.
 */
export function SidePanel({
  workflow,
  requests,
  issues,
  generalIssues,
  view,
  record,
  runs,
  tab,
  onTab,
  stepTab,
  onStepTab,
  selectedNodeId,
  selectedEdge,
  invocationId,
  apply,
  onSelectNode,
  onPickStepRun,
  onClearEdge,
  onSelectRun,
  onOpenRequest,
  environmentNames,
  outputs,
}: {
  workflow: Workflow;
  requests: RequestDefinition[];
  issues: Map<string, ValidationIssue[]>;
  generalIssues: ValidationIssue[];
  view: RunView | undefined;
  record: RunRecord | undefined;
  runs: RunSummary[];
  tab: PanelTab;
  onTab(tab: PanelTab): void;
  stepTab: StepTab;
  onStepTab(tab: StepTab): void;
  selectedNodeId: string | undefined;
  selectedEdge: EdgeRef | undefined;
  /** The turn of the selected step that was picked from the run. */
  invocationId: string | undefined;
  apply: ApplyEdit;
  onSelectNode(id: string | undefined): void;
  onPickStepRun(run: StepRun): void;
  onClearEdge(): void;
  onSelectRun(runId: string): void;
  onOpenRequest: RequestOpener;
  /** Values the current environment has. */
  environmentNames: string[];
  /** What each step gave in the last run, to choose fields from. */
  outputs: Map<string, JsonValue>;
}) {
  const nameOf = (id: string) =>
    nodeTitle(findNode(workflow, id)?.node ?? { id });
  const node =
    selectedNodeId === undefined
      ? undefined
      : findNode(workflow, selectedNodeId)?.node;
  if (node !== undefined)
    return (
      <aside className="panel" aria-label="Step">
        <header className="panel-head">
          <span>
            <span className="kind">{nodeKindLabels[node.type]}</span>
            <strong>{nodeTitle(node)}</strong>
          </span>
          <button
            type="button"
            className="icon"
            aria-label="Close step"
            title="Back to the workflow (Esc)"
            onClick={() => onSelectNode(undefined)}
          >
            ×
          </button>
        </header>
        <Tabs
          current={stepTab}
          tabs={[
            { name: 'settings', label: 'Settings' },
            { name: 'result', label: 'Result' },
          ]}
          onTab={onStepTab}
        />
        <div className="tab-body">
          {stepTab === 'settings' ? (
            <StepSettings
              key={node.id}
              workflow={workflow}
              nodeId={node.id}
              requests={requests}
              issues={issues.get(node.id) ?? []}
              apply={apply}
              onSelectNode={onSelectNode}
              onOpenRequest={onOpenRequest}
              environmentNames={environmentNames}
              outputs={outputs}
            />
          ) : (
            <>
              {node.note === undefined ? null : (
                <p className="step-about" data-testid="step-note">
                  {node.note}
                </p>
              )}
              <StepResult
                key={[view?.runId, node.id, invocationId].join()}
                node={node}
                view={view}
                record={record}
                invocationId={invocationId}
                nameOf={nameOf}
              />
            </>
          )}
        </div>
      </aside>
    );

  // Runs from before this was stored can still be explained.
  const problem =
    record?.problem ??
    (record?.report === undefined
      ? record?.error?.message
      : describeProblem(record.report));
  const edgeExists =
    selectedEdge !== undefined &&
    findNode(workflow, selectedEdge.from)?.graph.edges.some(
      (edge) =>
        edge.from === selectedEdge.from &&
        edge.port === selectedEdge.port &&
        edge.to === selectedEdge.to,
    ) === true;
  if (edgeExists)
    return (
      <aside className="panel" aria-label="Connection">
        <EdgeSettings
          workflow={workflow}
          edge={selectedEdge}
          apply={apply}
          onClear={onClearEdge}
        />
      </aside>
    );

  return (
    <aside className="panel" aria-label="Workflow">
      <Tabs
        current={tab}
        tabs={[
          { name: 'workflow', label: 'About' },
          { name: 'run', label: 'Run' },
          { name: 'history', label: 'History (' + runs.length + ')' },
        ]}
        onTab={onTab}
      />
      <div className="tab-body">
        {tab === 'workflow' ? (
          <WorkflowSettings
            key={workflow.id}
            workflow={workflow}
            issues={issues}
            generalIssues={generalIssues}
            apply={apply}
            onSelectNode={onSelectNode}
          />
        ) : tab === 'run' ? (
          <>
            {problem === undefined ? null : (
              <p className="problem send-section" data-testid="run-problem">
                {problem}
              </p>
            )}
            <RunSteps view={view} nameOf={nameOf} onPick={onPickStepRun} />
          </>
        ) : (
          <History
            runs={runs}
            selectedRunId={view?.runId}
            onSelectRun={onSelectRun}
          />
        )}
      </div>
    </aside>
  );
}
