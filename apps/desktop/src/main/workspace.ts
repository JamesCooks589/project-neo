import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type AppService,
  openAppService,
  type ServiceEvent,
} from '@project-neo/app-service';
import { startFixture } from '@project-neo/fixture-api';
import { createUndiciTransport } from '@project-neo/http-adapter';
import { openSqliteStore } from '@project-neo/sqlite-store';
import type { NewProject, Project } from '../shared/api';
import { openProjectRegistry } from './projects';
import { type Cipher, openSecretStore, type SecretStore } from './secrets';

// apps/desktop/dist/src/main -> repository root. Packaging will bundle it.
const exampleBundle = resolve(
  __dirname,
  '../../../../../examples/job-polling.bundle.json',
);
export const demoEnvironmentId = 'demo-fixture';
const demoPort = 4317;

/** A project's own workflows, requests, environments, runs and secrets. */
export interface OpenProject {
  service: AppService;
  secrets: SecretStore;
}

export type WorkspaceEvent =
  | { type: 'service'; projectId: string; event: ServiceEvent }
  | { type: 'projects.changed'; projects: Project[] };

export interface Workspace {
  projects(): Project[];
  /** Creates a project with one environment, Local, at the given address. */
  createProject(project: NewProject): Promise<Project>;
  /** Creates a project with the example workflow and the built-in demo API. */
  createDemoProject(): Promise<Project>;
  renameProject(id: string, name: string): Project;
  /** Stops the project's runs and deletes everything in it. */
  deleteProject(id: string): Promise<void>;
  /** Opens a project, or returns the one already open. Throws NOT_FOUND. */
  open(id: string): Promise<OpenProject>;
  subscribe(listener: (event: WorkspaceEvent) => void): () => void;
  close(): Promise<void>;
}

export interface WorkspaceOptions {
  /** Encrypts secrets; without one, secrets cannot be stored. */
  cipher?: Cipher | undefined;
  /** Shown when the cipher protects secrets only weakly. */
  cipherWarning?: string | undefined;
  onProblem?: (message: string) => void;
}

/** The local demo API: the usual port when free, otherwise any free port. */
async function startDemoFixture() {
  try {
    return await startFixture({ port: demoPort });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    return startFixture({ port: 0 });
  }
}

/** The demo API can start at another address, so its environment follows. */
async function followDemoAddress(service: AppService, baseUrl: string) {
  const current = (await service.environments.list()).find(
    (item) => item.id === demoEnvironmentId,
  );
  if (current !== undefined && current.values['baseUrl'] !== baseUrl)
    await service.environments.update(
      { ...current, values: { ...current.values, baseUrl } },
      current.revision,
    );
}

export async function openWorkspace(
  directory: string,
  options: WorkspaceOptions = {},
): Promise<Workspace> {
  const registry = openProjectRegistry(directory, options.onProblem);
  const http = createUndiciTransport();
  const fixture = await startDemoFixture();
  const listeners = new Set<(event: WorkspaceEvent) => void>();
  const emit = (event: WorkspaceEvent) => {
    for (const listener of listeners) listener(event);
  };
  const projectsChanged = () =>
    emit({ type: 'projects.changed', projects: registry.list() });

  type Entry = OpenProject & { close(): Promise<void> };
  const opened = new Map<string, Promise<Entry>>();
  let closed = false;

  async function openProject(projectId: string): Promise<Entry> {
    const folder = registry.directory(projectId);
    const secrets = openSecretStore(
      join(folder, 'secrets.json'),
      options.cipher,
      {
        ...(options.cipherWarning === undefined
          ? {}
          : { warning: options.cipherWarning }),
        ...(options.onProblem === undefined
          ? {}
          : { onProblem: options.onProblem }),
      },
    );
    const store = await openSqliteStore(join(folder, 'workspace.db'));
    let service: AppService;
    try {
      // Secrets belong to an environment; without one, none are found.
      service = await openAppService({
        store,
        http,
        resolveSecret: async (name, context) =>
          context.environmentId === undefined
            ? undefined
            : secrets.get(context.environmentId, name),
      });
    } catch (error) {
      store.close();
      throw error;
    }
    const unsubscribe = service.subscribe((event) => {
      // An environment's secrets go when it does.
      if (
        event.type === 'definition.changed' &&
        event.kind === 'environment' &&
        event.change === 'deleted'
      )
        secrets.removeEnvironment(event.id);
      emit({ type: 'service', projectId, event });
    });
    const close = async () => {
      // Runs finish and are stored before their connection goes away.
      await service.close();
      unsubscribe();
      store.close();
    };
    try {
      await followDemoAddress(service, fixture.baseUrl);
    } catch (error) {
      await close();
      throw error;
    }
    return { service, secrets, close };
  }

  async function open(id: string): Promise<Entry> {
    registry.get(id);
    if (closed) throw new Error('The workspace is closed.');
    let entry = opened.get(id);
    if (entry === undefined) {
      entry = openProject(id);
      opened.set(id, entry);
      // A project that could not be opened can be tried again.
      entry.catch(() => opened.delete(id));
    }
    return entry;
  }

  /** Adds a project and fills it, or leaves nothing behind. */
  async function add(
    name: string,
    fill: (service: AppService) => Promise<unknown>,
  ): Promise<Project> {
    const project = registry.add(name);
    try {
      await fill((await open(project.id)).service);
    } catch (error) {
      await discard(project.id);
      throw error;
    }
    projectsChanged();
    return project;
  }

  async function discard(id: string) {
    registry.remove(id);
    const entry = opened.get(id);
    opened.delete(id);
    await entry?.then((item) => item.close()).catch(() => undefined);
    try {
      registry.removeFiles(id);
    } catch (error) {
      options.onProblem?.(
        'Some files of a deleted project could not be removed: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  const createDemoProject = () =>
    add('Demo project', async (service) => {
      await service.environments.create({
        id: demoEnvironmentId,
        name: 'Local demo API',
        values: { baseUrl: fixture.baseUrl },
      });
      await service.importBundle(
        JSON.parse(readFileSync(exampleBundle, 'utf8')) as unknown,
      );
    });

  async function close() {
    closed = true;
    const entries = await Promise.allSettled(opened.values());
    for (const entry of entries)
      if (entry.status === 'fulfilled')
        try {
          await entry.value.close();
        } catch (error) {
          options.onProblem?.(
            error instanceof Error ? error.message : String(error),
          );
        }
    await Promise.allSettled([http.close(), fixture.close()]);
  }

  if (registry.isNew) {
    try {
      await createDemoProject();
    } catch (error) {
      await close();
      throw error;
    }
  }

  return {
    projects: () => registry.list(),
    createProject: ({ name, baseUrl }) =>
      add(name, (service) =>
        service.environments.create({
          id: 'local',
          name: 'Local',
          values: { baseUrl },
        }),
      ),
    createDemoProject,
    renameProject(id, name) {
      const project = registry.rename(id, name);
      projectsChanged();
      return project;
    },
    async deleteProject(id) {
      registry.get(id);
      await discard(id);
      projectsChanged();
    },
    open,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close,
  };
}
