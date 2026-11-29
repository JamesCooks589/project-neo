import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Environment,
  RunRecord,
  RunSummary,
} from '@project-neo/app-service';
import type {
  ValidationIssue,
  Workflow,
  WorkflowBundle,
} from '@project-neo/workflow-core';
import {
  applyEvent,
  emptyRunView,
  type RunView,
  viewFromRecord,
} from '../shared/run-state';
import { ApiCallError, api, onServiceEvent } from './api';
import { Board } from './Board';
import { Panel, type PanelTab } from './Panel';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [workflowId, setWorkflowId] = useState<string>();
  const [bundle, setBundle] = useState<WorkflowBundle>();
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [environmentId, setEnvironmentId] = useState<string>();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [view, setView] = useState<RunView>();
  const [record, setRecord] = useState<RunRecord>();
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [tab, setTab] = useState<PanelTab>('events');
  const [error, setError] = useState<string>();
  const [starting, setStarting] = useState(false);

  // Event handlers read the latest selection without resubscribing.
  const current = useRef({ workflowId, runId: view?.runId });
  current.current = { workflowId, runId: view?.runId };

  const workflow = workflows.find((item) => item.id === workflowId);

  const loadLibrary = useCallback(async () => {
    const [nextWorkflows, nextEnvironments] = await Promise.all([
      api.listWorkflows(),
      api.listEnvironments(),
    ]);
    setWorkflows(nextWorkflows);
    setEnvironments(nextEnvironments);
    setWorkflowId((id) =>
      id !== undefined && nextWorkflows.some((item) => item.id === id)
        ? id
        : nextWorkflows[0]?.id,
    );
    setEnvironmentId((id) =>
      id !== undefined && nextEnvironments.some((item) => item.id === id)
        ? id
        : nextEnvironments[0]?.id,
    );
  }, []);

  const loadWorkflow = useCallback(async (id: string) => {
    try {
      setBundle(await api.getBundle(id));
      setIssues([]);
    } catch (failure) {
      setBundle(undefined);
      setIssues(
        failure instanceof ApiCallError && failure.issues.length > 0
          ? failure.issues
          : await api.validateWorkflow(id),
      );
    }
    setRuns(await api.listRuns({ workflowId: id }));
  }, []);

  const showRun = useCallback(async (runId: string) => {
    const stored = await api.getRun(runId);
    setRecord(stored);
    setView(viewFromRecord(stored));
  }, []);

  useEffect(() => {
    loadLibrary().catch((failure: unknown) => setError(message(failure)));
  }, [loadLibrary]);

  useEffect(() => {
    if (workflowId === undefined) return;
    setView(undefined);
    setRecord(undefined);
    setSelectedNodeId(undefined);
    loadWorkflow(workflowId).catch((failure: unknown) =>
      setError(message(failure)),
    );
  }, [workflowId, loadWorkflow]);

  useEffect(
    () =>
      onServiceEvent((event) => {
        const { workflowId: shown, runId } = current.current;
        if (event.type === 'run.started' && event.run.workflowId === shown) {
          // Follow the newest run of the workflow on screen.
          setView(emptyRunView(event.run.runId));
          setRecord(undefined);
          setRuns((list) => [event.run, ...list]);
        } else if (event.type === 'run.event') {
          setView((old) =>
            old === undefined ? old : applyEvent(old, event.event),
          );
        } else if (event.type === 'run.finished') {
          if (event.run.workflowId === shown)
            setRuns((list) =>
              list.map((item) =>
                item.runId === event.run.runId ? event.run : item,
              ),
            );
          if (event.run.runId === runId)
            showRun(runId).catch((failure: unknown) =>
              setError(message(failure)),
            );
        } else if (event.type === 'definition.changed') {
          void loadLibrary();
          if (shown !== undefined) void loadWorkflow(shown);
        }
      }),
    [loadLibrary, loadWorkflow, showRun],
  );

  const running = view?.status === 'running';

  async function runOrCancel() {
    setError(undefined);
    if (running && view !== undefined) {
      await api.cancelRun(view.runId);
      return;
    }
    if (workflowId === undefined) return;
    setStarting(true);
    try {
      await api.startRun({
        workflowId,
        ...(environmentId === undefined ? {} : { environmentId }),
      });
      setTab('events');
    } catch (failure) {
      setError(message(failure));
      if (failure instanceof ApiCallError && failure.issues.length > 0)
        setIssues(failure.issues);
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">Project Neo</div>
        <label>
          <span>Workflow</span>
          <select
            value={workflowId ?? ''}
            onChange={(event) => setWorkflowId(event.target.value)}
          >
            {workflows.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} (rev {item.revision})
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Environment</span>
          <select
            value={environmentId ?? ''}
            onChange={(event) => setEnvironmentId(event.target.value)}
          >
            {environments.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={running ? 'danger' : 'primary'}
          disabled={
            starting ||
            (!running && (bundle === undefined || workflowId === undefined))
          }
          onClick={() => void runOrCancel()}
        >
          {running ? 'Cancel' : 'Run'}
        </button>
      </header>

      {error === undefined ? null : (
        <div className="banner error" role="alert">
          {error}
          <button type="button" onClick={() => setError(undefined)}>
            Dismiss
          </button>
        </div>
      )}
      {issues.length === 0 ? null : (
        <div className="banner warning" data-testid="issues">
          <strong>This workflow can’t run yet:</strong>
          <ul>
            {issues.map((issue, index) => (
              <li key={index}>
                {issue.message} <code>{issue.path.join('.')}</code>
              </li>
            ))}
          </ul>
        </div>
      )}

      <main className="workspace">
        <section className="board" aria-label="Workflow board">
          {workflow === undefined ? (
            <p className="empty">No workflows yet.</p>
          ) : (
            <Board
              workflow={workflow}
              requests={bundle?.requests ?? []}
              view={view}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => {
                setSelectedNodeId(id);
                if (id !== undefined && record !== undefined) setTab('trace');
              }}
            />
          )}
        </section>
        <Panel
          tab={tab}
          onTab={setTab}
          view={view}
          record={record}
          runs={runs}
          selectedNodeId={selectedNodeId}
          onSelectRun={(runId) => {
            showRun(runId).catch((failure: unknown) =>
              setError(message(failure)),
            );
          }}
        />
      </main>
    </div>
  );
}
