import { randomUUID } from 'node:crypto';
import {
  CONTRACT_VERSION,
  errorIssue,
  type HttpTransport,
  type JsonValue,
  type RequestDefinition,
  type RunEvent,
  type RunOptions,
  runWorkflow,
  type SendResult,
  sendRequest,
  type ValidationIssue,
  validateRequestDefinition,
  validateWorkflowBundle,
  bundleReferences,
  describeProblem,
  type BundleReference,
  type Workflow,
  type WorkflowBundle,
} from '@project-neo/workflow-core';
import {
  type Arrangement,
  arrangementSchema,
  type DefinitionKind,
  type Environment,
  parseDefinition,
  referencedRequestIds,
} from './definitions';
import { ServiceError } from './errors';
import {
  type Collection,
  type RunQuery,
  type RunRecord,
  type RunStarter,
  type RunSummary,
  summarize,
  type WorkspaceStore,
} from './store';

export type DefinitionChange = 'created' | 'updated' | 'deleted';

/** Everything a UI or MCP client needs to stay in step with the workspace. */
export type ServiceEvent =
  | {
      type: 'definition.changed';
      kind: DefinitionKind;
      id: string;
      change: DefinitionChange;
      /** The new revision; omitted for deletions. */
      revision?: number;
    }
  | { type: 'run.started'; run: RunSummary }
  | { type: 'run.event'; runId: string; event: RunEvent }
  | { type: 'run.finished'; run: RunSummary };

/** What a secret is needed for: a workflow run, or sending one request. */
export interface SecretContext {
  workflowId?: string;
  requestId?: string;
  environmentId?: string;
}

