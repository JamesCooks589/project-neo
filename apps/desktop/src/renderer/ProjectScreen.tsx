import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Arrangement,
  Environment,
  RunRecord,
  RunSummary,
} from '@project-neo/app-service';
import type {
  JsonValue,
  RequestDefinition,
  ValidationIssue,
  Workflow,
  WorkflowBundle,
} from '@project-neo/workflow-core';
import type { ImportCheck, Project } from '../shared/api';
import {
  canRemove,
  connect,
  disconnect,
  newWorkflow,
  removeNode,
} from '../shared/edit';
import { addStep, outputsOf, withRequirements } from '../shared/fields';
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
import { describeMissing, missingIn } from '../shared/needs';
import type { InputTexts } from '../shared/run-inputs';
import { matchesSearch, timeAgo } from '../shared/search';
import {
  applyEvent,
  emptyRunView,
  type RunView,
  viewFromRecord,
} from '../shared/run-state';
import { elapsed } from '../shared/step-result';
import { AgentsView } from './AgentsView';
import { ApiCallError, onAppEvent, onServiceEvent, useApi } from './api';
import { Board, type EdgeRef } from './Board';
import {
  DeleteWorkflowDialog,
  LeaveDialog,
  NewWorkflowDialog,
} from './Dialogs';
import {
  ExportDialog,
  ImportDialog,
  ImportProblemDialog,
} from './ImportExport';
import { Menu, type MenuItem } from './Menu';
import { EnvironmentsView } from './EnvironmentsView';
import { recall, remember } from './remember';
import { RequestsView } from './RequestsView';
import { StatusBadge } from './Results';
import { RunDialog } from './RunDialog';
import {
  byAgent,
  type PanelTab,
  SidePanel,
  type StepTab,
  when,
} from './SidePanel';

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
  about?: { projectId: string; workflowId: string };
};
const screens: { name: Screen; label: string }[] = [
  { name: 'workflows', label: 'Workflows' },
  { name: 'requests', label: 'Requests' },
  { name: 'environments', label: 'Environments' },
  { name: 'agents', label: 'AI agents' },
];

