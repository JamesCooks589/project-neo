import type {
  RequestDefinition,
  RunReport,
  RunStatus,
  RuntimeIssue,
  Workflow,
} from '@project-neo/workflow-core';
import type { Arrangement, Environment } from './definitions';

/** Stored run lifecycle. interrupted marks a run the process stopped mid-way. */
export type RunRecordStatus = RunStatus | 'running' | 'interrupted';

export type RunStarter = 'user' | 'agent';

export interface RunSummary {
  runId: string;
  workflowId: string;
  workflowRevision: number;
  environmentId?: string;
  /** Unknown for runs stored before this was recorded. */
  startedBy?: RunStarter;
  status: RunRecordStatus;
  startedAt: string;
  finishedAt?: string;
  /** Why it did not pass, in one line. Unknown for older runs. */
  problem?: string;
}

export interface RunRecord extends RunSummary {
  /** The complete redacted engine report, once the run has finished. */
  report?: RunReport;
  /** Set when the run never produced a report. */
  error?: RuntimeIssue;
}

export interface RunQuery {
  workflowId?: string;
  environmentId?: string;
  status?: RunRecordStatus;
  /** Newest first. Omit for all matching runs. */
  limit?: number;
}

/** Arrangements by workflow ID. */
export interface ArrangementStore {
  list(): Promise<Record<string, Arrangement>>;
  put(workflowId: string, arrangement: Arrangement): Promise<void>;
  delete(workflowId: string): Promise<void>;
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
  arrangements: ArrangementStore;
  runs: {
    get(runId: string): Promise<RunRecord | undefined>;
    list(query?: RunQuery): Promise<RunSummary[]>;
    put(record: RunRecord): Promise<void>;
  };
  /**
   * Keeps all of work's writes or none of them. The service never nests
   * transactions and sends no other writes while one is open.
   */
  transaction<T>(work: () => Promise<T>): Promise<T>;
}

/** Binary ordering, matching SQLite's default collation. */
export function compareIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function collection<T extends { id: string }>(
  items: Map<string, T>,
): Collection<T> {
  return {
    async get(id) {
      const item = items.get(id);
      return item === undefined ? undefined : structuredClone(item);
    },
    async list() {
      return [...items.values()]
        .map((item) => structuredClone(item))
        .sort((a, b) => compareIds(a.id, b.id));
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
  const state = {
    requests: new Map<string, RequestDefinition>(),
    workflows: new Map<string, Workflow>(),
    environments: new Map<string, Environment>(),
    arrangements: new Map<string, Arrangement>(),
    runs: new Map<string, RunRecord>(),
    // Insertion order breaks start-time ties, like SQLite's rowid.
    added: new Map<string, number>(),
  };
  const { runs, added } = state;
  let order = 0;
  return {
    requests: collection(state.requests),
    workflows: collection(state.workflows),
    environments: collection(state.environments),
    arrangements: {
      async list() {
        return structuredClone(Object.fromEntries(state.arrangements));
      },
      async put(workflowId, arrangement) {
        state.arrangements.set(workflowId, structuredClone(arrangement));
      },
      async delete(workflowId) {
        state.arrangements.delete(workflowId);
      },
    },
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
              (query.environmentId === undefined ||
                run.environmentId === query.environmentId) &&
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
    async transaction(work) {
      const saved = structuredClone(state);
      try {
        return await work();
      } catch (error) {
        for (const key of Object.keys(state) as (keyof typeof state)[]) {
          const live = state[key] as Map<string, unknown>;
          live.clear();
          for (const [id, value] of saved[key] as Map<string, unknown>)
            live.set(id, value);
        }
        throw error;
      }
    },
  };
}
