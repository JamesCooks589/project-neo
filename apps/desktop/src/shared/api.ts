import type {
  Arrangement,
  Environment,
  ImportPreview,
  ImportResult,
  RunQuery,
  RunRecord,
  RunSummary,
  SendRequestOptions,
  ServiceEvent,
  StartRunOptions,
} from '@project-neo/app-service';
import type { AgentActivity, AgentSave } from '@project-neo/mcp-server';
import type {
  BundleReference,
  RequestDefinition,
  SendResult,
  ValidationIssue,
  Workflow,
  WorkflowBundle,
} from '@project-neo/workflow-core';

/** IPC channel names. The sandboxed preload repeats these literally. */
export const channels = {
  invoke: 'neo:invoke',
  event: 'neo:event',
} as const;

/** One API, usually: its own workflows, requests, environments and runs. */
export interface Project {
  id: string;
  name: string;
}

export interface NewProject {
  name: string;
  /** Where the API runs, for the first environment. */
  baseUrl: string;
}

/** What the page can ask for that does not belong to one project. */
export interface DesktopApi {
  listProjects(): Promise<Project[]>;
  createProject(project: NewProject): Promise<Project>;
  /** Adds the example workflow, with the demo API it runs against. */
  createDemoProject(): Promise<Project>;
  renameProject(projectId: string, name: string): Promise<Project>;
  /** Deletes the project and everything in it. */
  deleteProject(projectId: string): Promise<void>;
  getAgentStatus(): Promise<AgentStatus>;
  /** Whether agents can connect at all. */
  setAgentAccess(enabled: boolean): Promise<AgentStatus>;
  /** Replaces the key agents connect with. */
  resetAgentKey(): Promise<AgentStatus>;
  /** Copies connection details, which hold the key, to the clipboard. */
  copyAgentSetup(kind: AgentSetup): Promise<void>;
}

/** What the page can ask of one project. */
export interface ProjectApi {
  listWorkflows(): Promise<Workflow[]>;
  listRequests(): Promise<RequestDefinition[]>;
  /** Checks an unsaved request draft. */
  checkRequest(request: RequestDefinition): Promise<ValidationIssue[]>;
  createRequest(request: RequestDefinition): Promise<RequestDefinition>;
  /** Fails with REVISION_CONFLICT if the request was saved since. */
  saveRequest(
    request: RequestDefinition,
    expectedRevision: number,
  ): Promise<RequestDefinition>;
  /** Fails with IN_USE while a workflow uses the request. */
  deleteRequest(requestId: string, expectedRevision: number): Promise<void>;
  /** Sends a saved request or a draft once, outside any workflow. */
  sendRequest(options: SendRequestOptions): Promise<SendResult>;
  validateWorkflow(workflowId: string): Promise<ValidationIssue[]>;
  /** Validates an unsaved draft against the saved library. */
  checkWorkflow(workflow: Workflow): Promise<ValidationIssue[]>;
  createWorkflow(workflow: Workflow): Promise<Workflow>;
  /** Fails with REVISION_CONFLICT if the workflow was saved since. */
  saveWorkflow(workflow: Workflow, expectedRevision: number): Promise<Workflow>;
  deleteWorkflow(workflowId: string, expectedRevision: number): Promise<void>;
  /** Where steps were put on the board, by workflow ID. */
  listArrangements(): Promise<Record<string, Arrangement>>;
  /** Without an arrangement, steps go back to the automatic layout. */
  arrangeWorkflow(workflowId: string, arrangement?: Arrangement): Promise<void>;
  /** The bundle a workflow would export as. Fails with NOT_RUNNABLE. */
  exportBundle(workflowId: string): Promise<WorkflowBundle>;
  /** Asks where to save and writes the export; null if cancelled. */
  saveExport(workflowId: string): Promise<string | null>;
  /**
   * Asks for a file and checks it without importing; null if cancelled.
   * Fails with INVALID_FILE or INVALID_DEFINITION.
   */
  chooseImport(): Promise<ImportCheck | null>;
  /**
   * Imports the file last checked, by its token. Fails with ALREADY_EXISTS
   * unless replace is set, or IMPORT_EXPIRED for an older token.
   */
  confirmImport(token: string, replace: boolean): Promise<ImportResult>;
  listEnvironments(): Promise<Environment[]>;
  /** Checks an unsaved environment draft. */
  checkEnvironment(environment: Environment): Promise<ValidationIssue[]>;
  createEnvironment(environment: Environment): Promise<Environment>;
  /** Fails with REVISION_CONFLICT if the environment was saved since. */
  saveEnvironment(
    environment: Environment,
    expectedRevision: number,
  ): Promise<Environment>;
  /** Also removes the environment's secrets. */
  deleteEnvironment(
    environmentId: string,
    expectedRevision: number,
  ): Promise<void>;
  /** Whether secrets can be stored here, and how well they are protected. */
  secretProtection(): Promise<SecretProtection>;
  /** The names of an environment's secrets. Values never leave the app. */
  listSecrets(environmentId: string): Promise<string[]>;
  /** Stores or replaces a secret. Fails with NOT_FOUND for no environment. */
  setSecret(environmentId: string, name: string, value: string): Promise<void>;
  deleteSecret(environmentId: string, name: string): Promise<void>;
  startRun(options: StartRunOptions): Promise<{ runId: string }>;
  cancelRun(runId: string): Promise<boolean>;
  listRuns(query?: RunQuery): Promise<RunSummary[]>;
  getRun(runId: string): Promise<RunRecord>;
  /** Whether agents can run workflows in one environment. */
  setAgentRuns(environmentId: string, allowed: boolean): Promise<AgentStatus>;
}

