import type {
  RequestDefinition,
  RunReport,
  RunStatus,
  RuntimeIssue,
  Workflow,
} from '@project-neo/workflow-core';
import type { Environment } from './definitions';

/** Stored run lifecycle. interrupted marks a run the process stopped mid-way. */
export type RunRecordStatus = RunStatus | 'running' | 'interrupted';

export interface RunSummary {
  runId: string;
  workflowId: string;
  workflowRevision: number;
  environmentId?: string;
  status: RunRecordStatus;
  startedAt: string;
  finishedAt?: string;
}

export interface RunRecord extends RunSummary {
  /** The complete redacted engine report, once the run has finished. */
  report?: RunReport;
  /** Set when the run never produced a report. */
  error?: RuntimeIssue;
}

export interface RunQuery {
  workflowId?: string;
  status?: RunRecordStatus;
  /** Newest first. Omit for all matching runs. */
  limit?: number;
}

export interface Collection<T extends { id: string }> {
  get(id: string): Promise<T | undefined>;
  list(): Promise<T[]>;
  put(value: T): Promise<void>;
  delete(id: string): Promise<void>;
}

/**
 * Persistence boundary. Implementations store what they are given; revision
 * checks, reference checks and change notifications belong to the service,
 * which serializes its own writes. Whoever creates a store closes it.
 */
export interface WorkspaceStore {
  requests: Collection<RequestDefinition>;
  workflows: Collection<Workflow>;
  environments: Collection<Environment>;
  runs: {
    get(runId: string): Promise<RunRecord | undefined>;
    list(query?: RunQuery): Promise<RunSummary[]>;
    put(record: RunRecord): Promise<void>;
  };
}

function collection<T extends { id: string }>(): Collection<T> {
  const items = new Map<string, T>();
  return {
    async get(id) {
      const item = items.get(id);
      return item === undefined ? undefined : structuredClone(item);
    },
    async list() {
      return [...items.values()]
        .map((item) => structuredClone(item))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    async put(value) {
      items.set(value.id, structuredClone(value));
    },
    async delete(id) {
      items.delete(id);
    },
  };
}

export function summarize(record: RunRecord): RunSummary {
  const { report: _report, error: _error, ...summary } = record;
  return summary;
}

/**
 * Non-durable store for tests and early UI work. Values are copied in and out
 * so callers cannot change stored state by mutating returned objects.
 */
export function createMemoryStore(): WorkspaceStore {
  const runs = new Map<string, RunRecord>();
  let order = 0;
  const added = new Map<string, number>();
  return {
    requests: collection(),
    workflows: collection(),
    environments: collection(),
    runs: {
      async get(runId) {
        const record = runs.get(runId);
        return record === undefined ? undefined : structuredClone(record);
      },
      async list(query = {}) {
        const matching = [...runs.values()]
          .filter(
            (run) =>
              (query.workflowId === undefined ||
                run.workflowId === query.workflowId) &&
              (query.status === undefined || run.status === query.status),
          )
          .sort(
            (a, b) =>
              b.startedAt.localeCompare(a.startedAt) ||
              added.get(b.runId)! - added.get(a.runId)!,
          );
        return (
          query.limit === undefined ? matching : matching.slice(0, query.limit)
        ).map((run) => structuredClone(summarize(run)));
      },
      async put(record) {
        if (!added.has(record.runId)) added.set(record.runId, order++);
        runs.set(record.runId, structuredClone(record));
      },
    },
  };
}
