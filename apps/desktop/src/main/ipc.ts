import { type IpcMainInvokeEvent, ipcMain, type WebContents } from 'electron';
import { type AppService, ServiceError } from '@project-neo/app-service';
import { type SecretStore, SecretStoreError } from './secrets';
import {
  type ApiMethod,
  apiMethods,
  channels,
  type DesktopApi,
  type InvokeResult,
} from '../shared/api';

type Handlers = {
  [K in ApiMethod]: (
    ...args: Parameters<DesktopApi[K]>
  ) => ReturnType<DesktopApi[K]>;
};

function handlers(service: AppService, secrets: SecretStore): Handlers {
  return {
    listWorkflows: () => service.workflows.list(),
    listRequests: () => service.requests.list(),
    checkRequest: (request) => service.requests.check(request),
    createRequest: (request) => service.requests.create(request),
    saveRequest: (request, expectedRevision) =>
      service.requests.update(request, expectedRevision),
    deleteRequest: (requestId, expectedRevision) =>
      service.requests.delete(requestId, expectedRevision),
    sendRequest: (options) => service.requests.send(options),
    validateWorkflow: (workflowId) => service.workflows.validate(workflowId),
    checkWorkflow: (workflow) => service.workflows.check(workflow),
    createWorkflow: (workflow) => service.workflows.create(workflow),
    saveWorkflow: (workflow, expectedRevision) =>
      service.workflows.update(workflow, expectedRevision),
    deleteWorkflow: (workflowId, expectedRevision) =>
      service.workflows.delete(workflowId, expectedRevision),
    listEnvironments: () => service.environments.list(),
    checkEnvironment: (environment) => service.environments.check(environment),
    createEnvironment: (environment) =>
      service.environments.create(environment),
    saveEnvironment: (environment, expectedRevision) =>
      service.environments.update(environment, expectedRevision),
    deleteEnvironment: (environmentId, expectedRevision) =>
      service.environments.delete(environmentId, expectedRevision),
    secretProtection: async () => secrets.protection,
    listSecrets: async (environmentId) => {
      await service.environments.get(environmentId);
      return secrets.names(environmentId);
    },
    setSecret: async (environmentId, name, value) => {
      // Arguments come from the page; check them before storing anything.
      if (typeof name !== 'string' || typeof value !== 'string')
        throw new SecretStoreError('INVALID_SECRET', 'Expected text.');
      await service.environments.get(environmentId);
      secrets.set(environmentId, name, value);
    },
    deleteSecret: async (environmentId, name) => {
      secrets.remove(environmentId, name);
    },
    startRun: async (options) => {
      const { runId } = await service.runs.start(options);
      return { runId };
    },
    cancelRun: async (runId) => service.runs.cancel(runId),
    listRuns: (query) => service.runs.list(query),
    getRun: (runId) => service.runs.get(runId),
  };
}

function failure(error: unknown): InvokeResult {
  if (error instanceof SecretStoreError)
    return {
      ok: false,
      error: { code: error.code, message: error.message, issues: [] },
    };
  if (error instanceof ServiceError)
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        issues: error.issues,
      },
    };
  return {
    ok: false,
    error: {
      code: 'UNEXPECTED_ERROR',
      message: error instanceof Error ? error.message : String(error),
      issues: [],
    },
  };
}

/**
 * Exposes the service to the app's own page only. Calls from any other frame,
 * or naming an unknown method, are refused.
 */
export function registerIpc(
  service: AppService,
  secrets: SecretStore,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
  target: () => WebContents | undefined,
): () => void {
  const table = handlers(service, secrets) as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  ipcMain.handle(
    channels.invoke,
    async (event, method: unknown, args: unknown): Promise<InvokeResult> => {
      if (!isTrustedSender(event))
        return failure(new Error('Refused a call from an untrusted frame.'));
      if (
        typeof method !== 'string' ||
        !(apiMethods as readonly string[]).includes(method) ||
        !Array.isArray(args)
      )
        return failure(new Error('Unknown desktop API call.'));
      try {
        return { ok: true, value: await table[method]!(...args) };
      } catch (error) {
        return failure(error);
      }
    },
  );
  const unsubscribe = service.subscribe((event) => {
    const contents = target();
    if (contents !== undefined && !contents.isDestroyed())
      contents.send(channels.event, event);
  });
  return () => {
    unsubscribe();
    ipcMain.removeHandler(channels.invoke);
  };
}
