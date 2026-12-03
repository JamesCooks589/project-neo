import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type AppService, openAppService } from '@project-neo/app-service';
import { startFixture } from '@project-neo/fixture-api';
import { createUndiciTransport } from '@project-neo/http-adapter';
import { openSqliteStore } from '@project-neo/sqlite-store';

// apps/desktop/dist/src/main -> repository root. Packaging will bundle it.
const exampleBundle = resolve(
  __dirname,
  '../../../../../examples/job-polling.bundle.json',
);
export const demoEnvironmentId = 'demo-fixture';
const demoPort = 4317;

export interface Workspace {
  service: AppService;
  databasePath: string;
  close(): Promise<void>;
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

/**
 * First launch gets the example workflow. The demo environment always points
 * at this launch's fixture; it is only rewritten when the address changed.
 */
async function seed(service: AppService, baseUrl: string) {
  if ((await service.workflows.list()).length === 0)
    await service.importBundle(
      JSON.parse(readFileSync(exampleBundle, 'utf8')) as unknown,
    );
  const environment = {
    id: demoEnvironmentId,
    name: 'Local demo API',
    values: { baseUrl },
  };
  const current = (await service.environments.list()).find(
    (item) => item.id === demoEnvironmentId,
  );
  if (current === undefined) await service.environments.create(environment);
  else if (current.values['baseUrl'] !== baseUrl)
    await service.environments.update(
      { ...current, values: { ...current.values, baseUrl } },
      current.revision,
    );
}

export async function openWorkspace(directory: string): Promise<Workspace> {
  mkdirSync(directory, { recursive: true });
  const databasePath = join(directory, 'workspace.db');
  const store = await openSqliteStore(databasePath);
  const http = createUndiciTransport();
  const fixture = await startDemoFixture();
  const service = await openAppService({ store, http });
  try {
    await seed(service, fixture.baseUrl);
  } catch (error) {
    await service.close();
    store.close();
    await Promise.allSettled([http.close(), fixture.close()]);
    throw error;
  }
  return {
    service,
    databasePath,
    async close() {
      // Runs finish and are stored before their connections go away.
      await service.close();
      store.close();
      await Promise.allSettled([http.close(), fixture.close()]);
    },
  };
}
