import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';
import { openAppService } from '@project-neo/app-service';
import { openSqliteStore } from '@project-neo/sqlite-store';
import { openProjectRegistry } from '../src/main/projects';
import {
  openWorkspace,
  type Workspace,
  type WorkspaceEvent,
} from '../src/main/workspace';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
function folder() {
  const path = mkdtempSync(join(tmpdir(), 'neo-projects-'));
  cleanup.push(() =>
    rmSync(path, { recursive: true, force: true, maxRetries: 5 }),
  );
  return path;
}
async function open(path: string, problems: string[] = []) {
  const workspace: Workspace = await openWorkspace(path, {
    cipher: {
      encrypt: (text) => Buffer.from(text),
      decrypt: (data) => data.toString(),
    },
    onProblem: (problem) => problems.push(problem),
  });
  cleanup.push(() => workspace.close());
  return workspace;
}
const local = { name: 'Shop API', baseUrl: 'http://localhost:3000' };

describe('projects', () => {
  test('the first launch has a demo project, which can be deleted for good', async () => {
    const path = folder();
    const workspace = await open(path);
    const [demo] = workspace.projects();
    expect(workspace.projects()).toEqual([
      { id: expect.stringMatching(/^demo-project-/), name: 'Demo project' },
    ]);
    const { service } = await workspace.open(demo!.id);
    expect(await service.workflows.list()).toHaveLength(1);

    const { runId } = await service.runs.start({
      workflowId: 'wf_job_polling',
      environmentId: 'demo-fixture',
    });
    expect(service.runs.active().map((run) => run.runId)).toEqual([runId]);
    await workspace.deleteProject(demo!.id);
    expect(service.runs.active()).toEqual([]);
    expect(readdirSync(join(path, 'projects'))).toEqual([]);
    await expect(workspace.open(demo!.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await workspace.close();
    expect((await open(path)).projects()).toEqual([]);
  });

  test('keeps projects apart, even with the same IDs', async () => {
    const path = folder();
    const workspace = await open(path);
    const events: WorkspaceEvent[] = [];
    workspace.subscribe((event) => events.push(event));
    const shop = await workspace.createProject(local);
    const blog = await workspace.createProject({
      name: 'Blog API',
      baseUrl: 'http://localhost:4000',
    });
    expect(events.at(-1)).toMatchObject({
      type: 'projects.changed',
      projects: [{}, { name: 'Shop API' }, { name: 'Blog API' }],
    });
    const first = await workspace.open(shop.id);
    const second = await workspace.open(blog.id);
    expect(await first.service.environments.list()).toMatchObject([
      { id: 'local', values: { baseUrl: 'http://localhost:3000' } },
    ]);
    first.secrets.set('local', 'token', 'shop-token');
    expect(second.secrets.names('local')).toEqual([]);

    events.length = 0;
    await second.service.environments.delete('local', 1);
    expect(events).toMatchObject([{ type: 'service', projectId: blog.id }]);
    expect(await first.service.environments.list()).toHaveLength(1);
    expect(first.secrets.get('local', 'token')).toBe('shop-token');

    workspace.renameProject(shop.id, '  Store API ');
    await workspace.close();
    const reopened = await open(path);
    expect(reopened.projects()[1]).toEqual({ id: shop.id, name: 'Store API' });
    const again = await reopened.open(shop.id);
    expect(again.secrets.get('local', 'token')).toBe('shop-token');
  });

  test('refuses bad names and leaves nothing behind', async () => {
    const path = folder();
    const workspace = await open(path);
    for (const name of ['  ', 'x'.repeat(81)])
      await expect(
        workspace.createProject({ ...local, name }),
      ).rejects.toMatchObject({ code: 'INVALID_DEFINITION' });
    expect(workspace.projects()).toHaveLength(1);
    expect(readdirSync(join(path, 'projects'))).toHaveLength(1);
  });

  test('data from before projects becomes the first one, where it is', async () => {
    const path = folder();
    const store = await openSqliteStore(join(path, 'workspace.db'));
    const service = await openAppService({
      store,
      http: { execute: () => Promise.reject(new Error('offline')) },
    });
    await service.environments.create({
      id: 'demo-fixture',
      name: 'Local demo API',
      values: { baseUrl: 'http://127.0.0.1:1' },
    });
    await service.close();
    store.close();

    const workspace = await open(path);
    const [project] = workspace.projects();
    expect(workspace.projects()).toEqual([
      { id: project!.id, name: 'My project' },
    ]);
    const opened = await workspace.open(project!.id);
    // The demo API may be somewhere else now, so its address is updated.
    const [environment] = await opened.service.environments.list();
    expect(environment!.values['baseUrl']).not.toBe('http://127.0.0.1:1');
    // A deleted demo environment stays deleted.
    await opened.service.environments.delete('demo-fixture', 2);
    const other = await workspace.createProject(local);
    await workspace.close();

    const again = await open(path);
    const { service: kept } = await again.open(project!.id);
    expect(await kept.environments.list()).toEqual([]);

    // Deleting it must not take the other project with it.
    writeFileSync(join(path, 'agents.json'), '{}');
    await again.deleteProject(project!.id);
    expect(readdirSync(path).sort()).toEqual([
      'agents.json',
      'projects',
      'projects.json',
    ]);
    expect(
      await (await again.open(other.id)).service.environments.list(),
    ).toHaveLength(1);
  });

  test('a damaged list is set aside and rebuilt from the projects there', async () => {
    const path = folder();
    const workspace = await open(path);
    const shop = await workspace.createProject(local);
    await workspace.open(shop.id);
    await workspace.close();
    writeFileSync(join(path, 'projects.json'), '{ not json');
    const problems: string[] = [];
    const rebuilt = await open(path, problems);
    expect(problems[0]).toContain('could not be read');
    expect(rebuilt.projects().map((item) => item.id)).toContain(shop.id);
    expect(rebuilt.projects()).toHaveLength(2);
  });

  test('IDs in the list can never lead outside the projects folder', () => {
    const path = folder();
    writeFileSync(
      join(path, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          { id: '../escape', name: 'Bad' },
          { id: 'fine', name: 'Fine' },
          { id: 'fine', name: 'Twice' },
          null,
          { id: 'C:', name: 'Drive' },
        ],
      }),
    );
    const registry = openProjectRegistry(path);
    expect(registry.list()).toEqual([{ id: 'fine', name: 'Fine' }]);
    expect(existsSync(join(path, 'projects'))).toBe(false);
    registry.rename('fine', 'Finer');
    expect(readFileSync(join(path, 'projects.json'), 'utf8')).not.toContain(
      'escape',
    );
  });
});