/** Everything inside one project. */
export function ProjectScreen({
  project,
  projects,
  projectMenu,
  onShow,
}: {
  project: Project;
  projects: Project[];
  projectMenu(leave: (action: () => void) => void): MenuItem[];
  /** Opens a workflow in another project. */
  onShow(projectId: string, workflowId: string): void;
}) {
  const api = useApi();
  const projectId = project.id;
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [requests, setRequests] = useState<RequestDefinition[]>([]);
  const [workflowId, setWorkflowId] = useState(() =>
    recall(`workflow:${projectId}`),
  );
  const [search, setSearch] = useState('');
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  // One environment at a time: runs, history and its own page all follow it.
  const [environmentId, setEnvironmentId] = useState(() =>
    recall(`environment:${projectId}`),
  );
  const [arrangements, setArrangements] = useState<Record<string, Arrangement>>(
    {},
  );
  // Names of the current environment's secrets, once known.
  const [secrets, setSecrets] = useState<{ of: string; names: string[] }>();
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  // The latest run of each workflow in this environment.
  const [latest, setLatest] = useState(new Map<string, RunSummary>());
  // What to do once unsaved changes are saved or discarded.
  const [leaving, setLeaving] = useState<{
    name: string;
    save?: () => Promise<boolean>;
    action(): void;
  }>();
  const [view, setView] = useState<RunView>();
  const [record, setRecord] = useState<RunRecord>();
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  // Which of a step's turns in the run was picked, such as a repeat's second.
  const [invocationId, setInvocationId] = useState<string>();
  // The last finished run, whose responses offer fields to choose from. It is
  // kept when the run is cleared from the board, or was before the app opened.
  const [sampled, setSampled] = useState<RunRecord>();
  const [tab, setTab] = useState<PanelTab>('workflow');
  const [stepTab, setStepTab] = useState<StepTab>('settings');
  const [error, setError] = useState<string>();
  const [starting, setStarting] = useState(false);
  // The draft and its undo history, from the first change on, and what is
  // wrong with it.
  const [editor, setEditor] = useState<EditHistory>();
  const [draftIssues, setDraftIssues] = useState<ValidationIssue[]>([]);
  const [selectedEdge, setSelectedEdge] = useState<EdgeRef & { id: string }>();
  const [dialog, setDialog] = useState<'new' | 'delete' | 'run'>();
  // What workflows were last run with, by workflow. Never written to disk.
  const [inputTexts, setInputTexts] = useState<Record<string, InputTexts>>({});
  // Import and export: the dialog shown, and what happened afterwards.
  const [transfer, setTransfer] = useState<Transfer>();
  const [notice, setNotice] = useState<Notice>();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  // The request library view and whether it has unsaved edits.
  const [screen, setScreen] = useState<Screen>('workflows');
  const [requestId, setRequestId] = useState<string>();
  const [requestsDirty, setRequestsDirty] = useState(false);
  const [environmentsDirty, setEnvironmentsDirty] = useState(false);
  // Library reloads read the editor without being recreated.
  const editorRef = useRef(editor);
  editorRef.current = editor;

  // Event handlers read the shown workflow without resubscribing.
  const onScreen = useRef({ workflowId, environmentId });
  onScreen.current = { workflowId, environmentId };
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  // The run on screen, updated as soon as events arrive rather than on render.
  const followed = useRef<string | undefined>(undefined);
  // Each kind of load ignores responses that a newer request has superseded.
  const loads = useRef({
    library: createLatest(),
    workflow: createLatest(),
    runs: createLatest(),
    latest: createLatest(),
    run: createLatest(),
    sample: createLatest(),
    check: createLatest(),
  }).current;
  const {
    library: libraryLoads,
    workflow: workflowLoads,
    run: runLoads,
  } = loads;

  const workflow = workflows.find((item) => item.id === workflowId);
  const draft = editor?.present;
  const dirty = editor !== undefined && isDirty(editor);
  const shown = draft ?? workflow;
  const shownIssues = editor === undefined ? issues : draftIssues;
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
    setLibraryLoaded(true);
  }, [api, libraryLoads]);

  const loadWorkflow = useCallback(
    async (id: string) => {
      const isCurrent = workflowLoads.begin();
      const issueResult = await api.validateWorkflow(id);
      if (isCurrent()) setIssues(issueResult);
    },
    [api, workflowLoads],
  );

  const inEnvironment = useMemo(
    () => (environmentId === undefined ? {} : { environmentId }),
    [environmentId],
  );
  const loadLatest = useCallback(async () => {
    const isCurrent = loads.latest.begin();
    const list = await api.listRuns({ ...inEnvironment, limit: 500 });
    if (!isCurrent()) return;
    const next = new Map<string, RunSummary>();
    // Newest first, so the first of each workflow is its latest.
    for (const run of list)
      if (!next.has(run.workflowId)) next.set(run.workflowId, run);
    setLatest(next);
  }, [api, loads, inEnvironment]);
  const loadLatestRef = useRef(loadLatest);
  loadLatestRef.current = loadLatest;

  const showRun = useCallback(
    async (runId: string) => {
      followed.current = runId;
      const isCurrent = runLoads.begin();
      const stored = await api.getRun(runId);
      if (!isCurrent() || followed.current !== runId) return;
      setRecord(stored);
      setView(viewFromRecord(stored));
    },
    [api, runLoads],
  );

  useEffect(() => {
    // Only this window moves steps, so where they are is read once.
    api
      .listArrangements()
      .then(setArrangements)
      .then(loadLibrary)
      .catch((failure: unknown) => setError(message(failure)));
  }, [api, loadLibrary]);

  useEffect(() => {
    if (!libraryLoaded) return;
    remember(`workflow:${projectId}`, workflowId);
    if (workflowId === undefined) return;
    setIssues([]);
    setSelectedNodeId(undefined);
    setSelectedEdge(undefined);
    setTab('workflow');
    setStepTab('settings');
    setEditor((current) =>
      current?.base.id === workflowId ? current : undefined,
    );
    loadWorkflow(workflowId).catch((failure: unknown) =>
      setError(message(failure)),
    );
  }, [projectId, libraryLoaded, workflowId, loadWorkflow]);

  // The run on screen and the history belong to one workflow and environment.
  useEffect(() => {
    followed.current = undefined;
    loads.run.begin();
    setView(undefined);
    setRecord(undefined);
    setRuns([]);
    if (!libraryLoaded || workflowId === undefined) return;
    const isCurrent = loads.runs.begin();
    api
      .listRuns({ workflowId, ...inEnvironment })
      .then((list) => {
        if (isCurrent()) setRuns(list);
      })
      .catch((failure: unknown) => setError(message(failure)));
  }, [api, loads, libraryLoaded, workflowId, inEnvironment]);

  // Secrets are added on another screen, so look again on coming back.
  useEffect(() => {
    if (screen !== 'workflows' || environmentId === undefined) return;
    let current = true;
    api
      .listSecrets(environmentId)
      .then((names) => {
        if (current) setSecrets({ of: environmentId, names });
      })
      // Then a missing one only shows when the workflow runs.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [api, screen, environmentId]);

  const lastFinished = runs.find((item) => item.status !== 'running')?.runId;
  useEffect(() => {
    if (lastFinished === undefined) {
      setSampled(undefined);
      return;
    }
    const isCurrent = loads.sample.begin();
    api
      .getRun(lastFinished)
      .then((stored) => {
        if (isCurrent()) setSampled(stored);
      })
      // Only a convenience, so it is no reason to interrupt.
      .catch(() => undefined);
  }, [api, loads, lastFinished]);
  const outputs = useMemo(
    () => outputsOf((record ?? sampled)?.report?.invocations),
    [record, sampled],
  );

  useEffect(() => {
    if (!libraryLoaded) return;
    remember(`environment:${projectId}`, environmentId);
    loadLatest().catch((failure: unknown) => setError(message(failure)));
  }, [projectId, libraryLoaded, environmentId, loadLatest]);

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
  }, [api, draft, requests, loads]);

  // A clean draft follows saves made elsewhere; a dirty one is flagged.
  useEffect(() => {
    if (editor === undefined || workflow === undefined) return;
    // Switching workflows ends editing; the old draft is not for the new one.
    if (workflow.id !== editor.base.id) return;
    if (workflow.revision <= editor.base.revision) return;
    if (!isDirty(editor)) setEditor(undefined);
  }, [editor, workflow]);

  useEffect(
    () =>
      onAppEvent((event) => {
        if (event.type !== 'agent.saved') return;
        const { saved } = event;
        const elsewhere = projectsRef.current.find(
          (item) => item.id === saved.projectId && item.id !== projectId,
        );
        setNotice({
          text:
            'An AI agent ' +
            (saved.change === 'created' ? 'added ' : 'changed ') +
            saved.name +
            (elsewhere === undefined ? '' : ' in ' + elsewhere.name) +
            '.',
          secrets: [],
          about: saved,
        });
      }),
    [projectId],
  );

  useEffect(
    () =>
      onServiceEvent(projectId, (event) => {
        const current = onScreen.current.workflowId;
        const route = routeRunEvent(followed.current, onScreen.current, event);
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
        } else if (
          event.type === 'run.started' ||
          event.type === 'run.finished'
        ) {
          const { run } = event;
          setRuns((list) =>
            list.map((item) => (item.runId === run.runId ? run : item)),
          );
          void loadLatestRef.current();
        } else if (event.type === 'definition.changed') {
          void loadLibrary();
          if (current !== undefined) void loadWorkflow(current);
        }
      }),
    [projectId, loadLibrary, loadWorkflow, showRun, runLoads],
  );

  const environment = environments.find((item) => item.id === environmentId);
  const missing = useMemo(() => {
    if (shown === undefined || !libraryLoaded) return undefined;
    // Until they are known, no secret is called missing.
    const known = environmentId === undefined || secrets?.of === environmentId;
    const found = missingIn(shown, requests, environment, secrets?.names ?? []);
    return describeMissing(
      known ? found : { ...found, secrets: [] },
      environment?.name,
    );
  }, [shown, libraryLoaded, requests, environment, environmentId, secrets]);

  const running = view?.status === 'running';
  // An older run may have been picked from the history.
  const older =
    view !== undefined && runs[0] !== undefined && runs[0].runId !== view.runId;
  // The run on screen may be of an earlier version of what is on the board.
  const outdated =
    view !== undefined &&
    (dirty ||
      (record !== undefined &&
        workflow !== undefined &&
        record.workflowRevision !== workflow.revision));
  const runLabel = dirty ? 'Save and run' : 'Run';

  async function runOrCancel() {
    setError(undefined);
    if (running && view !== undefined) {
      await api.cancelRun(view.runId);
      return;
    }
    if (shown === undefined) return;
    if (Object.keys(shown.inputs).length > 0) setDialog('run');
    else await run();
  }

  async function run(inputs?: Record<string, JsonValue>) {
    if (workflowId === undefined) return;
    setStarting(true);
    try {
      if (dirty && !(await save())) return;
      await api.startRun({
        workflowId,
        ...(environmentId === undefined ? {} : { environmentId }),
        ...(inputs === undefined ? {} : { inputs }),
      });
      setTab('run');
      setStepTab('result');
    } catch (failure) {
      setError(message(failure));
      if (failure instanceof ApiCallError && failure.issues.length > 0)
        setIssues(failure.issues);
    } finally {
      setStarting(false);
    }
  }

  function clearRun() {
    followed.current = undefined;
    runLoads.begin();
    setView(undefined);
    setRecord(undefined);
    setStepTab('settings');
  }

  // Editing actions. The first change starts an undo history.
  const apply = (next: Workflow | undefined, key?: string) => {
    if (next === undefined) return;
    if (editor === undefined) setDraftIssues(issues);
    setEditor((current) => {
      const history =
        current ??
        (workflow === undefined ? undefined : startEditing(workflow));
      return (
        history && recordEdit(history, withRequirements(next, requests), key)
      );
    });
  };
  const selectNode = (id: string | undefined) => {
    setSelectedNodeId(id);
    setInvocationId(undefined);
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
    setSearch('');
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

  /** Whether the draft is now saved. */
  async function save(): Promise<boolean> {
    // One save at a time, or a second would conflict with the first.
    if (editor === undefined || !dirty || saving) return false;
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
      setWorkflows((list) =>
        list.map((item) => (item.id === saved.id ? saved : item)),
      );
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
      return true;
    } catch (failure) {
      if (
        failure instanceof ApiCallError &&
        failure.code === 'REVISION_CONFLICT'
      )
        setConflict(true);
      else setError(message(failure));
      return false;
    } finally {
      setSaving(false);
    }
  }

  function arrange(id: string, arrangement: Arrangement | undefined) {
    setArrangements(({ [id]: _old, ...others }) =>
      arrangement === undefined ? others : { ...others, [id]: arrangement },
    );
    api
      .arrangeWorkflow(id, arrangement)
      .catch((failure: unknown) => setError(message(failure)));
  }

  /** Opens another workflow, asking first about unsaved changes. */
  function openWorkflow(next: () => void) {
    if (!dirty || draft === undefined) next();
    else setLeaving({ name: draft.name, save, action: next });
  }
  function selectEnvironment(id: string) {
    if (id === environmentId) return;
    const action = () => setEnvironmentId(id);
    if (environmentsDirty && environment !== undefined)
      setLeaving({ name: environment.name, action });
    else action();
  }

  function discard() {
    setConflict(false);
    setEditor(undefined);
    // A workflow deleted elsewhere is gone once its draft is.
    if (workflow === undefined) setWorkflowId(workflows[0]?.id);
  }

  function deleteSelection() {
    if (shown === undefined) return;
    if (selectedEdge !== undefined) {
      apply(disconnect(shown, selectedEdge.from, selectedEdge.port));
      setSelectedEdge(undefined);
    } else if (
      selectedNodeId !== undefined &&
      canRemove(shown, selectedNodeId)
    ) {
      apply(removeNode(shown, selectedNodeId));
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
    if (
      shown === undefined ||
      dialog !== undefined ||
      leaving !== undefined ||
      transfer !== undefined ||
      screen !== 'workflows'
    )
      return;
    const target = event.target instanceof Element ? event.target : undefined;
    // Keys that act on a step only do so from the board, not from a button.
    const onBoard =
      target === document.body || target?.closest('.react-flow') != null;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 's') {
      event.preventDefault();
      void save();
    } else if (isTyping(event.target)) {
      return;
    } else if (mod && key === 'z') {
      event.preventDefault();
      setEditor(
        (current) =>
          current && (event.shiftKey ? redo(current) : undo(current)),
      );
    } else if (mod && key === 'y') {
      event.preventDefault();
      setEditor((current) => current && redo(current));
    } else if (event.key === 'Enter' && target?.matches('.react-flow__node')) {
      event.preventDefault();
      selectNode(target.getAttribute('data-id') ?? undefined);
    } else if (
      onBoard &&
      (event.key === 'Delete' || event.key === 'Backspace')
    ) {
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

  const listed = workflows.filter((item) =>
    matchesSearch(search, item.name, item.note),
  );

  const leaveProject = (action: () => void) => {
    if (unsaved) setLeaving({ name: project.name, action });
    else action();
  };

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">Project Neo</div>
        <div className="place">
          <Menu label="Project" items={projectMenu(leaveProject)}>
            {project.name}
          </Menu>
          <span aria-hidden="true">/</span>
          <Menu
            label="Environment"
            items={[
              ...environments.map((item) => ({
                label: item.name,
                checked: item.id === environmentId,
                onSelect: () => selectEnvironment(item.id),
              })),
              {
                label: 'Manage environments…',
                separate: environments.length > 0,
                onSelect: () => setScreen('environments'),
              },
            ]}
          >
            {environment?.name ?? 'No environment'}
          </Menu>
        </div>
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
      </header>

      {libraryLoaded ? (
        <>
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
            selectedId={environmentId}
            onSelect={setEnvironmentId}
            onCreated={(created) =>
              setEnvironments((list) => [...list, created])
            }
            onDirtyChange={setEnvironmentsDirty}
          />
        </>
      ) : null}
      <AgentsView
        hidden={screen !== 'agents'}
        project={project}
        environments={environments}
      />
      <main className="workspace" hidden={screen !== 'workflows'}>
        <nav className="request-list workflow-list" aria-label="Workflows">
          <div className="list-head">
            <strong>Workflows</strong>
            <span className="list-actions">
              <button
                type="button"
                title="Add a workflow from a file"
                onClick={() => openWorkflow(() => void startImport())}
              >
                Import…
              </button>
              <button
                type="button"
                onClick={() => openWorkflow(() => setDialog('new'))}
              >
                New
              </button>
            </span>
          </div>
          <input
            type="search"
            className="list-search"
            aria-label="Search workflows"
            placeholder="Search workflows"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul>
            {listed.map((item) => {
              const last = latest.get(item.id);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={item.id === workflowId ? 'is-current' : ''}
                    aria-current={item.id === workflowId}
                    data-testid={'workflow-' + item.id}
                    onClick={() => {
                      if (item.id !== workflowId)
                        openWorkflow(() => setWorkflowId(item.id));
                    }}
                  >
                    <span className="workflow-name">{item.name}</span>
                    <span className="muted last-run">
                      <span
                        className={'dot status-' + (last?.status ?? 'none')}
                        aria-hidden="true"
                      />
                      {last === undefined
                        ? 'Not run here yet'
                        : last.status === 'running'
                          ? 'Running'
                          : last.status[0]!.toUpperCase() +
                            last.status.slice(1) +
                            ' ' +
                            timeAgo(last.startedAt, Date.now())}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {libraryLoaded && listed.length === 0 ? (
            <p className="empty">
              {workflows.length === 0
                ? 'No workflows yet.'
                : 'No workflows match.'}
            </p>
          ) : null}
        </nav>
        <div className="stage">
          {shown === undefined ? null : (
            <div className="editor-head stage-head">
              <h1 data-testid="workflow-title">{shown.name}</h1>
              <Menu
                label="More actions"
                align="right"
                className="more"
                items={[
                  {
                    label: 'Export…',
                    disabled: dirty || issues.length > 0,
                    title: dirty
                      ? 'Save your changes before exporting.'
                      : issues.length > 0
                        ? 'Fix what stops this workflow from running first.'
                        : undefined,
                    onSelect: () => void startExport(),
                  },
                  {
                    label: 'Delete…',
                    danger: true,
                    onSelect: () => setDialog('delete'),
                  },
                ]}
              >
                ⋯
              </Menu>
              {editor === undefined ||
              editor.past.length + editor.future.length === 0 ? null : (
                <span className="group" role="group" aria-label="Edit">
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
                </span>
              )}
              {dirty ? (
                <>
                  <button type="button" onClick={discard}>
                    Discard
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void save()}
                    title="Save (Ctrl+S)"
                  >
                    Save
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className={running ? 'danger' : 'primary'}
                disabled={
                  starting ||
                  (!running &&
                    (shownIssues.length > 0 || missing !== undefined))
                }
                title={
                  running || environment === undefined || missing !== undefined
                    ? missing
                    : 'Run in ' + environment.name
                }
                onClick={() => void runOrCancel()}
              >
                {running ? 'Cancel' : runLabel}
              </button>
            </div>
          )}
          {shown === undefined ? null : (
            <div className="status-bar">
              <span data-testid="edit-status">
                {dirty ? <strong>Unsaved changes</strong> : null}
                {shownIssues.length === 0 && missing !== undefined ? (
                  <button
                    type="button"
                    className="link warning"
                    title="Add it under Environments"
                    onClick={() => setScreen('environments')}
                  >
                    {missing}
                  </button>
                ) : shownIssues.length === 0 ? (
                  'Ready to run' +
                  (environment === undefined ? '' : ' in ' + environment.name)
                ) : (
                  <button
                    type="button"
                    className="link warning"
                    onClick={() => {
                      selectNode(undefined);
                      setTab('workflow');
                    }}
                  >
                    {shownIssues.length === 1
                      ? '1 thing to fix before it can run'
                      : shownIssues.length + ' things to fix before it can run'}
                  </button>
                )}
              </span>
              {view === undefined ? null : (
                <span className="shown-run">
                  {outdated
                    ? 'Changed since this run'
                    : older
                      ? 'Run from ' +
                        when(record?.startedAt ?? view.events[0]?.timestamp)
                      : 'Last run'}
                  <StatusBadge status={view.status} testId="run-status" />
                  {record === undefined
                    ? ''
                    : elapsed(record.startedAt, record.finishedAt) +
                      byAgent(record)}
                  {running ? null : (
                    <button
                      type="button"
                      className="icon"
                      aria-label="Clear the run from the board"
                      title="Clear the run from the board"
                      onClick={clearRun}
                    >
                      ×
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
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
                {notice.about === undefined ||
                (notice.about.projectId === projectId &&
                  notice.about.workflowId === workflowId) ? null : (
                  <button
                    type="button"
                    onClick={() => {
                      const { about } = notice;
                      if (about === undefined) return;
                      if (about.projectId !== projectId)
                        leaveProject(() =>
                          onShow(about.projectId, about.workflowId),
                        );
                      else
                        openWorkflow(() => {
                          setWorkflowId(about.workflowId);
                          setSearch('');
                          setNotice(undefined);
                        });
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
          {editor !== undefined &&
          (conflict ||
            (dirty &&
              !saving &&
              workflow !== undefined &&
              workflow.revision > editor.base.revision)) ? (
            <div className="banner error" role="alert" data-testid="conflict">
              This workflow was saved somewhere else since you started changing
              it. Saving would overwrite that, so it is blocked.
              <button type="button" onClick={discard}>
                Discard my changes and load it
              </button>
            </div>
          ) : null}
          {dirty && workflow === undefined && !saving ? (
            <div className="banner error" role="alert" data-testid="deleted">
              This workflow was deleted somewhere else. Save to create it again
              with your changes, or discard them.
              <button type="button" onClick={discard}>
                Discard my changes
              </button>
            </div>
          ) : null}
          {shown?.note === undefined ? null : (
            <p className="banner about" data-testid="workflow-note">
              {shown.note}
            </p>
          )}

          <section className="board" aria-label="Workflow board">
            {shown === undefined ? (
              libraryLoaded ? (
                <div className="empty-board">
                  <h1>No workflows yet</h1>
                  <p>
                    A workflow shows how your API’s endpoints are used together,
                    step by step. Draw one yourself, add one from a file, or let
                    an AI agent show you how it expects them to fit.
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => setDialog('new')}
                    >
                      New workflow
                    </button>
                    <button type="button" onClick={() => setScreen('agents')}>
                      Connect an agent
                    </button>
                  </div>
                </div>
              ) : null
            ) : (
              <Board
                key={shown.id}
                workflow={shown}
                requests={requests}
                view={view}
                selectedNodeId={selectedNodeId}
                onSelectNode={selectNode}
                arrangement={arrangements[shown.id]}
                onArrange={(arrangement) => arrange(shown.id, arrangement)}
                issues={grouped.byNode}
                selectedEdgeId={selectedEdge?.id}
                onSelectEdge={(edge) => {
                  setSelectedEdge(edge);
                  setSelectedNodeId(undefined);
                }}
                onConnect={(edge) =>
                  apply(connect(shown, edge.from, edge.port, edge.to))
                }
                onInsert={(type, place, request) => {
                  const added = addStep(shown, type, place, request);
                  if (added === undefined) return undefined;
                  apply(added.workflow);
                  selectNode(added.nodeId);
                  setStepTab('settings');
                  return added.nodeId;
                }}
                onNewRequest={() => setScreen('requests')}
              />
            )}
          </section>
        </div>
        {shown === undefined ? (
          <aside className="panel" />
        ) : (
          <SidePanel
            workflow={shown}
            requests={requests}
            issues={grouped.byNode}
            generalIssues={grouped.general}
            view={view}
            record={record}
            runs={runs}
            tab={tab}
            onTab={setTab}
            stepTab={stepTab}
            onStepTab={setStepTab}
            selectedNodeId={selectedNodeId}
            selectedEdge={selectedEdge}
            invocationId={invocationId}
            apply={apply}
            onSelectNode={selectNode}
            onPickStepRun={(run) => {
              selectNode(run.nodeId);
              setInvocationId(run.invocationId);
              setStepTab('result');
            }}
            environmentNames={Object.keys(environment?.values ?? {})}
            outputs={outputs}
            onClearEdge={() => setSelectedEdge(undefined)}
            onSelectRun={(runId) => {
              setStepTab('result');
              showRun(runId).catch((failure: unknown) =>
                setError(message(failure)),
              );
            }}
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
            setSearch('');
            setWorkflows((list) => [...list, created]);
            setWorkflowId(created.id);
          }}
        />
      ) : null}
      {dialog === 'run' && shown !== undefined ? (
        <RunDialog
          name={shown.name}
          inputs={shown.inputs}
          last={inputTexts[shown.id]}
          submitLabel={runLabel}
          onCancel={() => setDialog(undefined)}
          onRun={async (values, texts) => {
            setInputTexts((all) => ({ ...all, [shown.id]: texts }));
            setDialog(undefined);
            await run(values);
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
      {leaving === undefined ? null : (
        <LeaveDialog
          name={leaving.name}
          onSave={leaving.save}
          onCancel={() => setLeaving(undefined)}
          onLeave={() => {
            setLeaving(undefined);
            leaving.action();
          }}
        />
      )}
      {dialog === 'delete' && (editor?.base ?? workflow) !== undefined ? (
        <DeleteWorkflowDialog
          name={(editor?.base ?? workflow)!.name}
          onCancel={() => setDialog(undefined)}
          onDelete={async () => {
            const target = (editor?.base ?? workflow)!;
            await api.deleteWorkflow(target.id, target.revision);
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
