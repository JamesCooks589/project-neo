import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Environment,
  RunRecord,
  RunSummary,
} from '@project-neo/app-service';
import type {
  RequestDefinition,
  ValidationIssue,
  Workflow,
  WorkflowBundle,
} from '@project-neo/workflow-core';
import type { ImportCheck } from '../shared/api';
import { nodeKindLabels } from '../shared/describe';
import {
  addableTypes,
  addNode,
  canRemove,
  connect,
  disconnect,
  findNode,
  newWorkflow,
  type NodeType,
  removeNode,
} from '../shared/edit';
import { createLatest, routeRunEvent } from '../shared/follow';
import {
  type EditHistory,
  isDirty,
  record as recordEdit,
  redo,
  sameWorkflow,
  settle,
  startEditing,
  undo,
  selectionAfterReload,
} from '../shared/history';
import { groupIssues } from '../shared/issues';
import {
  applyEvent,
  emptyRunView,
  type RunView,
  viewFromRecord,
} from '../shared/run-state';
import { AgentsView } from './AgentsView';
import { ApiCallError, api, onAppEvent } from './api';
import { Board, type EdgeRef } from './Board';
import { DeleteWorkflowDialog, NewWorkflowDialog } from './Dialogs';
import {
  ExportDialog,
  ImportDialog,
  ImportProblemDialog,
} from './ImportExport';
import { Inspector } from './Inspector';
import { Panel, type PanelTab } from './Panel';
import { EnvironmentsView } from './EnvironmentsView';
import { RequestsView } from './RequestsView';

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

type Screen = 'workflows' | 'requests' | 'environments' | 'agents';
type Transfer =
  | { kind: 'export'; bundle: WorkflowBundle }
  | { kind: 'import'; check: ImportCheck }
  | { kind: 'problem'; message: string; issues: ValidationIssue[] };
type Notice = {
  text: string;
  secrets: string[];
  /** A workflow the notice is about, offered when another is shown. */
  workflowId?: string;
};
const screens: { name: Screen; label: string }[] = [
  { name: 'workflows', label: 'Workflows' },
  { name: 'requests', label: 'Requests' },
  { name: 'environments', label: 'Environments' },
  { name: 'agents', label: 'AI agents' },
];