/** The agents connection details can be written for; json suits any other. */
export const agentSetups = ['claude-code', 'codex', 'gemini', 'json'] as const;
export type AgentSetup = (typeof agentSetups)[number];

/** Whether AI agents can connect. The key itself is never sent to the page. */
export interface AgentStatus {
  enabled: boolean;
  /** For each project, the environments agents can run workflows in. */
  runsIn: Record<string, string[]>;
  /** Set while agents can connect. */
  url?: string;
  /** Why agents cannot connect although access is on. */
  problem?: string;
  /** Newest first, since the app opened. */
  activity: AgentActivity[];
}

export type AgentEvent =
  | { type: 'agent.status'; status: AgentStatus }
  | { type: 'agent.saved'; saved: AgentSave };

/** Everything the main process tells the page about. */
export type AppEvent =
  | { type: 'service'; projectId: string; event: ServiceEvent }
  | { type: 'projects.changed'; projects: Project[] }
  | AgentEvent;

/** How well secret values are protected on this machine. */
export interface SecretProtection {
  /** False when no encryption is available; secrets cannot be stored. */
  available: boolean;
  /** Set when values are stored with weak protection. */
  warning?: string;
}

/** A file checked for import: what it would change and what it needs. */
export interface ImportCheck {
  token: string;
  fileName: string;
  bundle: WorkflowBundle;
  changes: ImportPreview['changes'];
  references: BundleReference[];
  /** Each referenced secret, with the environments that already have it. */
  secretsIn: { name: string; environments: string[] }[];
  /** Each referenced environment value, with the environments that set it. */
  valuesIn: { name: string; environments: string[] }[];
}

export type ApiMethod = keyof DesktopApi;
export type ProjectMethod = keyof ProjectApi;

export const apiMethods: readonly ApiMethod[] = [
  'listProjects',
  'createProject',
  'createDemoProject',
  'renameProject',
  'deleteProject',
  'getAgentStatus',
  'setAgentAccess',
  'resetAgentKey',
  'copyAgentSetup',
];

export const projectMethods: readonly ProjectMethod[] = [
  'listWorkflows',
  'listRequests',
  'checkRequest',
  'createRequest',
  'saveRequest',
  'deleteRequest',
  'sendRequest',
  'validateWorkflow',
  'checkWorkflow',
  'createWorkflow',
  'saveWorkflow',
  'deleteWorkflow',
  'listArrangements',
  'arrangeWorkflow',
  'exportBundle',
  'saveExport',
  'chooseImport',
  'confirmImport',
  'listEnvironments',
  'checkEnvironment',
  'createEnvironment',
  'saveEnvironment',
  'deleteEnvironment',
  'secretProtection',
  'listSecrets',
  'setSecret',
  'deleteSecret',
  'startRun',
  'cancelRun',
  'listRuns',
  'getRun',
  'setAgentRuns',
];

export interface ApiError {
  code: string;
  message: string;
  issues: ValidationIssue[];
}

/** Errors cross IPC as data, so codes and issues survive serialization. */
export type InvokeResult =
  { ok: true; value: unknown } | { ok: false; error: ApiError };

/** The object the preload script exposes as window.neo. */
export interface PreloadBridge {
  /** Project methods need the project's ID; others are called without one. */
  invoke(
    method: ApiMethod | ProjectMethod,
    args: unknown[],
    projectId?: string,
  ): Promise<InvokeResult>;
  onEvent(listener: (event: AppEvent) => void): () => void;
}
