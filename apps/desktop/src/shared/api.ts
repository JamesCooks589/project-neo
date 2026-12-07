import type {
  Environment,
  RunQuery,
  RunRecord,
  RunSummary,
  SendRequestOptions,
  ServiceEvent,
  StartRunOptions,
} from '@project-neo/app-service';
import type {
  RequestDefinition,
  SendResult,
  ValidationIssue,
  Workflow,
} from '@project-neo/workflow-core';

/** IPC channel names. The sandboxed preload repeats these literally. */
export const channels = {
  invoke: 'neo:invoke',
  event: 'neo:event',
} as const;

/** What the renderer can ask of the application service. */
export interface DesktopApi {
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
}

/** How well secret values are protected on this machine. */
export interface SecretProtection {
  /** False when no encryption is available; secrets cannot be stored. */
  available: boolean;
  /** Set when values are stored with weak protection. */
  warning?: string;
}

export type ApiMethod = keyof DesktopApi;

export const apiMethods: readonly ApiMethod[] = [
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
  invoke(method: ApiMethod, args: unknown[]): Promise<InvokeResult>;
  onEvent(listener: (event: ServiceEvent) => void): () => void;
}
