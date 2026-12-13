import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  type OpenDialogOptions,
  type SaveDialogOptions,
  type WebContents,
} from 'electron';
import { ServiceError } from '@project-neo/app-service';
import type { WorkflowBundle } from '@project-neo/workflow-core';
import { agentSetups } from '../shared/api';
import { exportFileName } from '../shared/import-export';
import type { AgentAccess } from './agents';
import { DesktopError, readBundleFile, writeBundleFile } from './bundle-files';
import { SecretStoreError } from './secrets';
import type { OpenProject, Workspace } from './workspace';
import {
  type ApiMethod,
  type AppEvent,
  apiMethods,
  channels,
  type DesktopApi,
  type InvokeResult,
  type ProjectApi,
  type ProjectMethod,
  projectMethods,
} from '../shared/api';

type Handlers = {
  [K in ApiMethod]: (
    ...args: Parameters<DesktopApi[K]>
  ) => ReturnType<DesktopApi[K]>;
};
type ProjectHandlers = {
  [K in ProjectMethod]: (
    ...args: Parameters<ProjectApi[K]>
  ) => ReturnType<ProjectApi[K]>;
};
/** A project being used by a call. */
type Target = OpenProject & { projectId: string };

const bundleFilters = [{ name: 'Project Neo workflow', extensions: ['json'] }];

function appHandlers(workspace: Workspace, agents: AgentAccess): Handlers {
  return {
    listProjects: async () => workspace.projects(),
    createProject: (project) => {
      // Arguments come from the page.
      const { name, baseUrl } = project ?? {};
      if (typeof baseUrl !== 'string')
        throw new DesktopError('INVALID_PROJECT', 'Expected an address.');
      return workspace.createProject({ name, baseUrl });
    },
    createDemoProject: () => workspace.createDemoProject(),
    renameProject: async (projectId, name) =>
      workspace.renameProject(projectId, name),
    deleteProject: (projectId) => workspace.deleteProject(projectId),
    getAgentStatus: async () => agents.status(),
    // Anything but true leaves access off.
    setAgentAccess: (enabled) => agents.setEnabled(enabled === true),
    resetAgentKey: () => agents.resetKey(),
    copyAgentSetup: async (kind) =>
      clipboard.writeText(
        agents.setupText(agentSetups.find((item) => item === kind) ?? 'json'),
      ),
  };
}

