import type {
  Environment,
  RunQuery,
  RunRecord,
  RunSummary,
  ServiceEvent,
  StartRunOptions,
} from '@project-neo/app-service';
import type {
  ValidationIssue,
  Workflow,
  WorkflowBundle,
} from '@project-neo/workflow-core';

/** IPC channel names. The sandboxed preload repeats these literally. */
export const channels = {
  invoke: 'neo:invoke',
  event: 'neo:event',
} as const;

/** What the renderer can ask of the application service. */
export interface DesktopApi {
  listWorkflows(): Promise<Workflow[]>;
  /** The workflow with its saved requests. Fails with NOT_RUNNABLE if invalid. */
  getBundle(workflowId: string): Promise<WorkflowBundle>;
  validateWorkflow(workflowId: string): Promise<ValidationIssue[]>;
  listEnvironments(): Promise<Environment[]>;
  startRun(options: StartRunOptions): Promise<{ runId: string }>;
  cancelRun(runId: string): Promise<boolean>;
  listRuns(query?: RunQuery): Promise<RunSummary[]>;
  getRun(runId: string): Promise<RunRecord>;
}

export type ApiMethod = keyof DesktopApi;

export const apiMethods: readonly ApiMethod[] = [
  'listWorkflows',
  'getBundle',
  'validateWorkflow',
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
