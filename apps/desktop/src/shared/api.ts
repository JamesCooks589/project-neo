import type {
  Environment,
  RunQuery,
  RunRecord,
  RunSummary,
  ServiceEvent,
  StartRunOptions,
} from '@project-neo/app-service';
import type {
  RequestDefinition,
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
  validateWorkflow(workflowId: string): Promise<ValidationIssue[]>;
  /** Validates an unsaved draft against the saved library. */
  checkWorkflow(workflow: Workflow): Promise<ValidationIssue[]>;
  createWorkflow(workflow: Workflow): Promise<Workflow>;
  /** Fails with REVISION_CONFLICT if the workflow was saved since. */
  saveWorkflow(workflow: Workflow, expectedRevision: number): Promise<Workflow>;
  deleteWorkflow(workflowId: string, expectedRevision: number): Promise<void>;
  listEnvironments(): Promise<Environment[]>;
  startRun(options: StartRunOptions): Promise<{ runId: string }>;
  cancelRun(runId: string): Promise<boolean>;
  listRuns(query?: RunQuery): Promise<RunSummary[]>;
  getRun(runId: string): Promise<RunRecord>;
}

export type ApiMethod = keyof DesktopApi;

export const apiMethods: readonly ApiMethod[] = [
  'listWorkflows',
  'listRequests',
  'validateWorkflow',
  'checkWorkflow',
  'createWorkflow',
  'saveWorkflow',
  'deleteWorkflow',
  'listEnvironments',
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