export interface AppServiceOptions {
  store: WorkspaceStore;
  http: HttpTransport;
  /** Resolves secret references at run time. Secret values are never stored. */
  resolveSecret?: (
    name: string,
    context: SecretContext,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  sleep?: RunOptions['sleep'];
  /** Receives exceptions thrown by subscribers; they never break the service. */
  onListenerError?: (error: unknown) => void;
}

export interface DefinitionApi<T> {
  list(): Promise<T[]>;
  /** Throws NOT_FOUND. */
  get(id: string): Promise<T>;
  /** Assigns revision 1. Throws INVALID_DEFINITION or ALREADY_EXISTS. */
  create(input: unknown): Promise<T>;
  /**
   * Replaces the definition with the same ID, provided the stored revision
   * still matches. Throws NOT_FOUND, REVISION_CONFLICT or INVALID_DEFINITION.
   */
  update(input: unknown, expectedRevision: number): Promise<T>;
  /** Throws NOT_FOUND, REVISION_CONFLICT or IN_USE. */
  delete(id: string, expectedRevision: number): Promise<void>;
}

export interface StartRunOptions {
  workflowId: string;
  environmentId?: string;
  startedBy?: RunStarter;
  inputs?: Record<string, JsonValue>;
}

export interface SendRequestOptions {
  /** A saved request, or else an unsaved definition in request. */
  requestId?: string;
  request?: unknown;
  environmentId?: string;
  /** Values for the request's declared inputs; defaults fill the rest. */
  inputs?: Record<string, JsonValue>;
}

export interface RunHandle {
  runId: string;
  /**
   * Resolves with the stored record when the run finishes, whatever its status.
   * Rejects only if the final record cannot be stored.
   */
  done: Promise<RunRecord>;
}

export interface ImportOptions {
  /** Replace existing definitions with different content. Defaults to false. */
  replace?: boolean;
  /**
   * With replace, only overwrite a definition when the bundle carries its
   * current revision, so changes the sender has not seen are never lost.
   */
  checkRevisions?: boolean;
}

/** What importing a bundle would do, worked out without writing anything. */
export interface ImportPreview {
  bundle: WorkflowBundle;
  /** One entry per request and the workflow, as importBundle would report. */
  changes: (ImportResult['changes'][number] & { name: string })[];
  /** Secrets and environment values the bundle needs; never their values. */
  references: BundleReference[];
}

export interface ImportResult {
  workflow: Workflow;
  changes: {
    kind: 'request' | 'workflow';
    id: string;
    change: 'created' | 'updated' | 'unchanged';
  }[];
}

export interface AppService {
  requests: DefinitionApi<RequestDefinition> & {
    /** Checks an unsaved request, such as an editor's draft, without storing it. */
    check(input: unknown): Promise<ValidationIssue[]>;
    /**
     * Sends one request outside any workflow, to try it out. Nothing is
     * stored and no run is recorded. Throws NOT_FOUND, or NOT_RUNNABLE with
     * the request's issues.
     */
    send(options: SendRequestOptions): Promise<SendResult>;
  };
  workflows: DefinitionApi<Workflow> & {
    /** Full graph, reference and type checks against the current library. */
    validate(id: string): Promise<ValidationIssue[]>;
    /**
     * The same checks for an unsaved workflow, such as an editor's draft.
     * Nothing is stored. Issue paths are bundle paths, as from validate.
     */
    check(input: unknown): Promise<ValidationIssue[]>;
    /** Where people have put steps on the board, by workflow ID. */
    arrangements(): Promise<Record<string, Arrangement>>;
    /** Leave the arrangement out to go back to the automatic layout. */
    arrange(id: string, arrangement?: unknown): Promise<void>;
  };
  environments: DefinitionApi<Environment> & {
    /** Checks an unsaved environment, such as an editor's draft. */
    check(input: unknown): Promise<ValidationIssue[]>;
  };
  runs: {
    /** Validates and starts a run. Throws NOT_FOUND or NOT_RUNNABLE. */
    start(options: StartRunOptions): Promise<RunHandle>;
    /** Returns false when the run is not active in this service. */
    cancel(runId: string): boolean;
    active(): RunSummary[];
    list(query?: RunQuery): Promise<RunSummary[]>;
    /** Throws NOT_FOUND. */
    get(runId: string): Promise<RunRecord>;
  };
  /** Adds a complete, valid bundle's saved requests and workflow. */
  importBundle(input: unknown, options?: ImportOptions): Promise<ImportResult>;
  /**
   * Validates a bundle and reports what importing it would change and which
   * secrets and environment values it needs. Throws INVALID_DEFINITION.
   */
  previewImport(input: unknown): Promise<ImportPreview>;
  /** Builds a portable, valid bundle. Throws NOT_FOUND or NOT_RUNNABLE. */
  exportBundle(workflowId: string): Promise<WorkflowBundle>;
  subscribe(listener: (event: ServiceEvent) => void): () => void;
  /** Cancels active runs and waits for them and pending writes to finish. */
  close(): Promise<void>;
}

/** JSON with sorted keys, so stored and imported content compare reliably. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
}
function sameContent(a: { revision: number }, b: { revision: number }) {
  return canonical({ ...a, revision: 0 }) === canonical({ ...b, revision: 0 });
}

/**
 * Opens the shared application service. Runs left running by a previous
 * process are marked interrupted, because their reports were never stored.
 */
export async function openAppService(
  options: AppServiceOptions,
): Promise<AppService> {
  const { store } = options;
  const listeners = new Set<(event: ServiceEvent) => void>();
  type ActiveRun = {
    summary: RunSummary;
    controller: AbortController;
    done: Promise<unknown>;
  };
  const active = new Map<string, ActiveRun>();
  // Requests being sent on their own; close cancels them.
  const sends = new Set<{
    controller: AbortController;
    done: Promise<unknown>;
  }>();
  let closed = false;
  let closing: Promise<void> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  // Every store write goes through this queue, so revision checks and the
  // writes they guard are atomic and no write lands inside a transaction.
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  }
  // New work is refused after close; finishing runs still use serialize.
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    return serialize(() => {
      if (closed)
        throw new ServiceError('SERVICE_CLOSED', 'The service is closed.');
      return work();
    });
  }

  function emit(event: ServiceEvent) {
    for (const listener of listeners) {
      try {
        listener(structuredClone(event));
      } catch (error) {
        options.onListenerError?.(error);
      }
    }
  }

  function changed(
    kind: DefinitionKind,
    id: string,
    change: DefinitionChange,
    revision?: number,
  ) {
    emit({
      type: 'definition.changed',
      kind,
      id,
      change,
      ...(revision === undefined ? {} : { revision }),
    });
  }

  async function required<T>(
    found: Promise<T | undefined>,
    what: string,
    id: string,
  ): Promise<T> {
    const value = await found;
    if (value === undefined)
      throw new ServiceError(
        'NOT_FOUND',
        'No ' + what + ' has ID ' + id + '.',
        [],
        {
          id,
        },
      );
    return value;
  }

  function checkRevision(current: { revision: number }, expected: number) {
    if (current.revision !== expected)
      throw new ServiceError(
        'REVISION_CONFLICT',
        'Expected revision ' +
          expected +
          ' but the stored revision is ' +
          current.revision +
          '. Reload and reapply the change.',
        [],
        { expectedRevision: expected, currentRevision: current.revision },
      );
  }

  function definitions<
    K extends DefinitionKind,
    T extends { id: string; revision: number },
  >(
    kind: K,
    collection: Collection<T>,
    beforeDelete: (id: string) => Promise<void> = async () => {},
  ): DefinitionApi<T> {
    const parse = (input: unknown, revision: number) =>
      parseDefinition(kind, input, revision) as unknown as T;
    return {
      list: () => collection.list(),
      get: (id) => required(collection.get(id), kind, id),
      create: (input) =>
        exclusive(async () => {
          const value = parse(input, 1);
          if ((await collection.get(value.id)) !== undefined)
            throw new ServiceError(
              'ALREADY_EXISTS',
              'A ' + kind + ' with ID ' + value.id + ' already exists.',
              [],
              { id: value.id },
            );
          await collection.put(value);
          changed(kind, value.id, 'created', value.revision);
          return structuredClone(value);
        }),
      update: (input, expectedRevision) =>
        exclusive(async () => {
          const value = parse(input, expectedRevision + 1);
          const current = await required(
            collection.get(value.id),
            kind,
            value.id,
          );
          checkRevision(current, expectedRevision);
          await collection.put(value);
          changed(kind, value.id, 'updated', value.revision);
          return structuredClone(value);
        }),
      delete: (id, expectedRevision) =>
        exclusive(async () => {
          const current = await required(collection.get(id), kind, id);
          checkRevision(current, expectedRevision);
          await beforeDelete(id);
          await collection.delete(id);
          changed(kind, id, 'deleted');
        }),
    };
  }

  async function assemble(workflowId: string): Promise<WorkflowBundle> {
    return withRequests(
      await required(store.workflows.get(workflowId), 'workflow', workflowId),
    );
  }

  function validBundle(input: unknown): WorkflowBundle {
    const validation = validateWorkflowBundle(input);
    if (!validation.ok)
      throw new ServiceError(
        'INVALID_DEFINITION',
        'The bundle has validation issues.',
        validation.errors,
      );
    return validation.value;
  }

  type ImportPlan = {
    kind: 'request' | 'workflow';
    value: RequestDefinition | Workflow;
    current: { revision: number } | undefined;
  };

  /** Pairs each definition in a bundle with the stored one it would replace. */
  async function planImport(bundle: WorkflowBundle): Promise<ImportPlan[]> {
    const plans: ImportPlan[] = [];
    for (const value of bundle.requests)
      plans.push({
        kind: 'request',
        value,
        current: await store.requests.get(value.id),
      });
    plans.push({
      kind: 'workflow',
      value: bundle.workflow,
      current: await store.workflows.get(bundle.workflow.id),
    });
    return plans;
  }

  async function withRequests(workflow: Workflow): Promise<WorkflowBundle> {
    const requests: RequestDefinition[] = [];
    // Missing requests are left for validation to report as UNKNOWN_REQUEST.
    for (const id of [...referencedRequestIds(workflow)].sort()) {
      const request = await store.requests.get(id);
      if (request !== undefined) requests.push(request);
    }
    return { bundleVersion: CONTRACT_VERSION, requests, workflow };
  }

  async function runnable(workflowId: string): Promise<WorkflowBundle> {
    const validation = validateWorkflowBundle(await assemble(workflowId));
    if (!validation.ok)
      throw new ServiceError(
        'NOT_RUNNABLE',
        'Workflow ' + workflowId + ' has validation issues.',
        validation.errors,
        { id: workflowId },
      );
    return validation.value;
  }

  const recovered = new Date().toISOString();
  for (const summary of await store.runs.list({ status: 'running' })) {
    const record = await store.runs.get(summary.runId);
    if (record === undefined) continue;
    await store.runs.put({
      ...record,
      status: 'interrupted',
      error: {
        code: 'RUN_INTERRUPTED',
        message:
          'The application stopped before this run finished. Detected at ' +
          recovered +
          '.',
      },
    });
  }

  const service: AppService = {
    requests: {
      ...definitions('request', store.requests, async (id) => {
        const users = (await store.workflows.list())
          .filter((workflow) => referencedRequestIds(workflow).has(id))
          .map((workflow) => workflow.id);
        if (users.length > 0)
          throw new ServiceError(
            'IN_USE',
            'Request ' + id + ' is used by: ' + users.join(', ') + '.',
            [],
            { id, workflowIds: users },
          );
      }),
      check: async (input) => validateRequestDefinition(input),
      send(request) {
        if (closed)
          return Promise.reject(
            new ServiceError('SERVICE_CLOSED', 'The service is closed.'),
          );
        // Register before the first lookup, so a close() that starts while
        // the request and environment are read still cancels and awaits it.
        const controller = new AbortController();
        const done = (async () => {
          const input =
            request.requestId === undefined
              ? request.request
              : await required(
                  store.requests.get(request.requestId),
                  'request',
                  request.requestId,
                );
          const issues = validateRequestDefinition(input);
          if (issues.length > 0)
            throw new ServiceError(
              'NOT_RUNNABLE',
              'The request has validation issues.',
              issues,
            );
          const definition = parseDefinition(
            'request',
            input,
            (input as { revision: number }).revision,
          );
          const environment =
            request.environmentId === undefined
              ? undefined
              : await required(
                  store.environments.get(request.environmentId),
                  'environment',
                  request.environmentId,
                );
          const context: SecretContext = {
            requestId: definition.id,
            ...(request.environmentId === undefined
              ? {}
              : { environmentId: request.environmentId }),
          };
          const { resolveSecret } = options;
          // A send cancelled during the lookups reports cancelled unsent.
          return sendRequest(definition, {
            http: options.http,
            environment: environment?.values ?? {},
            signal: controller.signal,
            ...(request.inputs === undefined ? {} : { inputs: request.inputs }),
            ...(resolveSecret === undefined
              ? {}
              : {
                  resolveSecret: (name, signal) =>
                    resolveSecret(name, context, signal),
                }),
          });
        })();
        const entry = { controller, done };
        sends.add(entry);
        return done.finally(() => sends.delete(entry));
      },
    },
    workflows: {
      ...definitions('workflow', store.workflows, (id) =>
        store.arrangements.delete(id),
      ),
      arrangements: () => store.arrangements.list(),
      arrange: (id, input) =>
        exclusive(async () => {
          await required(store.workflows.get(id), 'workflow', id);
          if (input === undefined) return store.arrangements.delete(id);
          const parsed = arrangementSchema.safeParse(input);
          if (!parsed.success)
            throw new ServiceError(
              'INVALID_DEFINITION',
              'That is not a usable arrangement of steps.',
            );
          await store.arrangements.put(id, parsed.data);
        }),
      async validate(id) {
        const validation = validateWorkflowBundle(await assemble(id));
        return validation.ok ? [] : validation.errors;
      },
      async check(input) {
        let workflow: Workflow;
        try {
          workflow = parseDefinition('workflow', input, 1);
        } catch (error) {
          if (!(error instanceof ServiceError)) throw error;
          const issues =
            error.issues.length > 0
              ? error.issues
              : [{ code: 'SCHEMA_ERROR', message: error.message, path: [] }];
          return issues.map((issue) => ({
            ...issue,
            path: ['workflow', ...issue.path],
          }));
        }
        const validation = validateWorkflowBundle(await withRequests(workflow));
        return validation.ok ? [] : validation.errors;
      },
    },
    environments: {
      ...definitions('environment', store.environments),
      async check(input) {
        try {
          parseDefinition('environment', input, 1);
          return [];
        } catch (error) {
          if (!(error instanceof ServiceError)) throw error;
          return error.issues.length > 0
            ? error.issues
            : [{ code: 'SCHEMA_ERROR', message: error.message, path: [] }];
        }
      },
    },

    runs: {
      start(request) {
        return exclusive(async () => {
          // Read the workflow and its requests together, under the write lock,
          // and register the run before close() can observe the lock released.
          const bundle = await runnable(request.workflowId);
          const environment =
            request.environmentId === undefined
              ? undefined
              : await required(
                  store.environments.get(request.environmentId),
                  'environment',
                  request.environmentId,
                );
          const summary: RunSummary = {
            runId: randomUUID(),
            workflowId: bundle.workflow.id,
            workflowRevision: bundle.workflow.revision,
            ...(request.environmentId === undefined
              ? {}
              : { environmentId: request.environmentId }),
            ...(request.startedBy === undefined
              ? {}
              : { startedBy: request.startedBy }),
            status: 'running',
            startedAt: new Date().toISOString(),
          };
          await store.runs.put(summary);
          const { runId } = summary;
          const controller = new AbortController();
          const context: SecretContext = {
            workflowId: summary.workflowId,
            ...(summary.environmentId === undefined
              ? {}
              : { environmentId: summary.environmentId }),
          };
          const { resolveSecret } = options;

          // Register before announcing, so a subscriber reacting to
          // run.started can already see or cancel the run.
          const entry: ActiveRun = {
            summary,
            controller,
            done: Promise.resolve(undefined),
          };
          active.set(runId, entry);
          emit({ type: 'run.started', run: summary });
          const done = (async (): Promise<RunRecord> => {
            let record: RunRecord;
            try {
              const report = await runWorkflow(bundle, {
                runId,
                http: options.http,
                environment: environment?.values ?? {},
                signal: controller.signal,
                ...(request.inputs === undefined
                  ? {}
                  : { inputs: request.inputs }),
                ...(resolveSecret === undefined
                  ? {}
                  : {
                      resolveSecret: (name, signal) =>
                        resolveSecret(name, context, signal),
                    }),
                ...(options.sleep === undefined
                  ? {}
                  : { sleep: options.sleep }),
                onEvent: (event) => emit({ type: 'run.event', runId, event }),
              });
              const problem = describeProblem(report);
              record = {
                ...summary,
                status: report.status,
                finishedAt: report.finishedAt,
                ...(problem === undefined ? {} : { problem }),
                report,
              };
            } catch (error) {
              const issue = errorIssue(error);
              record = {
                ...summary,
                status: 'errored',
                finishedAt: new Date().toISOString(),
                problem: issue.message,
                error: issue,
              };
            }
            try {
              await serialize(() => store.runs.put(record));
            } finally {
              active.delete(runId);
              emit({ type: 'run.finished', run: summarize(record) });
            }
            return record;
          })();
          // Callers may ignore done; storage failures still reach those who await it.
          done.catch(() => undefined);
          entry.done = done;
          return { runId, done };
        });
      },
      cancel(runId) {
        const run = active.get(runId);
        if (run === undefined) return false;
        run.controller.abort();
        return true;
      },
      active: () =>
        [...active.values()].map((run) => structuredClone(run.summary)),
      list: (query) => store.runs.list(query),
      get: (runId) => required(store.runs.get(runId), 'run', runId),
    },

    async previewImport(input) {
      const bundle = validBundle(input);
      const plans = await planImport(bundle);
      return {
        bundle: structuredClone(bundle),
        changes: plans.map((plan) => ({
          kind: plan.kind,
          id: plan.value.id,
          name: plan.value.name,
          change:
            plan.current === undefined
              ? 'created'
              : sameContent(plan.current, plan.value)
                ? 'unchanged'
                : 'updated',
        })),
        references: bundleReferences(bundle),
      };
    },

    importBundle(input, importOptions = {}) {
      let bundle: WorkflowBundle;
      try {
        bundle = validBundle(input);
      } catch (error) {
        return Promise.reject(error);
      }
      return exclusive(async () => {
        const plans = await planImport(bundle);
        const conflicts = plans.filter(
          (plan) =>
            plan.current !== undefined &&
            !sameContent(plan.current, plan.value),
        );
        if (conflicts.length > 0 && importOptions.replace !== true)
          throw new ServiceError(
            'ALREADY_EXISTS',
            'Different definitions already use these IDs: ' +
              conflicts.map((plan) => plan.value.id).join(', ') +
              '. Import with replace to overwrite them.',
            [],
            { ids: conflicts.map((plan) => plan.value.id) },
          );
        const stale = conflicts.filter(
          (plan) => plan.current?.revision !== plan.value.revision,
        );
        if (stale.length > 0 && importOptions.checkRevisions === true)
          throw new ServiceError(
            'REVISION_CONFLICT',
            'These changed since the revision being replaced: ' +
              stale
                .map(
                  (plan) =>
                    plan.value.id +
                    ' (now revision ' +
                    plan.current?.revision +
                    ')',
                )
                .join(', ') +
              '. Reload and reapply the change.',
            [],
            { ids: stale.map((plan) => plan.value.id) },
          );

        // Every check has passed; write everything or nothing.
        const changes: ImportResult['changes'] = [];
        const written: {
          kind: DefinitionKind;
          id: string;
          change: DefinitionChange;
          revision: number;
        }[] = [];
        let workflow = bundle.workflow;
        await store.transaction(async () => {
          for (const plan of plans) {
            const { kind, current } = plan;
            if (current !== undefined && sameContent(current, plan.value)) {
              changes.push({ kind, id: plan.value.id, change: 'unchanged' });
              if (kind === 'workflow') workflow = current as Workflow;
              continue;
            }
            const revision = current === undefined ? 1 : current.revision + 1;
            const value = { ...plan.value, revision };
            if (kind === 'request')
              await store.requests.put(value as RequestDefinition);
            else {
              workflow = value as Workflow;
              await store.workflows.put(workflow);
            }
            const change = current === undefined ? 'created' : 'updated';
            changes.push({ kind, id: value.id, change });
            written.push({ kind, id: value.id, change, revision });
          }
        });
        // Notify only once the transaction has committed.
        for (const item of written)
          changed(item.kind, item.id, item.change, item.revision);
        return { workflow: structuredClone(workflow), changes };
      });
    },

    exportBundle: (workflowId) => runnable(workflowId),

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close() {
      // Every caller waits for the same shutdown, however many call close.
      closing ??= (async () => {
        closed = true;
        // Later queued writes now fail; let the current one finish registering.
        await queue;
        const running = [...active.values(), ...sends];
        for (const run of running) run.controller.abort();
        await Promise.allSettled(running.map((run) => run.done));
      })();
      return closing;
    },
  };
  return service;
}
