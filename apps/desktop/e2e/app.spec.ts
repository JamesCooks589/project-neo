import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from '@playwright/test';
import { openAppService } from '@project-neo/app-service';
import { openSqliteStore } from '@project-neo/sqlite-store';

const main = resolve(__dirname, '../dist/src/main/main.js');
const screenshots = resolve(__dirname, '../../../test-results/desktop-e2e');
let userData: string;

function launch() {
  return electron.launch({
    // GitHub's Linux runners cannot use Chromium's sandbox helper, and their
    // virtual display has no GPU.
    args: [
      main,
      ...(process.platform === 'linux'
        ? ['--no-sandbox', '--disable-gpu']
        : []),
    ],
    env: { ...process.env, NEO_USER_DATA: userData },
  });
}

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'neo-desktop-'));
});
test.afterEach(() => rmSync(userData, { recursive: true, force: true }));

async function closeApp(app: ElectronApplication) {
  await app.close();
}

/** Screenshots document the run; a display that cannot capture them is noted, not failed. */
async function capture(page: Page, name: string) {
  try {
    await page.screenshot({ path: join(screenshots, name) });
  } catch (error) {
    test.info().annotations.push({
      type: 'screenshot skipped',
      description: name + ': ' + (error as Error).message.split('\n')[0],
    });
  }
}

test('runs the example workflow from the board and keeps its history', async () => {
  let app = await launch();
  let page = await app.firstWindow();
  await expect(page).toHaveTitle('Project Neo');

  // The seeded example is laid out, including the nested poll loop.
  for (const id of [
    'create_job',
    'job_accepted',
    'wait_for_job',
    'poll_request',
    'passed',
  ])
    await expect(page.getByTestId('node-' + id)).toBeVisible();
  await capture(page, 'board.png');

  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(page.getByTestId('iteration')).toBeVisible();
  await expect(page.getByTestId('run-status')).toHaveText('passed');

  await expect(page.getByTestId('node-download_result')).toHaveAttribute(
    'data-status',
    'completed',
  );
  await expect(page.getByTestId('node-poll_request')).toContainText('×3');
  await expect(page.getByTestId('node-failed')).toHaveAttribute(
    'data-status',
    'skipped',
  );
  await capture(page, 'run-passed.png');

  await page.getByRole('tab', { name: 'Trace' }).click();
  await expect(page.getByTestId('trace')).toContainText('15 invocations');
  await page.getByTestId('node-poll_request').click();
  await expect(page.getByTestId('trace')).toContainText(
    '3 invocations of poll_request',
  );
  await capture(page, 'trace.png');
  await closeApp(app);

  // History is stored on disk and survives a restart.
  app = await launch();
  page = await app.firstWindow();
  await page.getByRole('tab', { name: 'History (1)' }).click();
  await page.getByTestId('history').getByRole('button').first().click();
  await expect(page.getByTestId('run-status')).toHaveText('passed');
  await closeApp(app);
});

/** Writes a workflow into the profile's database before the app starts. */
async function seedWorkflow(bundle: unknown) {
  const store = await openSqliteStore(join(userData, 'workspace.db'));
  const service = await openAppService({
    store,
    http: { execute: () => Promise.reject(new Error('No HTTP in seeding.')) },
  });
  await service.importBundle(bundle);
  await service.close();
  store.close();
}

test('loads the trace of a run that finishes immediately', async () => {
  await seedWorkflow({
    bundleVersion: 1,
    requests: [],
    workflow: {
      schemaVersion: 1,
      id: 'wf_instant',
      revision: 1,
      name: 'Instant pass',
      entryNodeId: 'done',
      nodes: [{ id: 'done', type: 'end', outcome: 'passed' }],
      edges: [],
      limits: { maxRunDurationMs: 1000, maxNodeInvocations: 1 },
    },
  });
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-done')).toBeVisible();
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.getByRole('button', { name: 'Run' }).click();
    await page.getByRole('tab', { name: 'Trace' }).click();
    // The stored report loads on its own, without reselecting the run.
    await expect(page.getByTestId('trace')).toContainText('1 invocation');
    await expect(
      page.getByRole('tab', { name: 'History (' + attempt + ')' }),
    ).toBeVisible();
    await page.getByRole('tab', { name: 'Events' }).click();
  }
  await closeApp(app);
});
