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
import { createLatest, routeRunEvent } from '../shared/follow';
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

  // Event handlers read the shown workflow without resubscribing.
  const shownWorkflow = useRef(workflowId);
  shownWorkflow.current = workflowId;
  // The run on screen, updated as soon as events arrive rather than on render.
  const followed = useRef<string | undefined>(undefined);
  // Each kind of load ignores responses that a newer request has superseded.
  const loads = useRef({
    library: createLatest(),
    workflow: createLatest(),
    run: createLatest(),
  }).current;
  const {
    library: libraryLoads,
    workflow: workflowLoads,
    run: runLoads,
  } = loads;

  const workflow = workflows.find((item) => item.id === workflowId);

  const loadLibrary = useCallback(async () => {
    const isCurrent = libraryLoads.begin();
    const [nextWorkflows, nextEnvironments] = await Promise.all([
      api.listWorkflows(),
      api.listEnvironments(),
    ]);
    if (!isCurrent()) return;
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
  }, [libraryLoads]);

  const loadWorkflow = useCallback(
    async (id: string) => {
      const isCurrent = workflowLoads.begin();
      let bundleResult: WorkflowBundle | undefined;
      let issueResult: ValidationIssue[] = [];
      try {
        bundleResult = await api.getBundle(id);
      } catch (failure) {
        issueResult =
          failure instanceof ApiCallError && failure.issues.length > 0
            ? failure.issues
            : await api.validateWorkflow(id);
      }
      const runList = await api.listRuns({ workflowId: id });
      // Apply all three together, and only for the latest selection.
      if (!isCurrent()) return;
      setBundle(bundleResult);
      setIssues(issueResult);
      setRuns(runList);
    },
    [workflowLoads],
  );

  const showRun = useCallback(
    async (runId: string) => {
      followed.current = runId;
      const isCurrent = runLoads.begin();
      const stored = await api.getRun(runId);
      if (!isCurrent() || followed.current !== runId) return;
      setRecord(stored);
      setView(viewFromRecord(stored));
    },
    [runLoads],
  );

  useEffect(() => {
    loadLibrary().catch((failure: unknown) => setError(message(failure)));
  }, [loadLibrary]);

  useEffect(() => {
    if (workflowId === undefined) return;
    followed.current = undefined;
    setBundle(undefined);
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
        const shown = shownWorkflow.current;
        const route = routeRunEvent(followed.current, shown, event);
        followed.current = route.followedRunId;
        if (route.effect?.kind === 'show-live') {
          const { run } = route.effect;
          runLoads.begin(); // A pending history load must not replace this.
          setView(emptyRunView(run.runId));
          setRecord(undefined);
          setRuns((list) => [run, ...list]);
        } else if (route.effect?.kind === 'load-record') {
          showRun(route.effect.runId).catch((failure: unknown) =>
            setError(message(failure)),
          );
        }
        if (event.type === 'run.event') {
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
        } else if (event.type === 'definition.changed') {
          void loadLibrary();
          if (shown !== undefined) void loadWorkflow(shown);
        }
      }),
    [loadLibrary, loadWorkflow, showRun, runLoads],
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