function projectHandlers(
  agents: AgentAccess,
  parent: () => BrowserWindow | undefined,
): (target: Target) => ProjectHandlers {
  // The file last checked for import. Confirming imports exactly what was
  // previewed; the page never sends a bundle of its own.
  let pending:
    { token: string; projectId: string; bundle: WorkflowBundle } | undefined;
  const openDialog = (options: OpenDialogOptions) => {
    const window = parent();
    return window === undefined
      ? dialog.showOpenDialog(options)
      : dialog.showOpenDialog(window, options);
  };
  const saveDialog = (options: SaveDialogOptions) => {
    const window = parent();
    return window === undefined
      ? dialog.showSaveDialog(options)
      : dialog.showSaveDialog(window, options);
  };
  return ({ service, secrets, projectId }) => ({
    exportBundle: (workflowId) => service.exportBundle(workflowId),
    saveExport: async (workflowId) => {
      const bundle = await service.exportBundle(workflowId);
      const choice = await saveDialog({
        title: 'Export workflow',
        defaultPath: join(
          app.getPath('documents'),
          exportFileName(bundle.workflow.name),
        ),
        filters: bundleFilters,
      });
      if (choice.canceled || choice.filePath === undefined) return null;
      await writeBundleFile(choice.filePath, bundle);
      return choice.filePath;
    },
    chooseImport: async () => {
      const choice = await openDialog({
        title: 'Import workflow',
        filters: [...bundleFilters, { name: 'All files', extensions: ['*'] }],
        properties: ['openFile'],
      });
      const path = choice.filePaths[0];
      if (choice.canceled || path === undefined) return null;
      const preview = await service.previewImport(await readBundleFile(path));
      const environments = await service.environments.list();
      const names = (kind: 'secret' | 'environment') => [
        ...new Set(
          preview.references
            .filter((reference) => reference.kind === kind)
            .map((reference) => reference.name),
        ),
      ];
      const token = randomUUID();
      pending = { token, projectId, bundle: preview.bundle };
      return {
        token,
        fileName: basename(path),
        ...preview,
        secretsIn: names('secret').map((name) => ({
          name,
          environments: environments
            .filter((item) => secrets.names(item.id).includes(name))
            .map((item) => item.name),
        })),
        valuesIn: names('environment').map((name) => ({
          name,
          environments: environments
            .filter((item) => Object.hasOwn(item.values, name))
            .map((item) => item.name),
        })),
      };
    },
    confirmImport: async (token, replace) => {
      if (pending?.token !== token || pending.projectId !== projectId)
        throw new DesktopError(
          'IMPORT_EXPIRED',
          'Another file was chosen since. Choose the file to import again.',
        );
      const result = await service.importBundle(pending.bundle, {
        replace: replace === true,
      });
      pending = undefined;
      return result;
    },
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
    listArrangements: () => service.workflows.arrangements(),
    arrangeWorkflow: (workflowId, arrangement) =>
      service.workflows.arrange(workflowId, arrangement),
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
      const { runId } = await service.runs.start({
        ...options,
        startedBy: 'user',
      });
      return { runId };
    },
    cancelRun: async (runId) => service.runs.cancel(runId),
    listRuns: (query) => service.runs.list(query),
    getRun: (runId) => service.runs.get(runId),
    setAgentRuns: (environmentId, allowed) =>
      agents.allowRuns(projectId, environmentId, allowed === true),
  });
}

function failure(error: unknown): InvokeResult {
  if (error instanceof SecretStoreError || error instanceof DesktopError)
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
 * Exposes the workspace to the app's own page only. Calls from any other frame,
 * or naming an unknown method, are refused.
 */
export function registerIpc(
  workspace: Workspace,
  agents: AgentAccess,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
  target: () => WebContents | undefined,
): () => void {
  type Call = (...args: unknown[]) => Promise<unknown>;
  const general = appHandlers(workspace, agents) as Record<string, Call>;
  const forProject = projectHandlers(agents, () => {
    const contents = target();
    return contents === undefined || contents.isDestroyed()
      ? undefined
      : (BrowserWindow.fromWebContents(contents) ?? undefined);
  });
  const isOneOf = (methods: readonly string[], method: string) =>
    methods.includes(method);
  ipcMain.handle(
    channels.invoke,
    async (
      event,
      method: unknown,
      args: unknown,
      projectId: unknown,
    ): Promise<InvokeResult> => {
      if (!isTrustedSender(event))
        return failure(new Error('Refused a call from an untrusted frame.'));
      if (typeof method !== 'string' || !Array.isArray(args))
        return failure(new Error('Unknown desktop API call.'));
      try {
        if (isOneOf(apiMethods, method))
          return { ok: true, value: await general[method]!(...args) };
        if (!isOneOf(projectMethods, method) || typeof projectId !== 'string')
          return failure(new Error('Unknown desktop API call.'));
        const project = await workspace.open(projectId);
        const table = forProject({ ...project, projectId }) as Record<
          string,
          Call
        >;
        return { ok: true, value: await table[method]!(...args) };
      } catch (error) {
        return failure(error);
      }
    },
  );
  const forward = (event: AppEvent) => {
    const contents = target();
    if (contents !== undefined && !contents.isDestroyed())
      contents.send(channels.event, event);
  };
  const unsubscribe = [workspace.subscribe(forward), agents.subscribe(forward)];
  return () => {
    for (const stop of unsubscribe) stop();
    ipcMain.removeHandler(channels.invoke);
  };
}