export function App() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [requests, setRequests] = useState<RequestDefinition[]>([]);
  const [workflowId, setWorkflowId] = useState<string>();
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
  // Editing: the draft and its undo history, and the draft's own issues.
  const [editor, setEditor] = useState<EditHistory>();
  const [draftIssues, setDraftIssues] = useState<ValidationIssue[]>([]);
  const [selectedEdge, setSelectedEdge] = useState<EdgeRef & { id: string }>();
  const [dialog, setDialog] = useState<'new' | 'delete'>();
  // Import and export: the dialog shown, and what happened afterwards.
  const [transfer, setTransfer] = useState<Transfer>();
  const [notice, setNotice] = useState<Notice>();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  // The request library view and whether it has unsaved edits.
  const [screen, setScreen] = useState<Screen>('workflows');
  const [requestId, setRequestId] = useState<string>();
  const [requestsDirty, setRequestsDirty] = useState(false);
  // The environment being edited, separate from the one runs use.
  const [editedEnvironmentId, setEditedEnvironmentId] = useState<string>();
  const [environmentsDirty, setEnvironmentsDirty] = useState(false);
  // Library reloads read the editor without being recreated.
  const editorRef = useRef(editor);
  editorRef.current = editor;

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
    check: createLatest(),
  }).current;
  const {
    library: libraryLoads,
    workflow: workflowLoads,
    run: runLoads,
  } = loads;

  const workflow = workflows.find((item) => item.id === workflowId);
  const draft = editor?.present;
  const editing = editor !== undefined;
  const dirty = editor !== undefined && isDirty(editor);
  const shown = draft ?? workflow;
  const shownIssues = editing ? draftIssues : issues;
  const grouped = useMemo(
    () =>
      shown === undefined
        ? { byNode: new Map<string, ValidationIssue[]>(), general: [] }
        : groupIssues(shown, shownIssues),
    [shown, shownIssues],
  );

  const loadLibrary = useCallback(async () => {
    const isCurrent = libraryLoads.begin();
    const [nextWorkflows, nextEnvironments, nextRequests] = await Promise.all([
      api.listWorkflows(),
      api.listEnvironments(),
      api.listRequests(),
    ]);
    if (!isCurrent()) return;
    setWorkflows(nextWorkflows);
    setEnvironments(nextEnvironments);
    setRequests(nextRequests);
    setWorkflowId((id) =>
      selectionAfterReload(
        id,
        nextWorkflows.map((item) => item.id),
        editorRef.current,
      ),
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
      const [issueResult, runList] = await Promise.all([
        api.validateWorkflow(id),
        api.listRuns({ workflowId: id }),
      ]);
      // Apply both together, and only for the latest selection.
      if (!isCurrent()) return;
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
    setIssues([]);
    setView(undefined);
    setRecord(undefined);
    setSelectedNodeId(undefined);
    setSelectedEdge(undefined);
    setEditor((current) =>
      current?.base.id === workflowId ? current : undefined,
    );
    loadWorkflow(workflowId).catch((failure: unknown) =>
      setError(message(failure)),
    );
  }, [workflowId, loadWorkflow]);

  // Validate the draft shortly after each change.
  useEffect(() => {
    if (draft === undefined) return;
    const isCurrent = loads.check.begin();
    const timer = setTimeout(() => {
      api
        .checkWorkflow(draft)
        .then((result) => {
          if (isCurrent()) setDraftIssues(result);
        })
        .catch((failure: unknown) => setError(message(failure)));
    }, 150);
    return () => clearTimeout(timer);
    // Saved requests are part of the check, so their changes re-run it.
  }, [draft, requests, loads]);

  // A clean draft follows saves made elsewhere; a dirty one is flagged.
  useEffect(() => {
    if (editor === undefined || workflow === undefined) return;
    if (workflow.revision === editor.base.revision) return;
    if (!isDirty(editor)) setEditor(startEditing(workflow));
  }, [editor, workflow]);

  useEffect(
    () =>
      onAppEvent((event) => {
        if (event.type === 'agent.status') return;
        if (event.type === 'agent.saved') {
          const { workflowId: id, name, change } = event.saved;
          setNotice({
            text:
              'An AI agent ' +
              (change === 'created' ? 'added ' : 'changed ') +
              name +
              '.',
            secrets: [],
            workflowId: id,
          });
          return;
        }
        const current = shownWorkflow.current;
        const route = routeRunEvent(followed.current, current, event);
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
          if (event.run.workflowId === current)
            setRuns((list) =>
              list.map((item) =>
                item.runId === event.run.runId ? event.run : item,
              ),
            );
        } else if (event.type === 'definition.changed') {
          void loadLibrary();
          if (current !== undefined) void loadWorkflow(current);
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

  // Editing actions.
  const apply = (next: Workflow | undefined, key?: string) => {
    if (next === undefined) return;
    setEditor((current) =>
      current === undefined ? current : recordEdit(current, next, key),
    );
  };
  const selectNode = (id: string | undefined) => {
    setSelectedNodeId(id);
    setSelectedEdge(undefined);
    setEditor((current) => current && settle(current));
  };

  async function startImport() {
    setNotice(undefined);
    try {
      const check = await api.chooseImport();
      if (check !== null) setTransfer({ kind: 'import', check });
    } catch (failure) {
      const invalid =
        failure instanceof ApiCallError &&
        failure.code === 'INVALID_DEFINITION';
      setTransfer({
        kind: 'problem',
        message: invalid
          ? 'This file is not a valid Project Neo workflow. Nothing was imported.'
          : message(failure),
        issues: failure instanceof ApiCallError ? failure.issues : [],
      });
    }
  }

  async function finishImport(check: ImportCheck, replace: boolean) {
    const result = await api.confirmImport(check.token, replace);
    setTransfer(undefined);
    await loadLibrary();
    setWorkflowId(result.workflow.id);
    setScreen('workflows');
    setNotice({
      text: 'Imported ' + result.workflow.name + '.',
      secrets: check.secretsIn
        .filter((item) => item.environments.length === 0)
        .map((item) => item.name),
    });
  }

  async function startExport() {
    if (workflow === undefined) return;
    setNotice(undefined);
    try {
      setTransfer({
        kind: 'export',
        bundle: await api.exportBundle(workflow.id),
      });
    } catch (failure) {
      setError(message(failure));
    }
  }

  function startEdit() {
    if (workflow === undefined) return;
    setDraftIssues(issues);
    setConflict(false);
    setEditor(startEditing(workflow));
  }

  function addStep(type: NodeType) {
    if (draft === undefined) return;
    const anchor =
      selectedNodeId !== undefined && findNode(draft, selectedNodeId)
        ? selectedNodeId
        : undefined;
    const added = addNode(draft, type, requests, anchor);
    if (added === undefined) return;
    apply(added.workflow);
    setSelectedNodeId(added.nodeId);
    setSelectedEdge(undefined);
  }

  async function save() {
    // One save at a time, or a second would conflict with the first.
    if (editor === undefined || !dirty || saving) return;
    setSaving(true);
    setError(undefined);
    const sent = editor.present;
    try {
      // A workflow deleted elsewhere while being edited is saved anew.
      const saved =
        workflow === undefined
          ? await api.createWorkflow(sent)
          : await api.saveWorkflow(sent, editor.base.revision);
      setConflict(false);
      // Keep editing, and undo history, from the saved revision. Changes made
      // while saving stay unsaved.
      setEditor((current) =>
        current === undefined
          ? current
          : {
              ...current,
              base: saved,
              present: sameWorkflow(current.present, sent)
                ? saved
                : current.present,
            },
      );
    } catch (failure) {
      if (
        failure instanceof ApiCallError &&
        failure.code === 'REVISION_CONFLICT'
      )
        setConflict(true);
      else setError(message(failure));
    } finally {
      setSaving(false);
    }
  }

  function discard() {
    setConflict(false);
    if (workflow !== undefined) {
      setEditor(startEditing(workflow));
      return;
    }
    // The workflow was deleted elsewhere; leave it.
    setEditor(undefined);
    setWorkflowId(workflows[0]?.id);
  }

  function deleteSelection() {
    if (draft === undefined) return;
    if (selectedEdge !== undefined) {
      apply(disconnect(draft, selectedEdge.from, selectedEdge.port));
      setSelectedEdge(undefined);
    } else if (
      selectedNodeId !== undefined &&
      canRemove(draft, selectedNodeId)
    ) {
      apply(removeNode(draft, selectedNodeId));
      setSelectedNodeId(undefined);
    }
  }

  // Closing the window with unsaved edits asks first (see main.ts).
  const unsaved = dirty || requestsDirty || environmentsDirty;
  useEffect(() => {
    if (!unsaved) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [unsaved]);

  // Keyboard shortcuts read the latest state through a ref.
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    if (editor === undefined || dialog !== undefined || screen !== 'workflows')
      return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 's') {
      event.preventDefault();
      void save();
    } else if (isTyping(event.target)) {
      return;
    } else if (mod && key === 'z') {
      event.preventDefault();
      setEditor(event.shiftKey ? redo(editor) : undo(editor));
    } else if (mod && key === 'y') {
      event.preventDefault();
      setEditor(redo(editor));
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      deleteSelection();
    } else if (event.key === 'Escape') {
      selectNode(undefined);
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const anchor =
    draft !== undefined && selectedNodeId !== undefined
      ? findNode(draft, selectedNodeId)
      : undefined;
  const addTypes = addableTypes(anchor?.ownerId);

  const environmentSelect = (
    <label>
      <span>Environment</span>
      <select
        aria-label="Environment"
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
  );

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">Project Neo</div>
        <div className="view-switch" role="tablist" aria-label="View">
          {screens.map(({ name, label }) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={screen === name}
              onClick={() => setScreen(name)}
            >
              {label}
              {(
                name === 'workflows'
                  ? dirty
                  : name === 'requests'
                    ? requestsDirty
                    : name === 'environments' && environmentsDirty
              )
                ? ' •'
                : ''}
            </button>
          ))}
        </div>
        <div className="spacer" />
        {screen === 'environments' || screen === 'agents' ? null : screen ===
          'requests' ? (
          environmentSelect
        ) : (
          <>
            <label>
              <span>Workflow</span>
              <select
                aria-label="Workflow"
                value={workflowId ?? ''}
                disabled={dirty}
                title={
                  dirty ? 'Save or discard your changes first.' : undefined
                }
                onChange={(event) => setWorkflowId(event.target.value)}
              >
                {workflows.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} (rev {item.revision})
                  </option>
                ))}
              </select>
            </label>
            {editing ? (
              <>
                <div className="group" role="group" aria-label="Edit">
                  <button
                    type="button"
                    disabled={editor.past.length === 0}
                    onClick={() => setEditor(undo(editor))}
                    title="Undo (Ctrl+Z)"
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    disabled={editor.future.length === 0}
                    onClick={() => setEditor(redo(editor))}
                    title="Redo (Ctrl+Y)"
                  >
                    Redo
                  </button>
                </div>
                <label>
                  <span>
                    {anchor === undefined
                      ? 'Add step'
                      : 'Add after ' + (anchor.node.name ?? anchor.node.id)}
                  </span>
                  <select
                    aria-label="Add step"
                    value=""
                    onChange={(event) =>
                      addStep(event.target.value as NodeType)
                    }
                  >
                    <option value="" disabled>
                      Choose a type…
                    </option>
                    {addTypes.map((type) => (
                      <option key={type} value={type}>
                        {nodeKindLabels[type]}
                      </option>
                    ))}
                  </select>
                </label>
                {dirty ? (
                  <>
                    <button type="button" onClick={discard}>
                      Discard
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={saving}
                      onClick={() => void save()}
                      title="Save (Ctrl+S)"
                    >
                      Save
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      setEditor(undefined);
                      setSelectedEdge(undefined);
                    }}
                  >
                    Done
                  </button>
                )}
              </>
            ) : (
              <>
                <button type="button" onClick={() => setDialog('new')}>
                  New
                </button>
                <button
                  type="button"
                  onClick={() => void startImport()}
                  title="Import a workflow from a file"
                >
                  Import…
                </button>
                <button
                  type="button"
                  disabled={workflow === undefined || running}
                  onClick={startEdit}
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={workflow === undefined || issues.length > 0}
                  title={
                    issues.length > 0
                      ? 'Fix this workflow’s issues before exporting it.'
                      : 'Export this workflow to a file'
                  }
                  onClick={() => void startExport()}
                >
                  Export…
                </button>
                {environmentSelect}
                <button
                  type="button"
                  className={running ? 'danger' : 'primary'}
                  disabled={
                    starting ||
                    (!running && (workflow === undefined || issues.length > 0))
                  }
                  onClick={() => void runOrCancel()}
                >
                  {running ? 'Cancel' : 'Run'}
                </button>
              </>
            )}
          </>
        )}
      </header>

      <RequestsView
        hidden={screen !== 'requests'}
        requests={requests}
        workflows={workflows}
        environments={environments}
        environmentId={environmentId}
        selectedId={requestId}
        onSelect={setRequestId}
        onCreated={(created) => setRequests((list) => [...list, created])}
        onDirtyChange={setRequestsDirty}
      />
      <EnvironmentsView
        hidden={screen !== 'environments'}
        environments={environments}
        requests={requests}
        workflows={workflows}
        selectedId={editedEnvironmentId}
        onSelect={setEditedEnvironmentId}
        onCreated={(created) => setEnvironments((list) => [...list, created])}
        onDirtyChange={setEnvironmentsDirty}
      />
      <AgentsView hidden={screen !== 'agents'} environments={environments} />
      <div className="view" hidden={screen !== 'workflows'}>
        {error === undefined ? null : (
          <div className="banner error" role="alert">
            {error}
            <button type="button" onClick={() => setError(undefined)}>
              Dismiss
            </button>
          </div>
        )}
        {notice === undefined ? null : (
          <div className="banner info" role="status" data-testid="notice">
            <span>
              {notice.text}
              {notice.secrets.length === 0
                ? ''
                : ' It needs values for ' +
                  notice.secrets.join(', ') +
                  '; ask whoever sent you the file where to find them.'}
            </span>
            <span>
              {notice.secrets.length === 0 ? null : (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(undefined);
                    setScreen('environments');
                  }}
                >
                  Add them in Environments
                </button>
              )}
              {notice.workflowId === undefined ||
              notice.workflowId === workflowId ? null : (
                <button
                  type="button"
                  disabled={dirty}
                  title={
                    dirty ? 'Save or discard your changes first.' : undefined
                  }
                  onClick={() => {
                    setWorkflowId(notice.workflowId);
                    setNotice(undefined);
                  }}
                >
                  Show it
                </button>
              )}
              <button type="button" onClick={() => setNotice(undefined)}>
                Dismiss
              </button>
            </span>
          </div>
        )}
        {editing &&
        (conflict ||
          (dirty &&
            !saving &&
            workflow !== undefined &&
            workflow.revision !== editor.base.revision)) ? (
          <div className="banner error" role="alert" data-testid="conflict">
            This workflow was saved elsewhere since you started editing
            {workflow === undefined
              ? ''
              : ' (now rev ' + workflow.revision + ')'}
            . Saving would overwrite it, so it is blocked.
            <button type="button" onClick={discard}>
              Discard my changes and load it
            </button>
          </div>
        ) : null}
        {editing && workflow === undefined && !saving ? (
          <div className="banner error" role="alert" data-testid="deleted">
            This workflow was deleted elsewhere. Save to create it again with
            your changes, or discard them.
            <button type="button" onClick={discard}>
              Discard my changes
            </button>
          </div>
        ) : null}
        {editing || issues.length === 0 ? null : (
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
        {editing ? (
          <div className="banner editing" data-testid="edit-status">
            {dirty ? 'Unsaved changes. ' : 'Editing. '}
            {draftIssues.length === 0
              ? 'Ready to run once saved.'
              : draftIssues.length +
                ' issue' +
                (draftIssues.length === 1 ? '' : 's') +
                ' to fix before it can run; affected steps are marked.'}
          </div>
        ) : null}

        {editing || shown?.note === undefined ? null : (
          <p className="banner about" data-testid="workflow-note">
            {shown.note}
          </p>
        )}

        <main className="workspace">
          <section className="board" aria-label="Workflow board">
            {shown === undefined ? (
              <p className="empty">No workflows yet. Create one with New.</p>
            ) : (
              <Board
                workflow={shown}
                requests={requests}
                view={editing ? undefined : view}
                selectedNodeId={selectedNodeId}
                onSelectNode={(id) => {
                  selectNode(id);
                  if (!editing && id !== undefined && record !== undefined)
                    setTab('trace');
                }}
                editing={editing}
                issues={grouped.byNode}
                selectedEdgeId={selectedEdge?.id}
                onSelectEdge={(edge) => {
                  setSelectedEdge(edge);
                  setSelectedNodeId(undefined);
                }}
                onConnect={(edge) =>
                  draft === undefined
                    ? undefined
                    : apply(connect(draft, edge.from, edge.port, edge.to))
                }
              />
            )}
          </section>
          {draft === undefined ? (
            <Panel
              tab={tab}
              onTab={setTab}
              view={view}
              record={record}
              runs={runs}
              selectedNodeId={selectedNodeId}
              note={
                shown === undefined || selectedNodeId === undefined
                  ? undefined
                  : findNode(shown, selectedNodeId)?.node.note
              }
              onSelectRun={(runId) => {
                showRun(runId).catch((failure: unknown) =>
                  setError(message(failure)),
                );
              }}
            />
          ) : (
            <Inspector
              workflow={draft}
              requests={requests}
              selectedNodeId={selectedNodeId}
              selectedEdge={selectedEdge}
              issues={grouped.byNode}
              generalIssues={grouped.general}
              apply={apply}
              onSelectNode={selectNode}
              onClearEdge={() => setSelectedEdge(undefined)}
              onDeleteWorkflow={() => setDialog('delete')}
              onOpenRequest={{
                // Switching requests would drop another request's draft.
                blocked: (id) =>
                  requestsDirty && id !== requestId
                    ? 'Save or discard your request changes first.'
                    : undefined,
                open: (id) => {
                  setRequestId(id);
                  setScreen('requests');
                },
              }}
            />
          )}
        </main>
      </div>

      {dialog === 'new' ? (
        <NewWorkflowDialog
          onCancel={() => setDialog(undefined)}
          onCreate={async (name) => {
            const created = await api.createWorkflow(
              newWorkflow(
                name,
                workflows.map((item) => item.id),
              ),
            );
            setDialog(undefined);
            setWorkflows((list) => [...list, created]);
            setWorkflowId(created.id);
            setDraftIssues([]);
            setEditor(startEditing(created));
          }}
        />
      ) : null}
      {transfer?.kind === 'export' ? (
        <ExportDialog
          bundle={transfer.bundle}
          onCancel={() => setTransfer(undefined)}
          onExport={async () => {
            const path = await api.saveExport(transfer.bundle.workflow.id);
            setTransfer(undefined);
            if (path !== null)
              setNotice({ text: 'Exported to ' + path + '.', secrets: [] });
          }}
        />
      ) : null}
      {transfer?.kind === 'import' ? (
        <ImportDialog
          check={transfer.check}
          workflows={workflows}
          onCancel={() => setTransfer(undefined)}
          onImport={(replace) => finishImport(transfer.check, replace)}
        />
      ) : null}
      {transfer?.kind === 'problem' ? (
        <ImportProblemDialog
          message={transfer.message}
          issues={transfer.issues}
          onClose={() => setTransfer(undefined)}
        />
      ) : null}
      {dialog === 'delete' && editor !== undefined ? (
        <DeleteWorkflowDialog
          name={editor.base.name}
          onCancel={() => setDialog(undefined)}
          onDelete={async () => {
            await api.deleteWorkflow(editor.base.id, editor.base.revision);
            setDialog(undefined);
            setEditor(undefined);
            setWorkflowId(undefined);
            await loadLibrary();
          }}
        />
      ) : null}
    </div>
  );
}
