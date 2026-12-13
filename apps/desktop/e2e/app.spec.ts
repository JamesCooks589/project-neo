import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from '@playwright/test';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { openAppService } from '@project-neo/app-service';
import { exampleFlow } from '@project-neo/mcp-server';
import { openSqliteStore } from '@project-neo/sqlite-store';

const main = resolve(__dirname, '../dist/src/main/main.js');
const screenshots = resolve(__dirname, '../../../test-results/desktop-e2e');
let userData: string;
let running: ElectronApplication | undefined;

async function launch() {
  running = await electron.launch({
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
  return running;
}

test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'neo-desktop-'));
});
test.afterEach(async () => {
  // A failed test leaves its app open, which keeps the profile locked. An
  // app stuck on a dialog is killed.
  if (running !== undefined) {
    const app = running;
    const closed = app.close().catch(() => undefined);
    const timeout = new Promise((done) => setTimeout(done, 5000, 'timeout'));
    if ((await Promise.race([closed, timeout])) === 'timeout')
      app.process().kill();
  }
  running = undefined;
  // Windows may hold the profile briefly after the process exits.
  rmSync(userData, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
});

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
  // Interact once the app has loaded, as a person would.
  await expect(page.getByTestId('node-create_job')).toBeVisible();
  const history = page.getByRole('tab', { name: 'History (1)' });
  await history.click();
  await expect(history).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('history').getByRole('button').first().click();
  await expect(page.getByTestId('run-status')).toHaveText('passed');
  await closeApp(app);
});

test('keeps every connection drawn while a run updates the board', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  const connections = page.locator('.react-flow__edge');
  await expect(connections).toHaveCount(9);

  // Count on every frame: a run redraws the board many times, and connections
  // that vanish and come back are as wrong as ones that stay away.
  await page.evaluate(() => {
    const seen = { fewest: Infinity };
    Object.assign(window, { seen });
    const count = () => {
      const drawn = document.querySelectorAll('.react-flow__edge').length;
      seen.fewest = Math.min(seen.fewest, drawn);
      requestAnimationFrame(count);
    };
    count();
  });
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByTestId('run-status')).toHaveText('passed');
  // Selecting a step redraws the board too.
  await page.getByTestId('node-poll_request').click();
  await expect(page.getByTestId('node-poll_request')).toHaveClass(
    /is-selected/,
  );

  await expect(connections).toHaveCount(9);
  expect(
    await page.evaluate(
      () => (window as unknown as { seen: { fewest: number } }).seen.fewest,
    ),
  ).toBe(9);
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

test('builds a workflow on the board, saves it and runs it', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();

  await page.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Smoke test');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByTestId('node-passed')).toBeVisible();
  await expect(page.getByTestId('edit-status')).toContainText('Ready to run');

  // A new condition is not connected yet, so it is flagged.
  await page.getByLabel('Add step').selectOption('condition');
  const condition = page.getByTestId('node-condition_1');
  await expect(condition).toBeVisible();
  await expect(condition).not.toHaveAttribute('data-issues', '0');
  await expect(page.getByTestId('edit-status')).toContainText('to fix');

  const inspector = page.getByTestId('inspector');
  await inspector
    .getByRole('button', { name: /start the workflow here/i })
    .click();
  await inspector.getByLabel('Output true').selectOption('passed');
  await inspector
    .getByLabel('Condition')
    .fill(
      '{"op":"eq","left":{"kind":"literal","value":1},"right":{"kind":"literal","value":1}}',
    );
  await expect(condition).toContainText('1 = 1');

  // Added after the condition, the end step takes its free output.
  await page.getByLabel('Add step').selectOption('end');
  await expect(page.getByTestId('node-end_1')).toBeVisible();
  await inspector.getByLabel('Outcome').selectOption('failed');
  await inspector.getByLabel('Name').fill('Never');
  await expect(page.getByTestId('node-end_1')).toContainText('Never');
  await expect(page.getByTestId('edit-status')).toContainText('Ready to run');
  await expect(condition).toHaveAttribute('data-issues', '0');
  await capture(page, 'editing.png');

  // Typing the name is one undo step.
  await page.getByTestId('node-passed').click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('node-end_1')).not.toContainText('Never');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.getByTestId('node-end_1')).toContainText('Never');

  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('combobox').first()).toContainText(
    'Smoke test (rev 2)',
  );

  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByTestId('run-status')).toHaveText('passed');
  await expect(page.getByTestId('node-end_1')).toHaveAttribute(
    'data-status',
    'skipped',
  );
  await capture(page, 'edited-run.png');
  await closeApp(app);
});

test('connects steps by dragging and deletes a connection', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  const logs: string[] = [];
  page.on('console', (entry) => logs.push(entry.type() + ': ' + entry.text()));
  await page.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Drag test');
  await page.getByRole('button', { name: 'Create' }).click();
  await page.getByLabel('Add step').selectOption('assert');
  await page
    .getByTestId('inspector')
    .getByRole('button', { name: /start/i })
    .click();

  // Drag from the output and drop anywhere on the other step.
  // A busy machine can miss the start of a drag, so try again until it lands.
  await expect(async () => {
    await page.getByTestId('port-assert_1-pass').hover();
    await page.mouse.down();
    const target = (await page.getByTestId('node-passed').boundingBox())!;
    await page.mouse.move(
      target.x + target.width / 2,
      target.y + target.height / 2,
      { steps: 10 },
    );
    await page.mouse.up();
    await expect(
      page.getByTestId('inspector').getByLabel('Output pass'),
    ).toHaveValue('passed', { timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId('edit-status')).toContainText('Ready to run');

  // Click the middle of the connection's path, measured on screen. The board
  // may still be settling after the change, so measure again until it selects.
  await expect(async () => {
    const point = await page.evaluate(() => {
      const path = document.querySelector<SVGPathElement>(
        '.react-flow__edge path.react-flow__edge-path',
      );
      const matrix = path?.getScreenCTM();
      if (path == null || matrix == null) return undefined;
      const middle = path.getPointAtLength(path.getTotalLength() / 2);
      return {
        x: middle.x * matrix.a + middle.y * matrix.c + matrix.e,
        y: middle.x * matrix.b + middle.y * matrix.d + matrix.f,
      };
    });
    const dom = await page.evaluate(() => ({
      edges: document.querySelectorAll('.react-flow__edge').length,
      handles: [...document.querySelectorAll('.react-flow__handle')].map(
        (handle) =>
          (handle.getAttribute('data-handleid') ?? '?') +
          '@' +
          (handle.getAttribute('data-nodeid') ?? '?'),
      ),
    }));
    expect(point, JSON.stringify({ dom, logs })).toBeDefined();
    await page.mouse.click(point!.x, point!.y);
    await expect(page.getByTestId('inspector')).toContainText('Connection', {
      timeout: 1000,
    });
  }).toPass({ timeout: 10_000 });
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await expect(page.getByTestId('edit-status')).toContainText('to fix');

  // Closing with unsaved changes asks first. The native dialog is answered
  // by replacing it: first "Keep editing", then "Discard changes".
  const answer = (choice: number) =>
    app.evaluate(({ dialog }, value) => {
      const asked = globalThis as { asked?: number };
      asked.asked = 0;
      dialog.showMessageBoxSync = () => {
        asked.asked! += 1;
        return value;
      };
    }, choice);
  await answer(1);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.close(),
  );
  await expect
    .poll(() => app.evaluate(() => (globalThis as { asked?: number }).asked))
    .toBe(1);
  await expect(page.getByTestId('edit-status')).toContainText('Unsaved');

  await answer(0);
  const exited = app.waitForEvent('close');
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  await exited;
  running = undefined;
});

test('creates, tries and saves a request, and opens one from the board', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();

  await page.getByRole('tab', { name: 'Requests' }).click();
  await page.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Echo test');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create' })
    .click();
  const form = page.getByTestId('request-form');
  await expect(form.getByLabel('Request name')).toHaveValue('Echo test');
  await expect(page.getByTestId('request-status')).toContainText('rev 1');

  await form.getByLabel('Method').selectOption('POST');
  await form.getByLabel('Path').fill('/echo');
  await form.getByRole('button', { name: 'Add header' }).click();
  await form.getByLabel('Headers 1 name').fill('X-Trace');
  await form.getByLabel('Headers 1 value', { exact: true }).fill('abc');
  await form.getByLabel('Body type').selectOption('json');
  await form.getByLabel('JSON body').fill('{"hello":"world"}');
  await expect(page.getByTestId('request-status')).toContainText(
    'unsaved changes',
  );
  await expect(page.getByTestId('request-status')).not.toContainText('issue');

  // Trying the draft sends exactly what the form describes.
  const panel = page.getByTestId('send-panel');
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.getByTestId('response-status')).toHaveText('200');
  await expect(panel.getByTestId('response-body')).toContainText('"hello"');
  await expect(panel.getByTestId('response-body')).toContainText(
    '"x-trace": "abc"',
  );
  await capture(page, 'request-editor.png');

  // The board cannot open another request over this unsaved draft.
  await page.getByRole('tab', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('node-create_job').click();
  const open = page
    .getByTestId('inspector')
    .getByRole('button', { name: 'Open saved request' });
  await expect(open).toBeDisabled();

  await page.getByRole('tab', { name: 'Requests' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('request-status')).toHaveText('rev 2');

  // Once saved, a request step on the board opens its saved request.
  await page.getByRole('tab', { name: 'Workflows' }).click();
  await open.click();
  await expect(form.getByLabel('Request name')).toHaveValue('Create job');
  await expect(page.getByText('Used by Create and verify a job')).toBeVisible();
  // A request in use cannot be deleted.
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'Delete' }),
  ).toBeDisabled();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel' })
    .click();

  // An unused one can.
  await page.getByTestId('request-req_echo_test').click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(page.getByTestId('request-req_echo_test')).toHaveCount(0);
  await closeApp(app);
});

test('creates an environment with a secret and sends a request with it', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();

  // A saved request that needs a bearer token secret.
  await page.getByRole('tab', { name: 'Requests' }).click();
  await page.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Echo secured');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create' })
    .click();
  const form = page.getByTestId('request-form');
  await expect(form.getByLabel('Request name')).toHaveValue('Echo secured');
  await form.getByLabel('Method').selectOption('POST');
  await form.getByLabel('Path').fill('/echo');
  await form.getByLabel('Body type').selectOption('json');
  await form.getByLabel('Authentication type').selectOption('bearer');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('request-status')).toHaveText('rev 2');

  // The demo environment shows where the built-in API runs.
  await page.getByRole('tab', { name: 'Environments' }).click();
  await page.getByTestId('environment-demo-fixture').click();
  const values = page.getByTestId('values');
  const baseUrl = await values
    .getByLabel('Value 1', { exact: true })
    .inputValue();
  expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

  await page.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Staging');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create' })
    .click();
  // Wait for the new environment itself; the demo one is at rev 1 too.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('environment-staging')).toHaveClass(
    /is-current/,
  );
  const status = page.getByTestId('environment-status');
  await expect(status).toHaveText('rev 1');
  await expect(values.getByLabel('Value 1', { exact: true })).toHaveValue(
    'https://',
  );
  await values.getByLabel('Value 1', { exact: true }).fill(baseUrl);
  await values.getByRole('button', { name: 'Add value' }).click();
  await values.getByLabel('Value 2 name').fill('retries');
  await values.getByLabel('Value 2 type').selectOption('json');
  await values.getByLabel('Value 2', { exact: true }).fill('{');
  await expect(values.getByText('Not valid JSON yet.')).toBeVisible();
  await values.getByLabel('Value 2', { exact: true }).fill('3');
  await expect(status).toContainText('unsaved changes');
  await expect(page.getByRole('tab', { name: 'Environments •' })).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(status).toHaveText('rev 2');
  await expect(page.getByTestId('environment-staging')).toContainText(baseUrl);

  // The request's secret is suggested; once stored, its value is never shown.
  const secrets = page.getByTestId('secrets-panel');
  await secrets.getByRole('button', { name: '+ token' }).click();
  await expect(secrets.getByLabel('Secret name')).toHaveValue('token');
  await secrets.getByLabel('Secret value').fill('tok-e2e-123');
  await secrets.getByRole('button', { name: 'Add secret' }).click();
  await expect(secrets.getByTestId('secret-token')).toContainText(
    'Used by Echo secured',
  );
  await expect(secrets.getByLabel('Secret value')).toHaveValue('');
  await expect(secrets.getByRole('button', { name: '+ token' })).toHaveCount(0);
  await capture(page, 'environments.png');

  // Sending with Staging uses its secret, and the response hides it.
  await page.getByRole('tab', { name: 'Requests' }).click();
  await page
    .getByLabel('Environment', { exact: true })
    .selectOption({ label: 'Staging' });
  const panel = page.getByTestId('send-panel');
  await panel.getByRole('button', { name: 'Send' }).click();
  const sentStatus = panel.getByTestId('response-status');
  await expect(sentStatus).toBeVisible();
  // On failure, show the error the panel reports.
  expect(
    await sentStatus.textContent(),
    (await panel.getByTestId('send-result').textContent()) ?? '',
  ).toBe('200');
  await expect(panel.getByTestId('response-body')).toContainText(
    '"authorization"',
  );
  expect(await page.content()).not.toContain('tok-e2e-123');

  // Deleting the environment removes its secrets too.
  await page.getByRole('tab', { name: 'Environments' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(page.getByTestId('environment-staging')).toHaveCount(0);
  await closeApp(app);

  const store = await openSqliteStore(join(userData, 'workspace.db'));
  try {
    const service = await openAppService({
      store,
      http: { execute: () => Promise.reject(new Error('offline')) },
    });
    expect((await service.environments.list()).map((item) => item.id)).toEqual([
      'demo-fixture',
    ]);
    await service.close();
  } finally {
    store.close();
  }
  expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).not.toContain(
    'staging',
  );
});

test('exports a workflow and imports a changed copy, warning about its secrets', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();
  const exported = join(userData, 'exported.neo.json');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, exported);

  await page.getByRole('button', { name: 'Export…' }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export workflow' });
  await expect(exportDialog).toContainText('3 saved requests');
  await expect(exportDialog).toContainText('This workflow uses no secrets.');
  await exportDialog.getByRole('button', { name: 'Choose file…' }).click();
  await expect(page.getByTestId('notice')).toContainText('Exported to');
  const bundle = JSON.parse(readFileSync(exported, 'utf8')) as {
    requests: { id: string; auth?: unknown }[];
    workflow: { id: string; name: string };
  };
  expect(bundle.workflow.id).toBe('wf_job_polling');

  // Someone changes it and sends it back: a new workflow, and a request that
  // now needs a secret.
  bundle.workflow.id = 'wf_partner';
  bundle.workflow.name = 'Partner flow';
  bundle.requests[0]!.auth = {
    kind: 'bearer',
    token: { kind: 'secret', name: 'partner_token' },
  };
  const received = join(userData, 'received.neo.json');
  writeFileSync(received, JSON.stringify(bundle));
  const choose = (path: string) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [file],
      });
    }, path);
  await choose(received);

  await page.getByRole('button', { name: 'Import…' }).click();
  const importDialog = page.getByRole('dialog', { name: 'Import workflow' });
  const changes = importDialog.getByTestId('import-changes');
  await expect(changes).toContainText(
    'Overwrites yoursRequest Create jobalso changes Create and verify a job',
  );
  await expect(changes).toContainText('NewWorkflow Partner flow');
  await expect(changes).toContainText('Already hereRequest Get job status');
  const secret = importDialog.getByTestId('needed-secret-partner_token');
  await expect(secret).toContainText('Not set anywhere yet');
  await expect(secret).toContainText('request "Create job" → bearer token');
  await expect(importDialog.getByTestId('needed-secrets')).toContainText(
    'Ask whoever sent you this file where to find them',
  );
  await expect(importDialog.getByTestId('needed-values')).toContainText(
    'Set in Local demo API',
  );
  await capture(page, 'import.png');

  // Overwriting needs saying so.
  const confirm = importDialog.getByRole('button', { name: 'Import' });
  await expect(confirm).toBeDisabled();
  await importDialog.getByLabel(/Overwrite 1 existing definition/).check();
  await confirm.click();
  await expect(page.getByTestId('notice')).toContainText(
    'Imported Partner flow. It needs values for partner_token',
  );
  await expect(page.getByLabel('Workflow', { exact: true })).toHaveValue(
    'wf_partner',
  );
  await page.getByRole('button', { name: 'Add them in Environments' }).click();
  await expect(page.getByRole('tab', { name: 'Environments' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  // A file that is not a workflow is refused with a reason.
  await page.getByRole('tab', { name: 'Workflows' }).click();
  const broken = join(userData, 'broken.json');
  writeFileSync(broken, 'not json');
  await choose(broken);
  await page.getByRole('button', { name: 'Import…' }).click();
  const problem = page.getByRole('dialog', { name: 'Can’t import this file' });
  await expect(problem).toContainText('not valid JSON');
  await problem.getByRole('button', { name: 'Close' }).click();
  await expect(problem).toHaveCount(0);
  await closeApp(app);
});

test('lets an AI agent show a flow, and run one only when allowed', async () => {
  // Any free port, so a copy of the app already open does not get in the way.
  writeFileSync(
    join(userData, 'agents.json'),
    JSON.stringify({ version: 1, port: 0 }),
  );
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();
  // Keep what is copied, without touching the real clipboard.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      Object.assign(globalThis, { copied: text });
    };
  });

  await page.getByRole('tab', { name: 'AI agents' }).click();
  const access = page.getByTestId('agents');
  const connect = access.getByLabel('Let agents connect');
  const allowRuns = access
    .getByRole('group', { name: 'Let agents run flows in' })
    .getByLabel('Local demo API');
  await expect(connect).not.toBeChecked();
  await expect(allowRuns).toBeDisabled();
  await expect(allowRuns).not.toBeChecked();
  // The boxes change once the main process confirms, so click, not check.
  await connect.click();
  await expect(connect).toBeChecked();
  await access
    .getByRole('button', { name: 'Copy Claude Code command' })
    .click();
  await expect(access.getByRole('button', { name: 'Copied' })).toBeVisible();
  const command = await app.evaluate(
    () => (globalThis as unknown as { copied: string }).copied,
  );
  const [, url, authorization] =
    /project-neo (\S+) --header "Authorization: ([^"]+)"/.exec(command)!;
  // The page is given the address but never the key.
  await expect(access).toContainText(url!);
  expect(await page.content()).not.toContain(authorization!.slice(7));

  const agent = new Client({ name: 'e2e-agent', version: '1.0.0' });
  await agent.connect(
    new StreamableHTTPClientTransport(new URL(url!), {
      requestInit: { headers: { authorization: authorization! } },
    }),
  );
  try {
    const run = () =>
      agent.callTool({
        name: 'run_flow',
        arguments: {
          flowId: 'wf_job_polling',
          environmentId: 'demo-fixture',
        },
      });
    expect((await run()).isError).toBe(true);
    expect(
      (
        await agent.callTool({
          name: 'save_flow',
          arguments: { flow: exampleFlow },
        })
      ).isError,
    ).toBeFalsy();
    await expect(access).toContainText(
      'Saved Create an order and wait until it is paid',
    );
    await expect(access).toContainText('Could not run Create and verify a job');
    await capture(page, 'agents.png');

    // The user decides when to look at it.
    await page.getByRole('tab', { name: 'Workflows' }).click();
    const notice = page.getByTestId('notice');
    await expect(notice).toContainText(
      'An AI agent added Create an order and wait until it is paid.',
    );
    await expect(page.getByTestId('node-create_job')).toBeVisible();
    await notice.getByRole('button', { name: 'Show it' }).click();
    await expect(page.getByTestId('node-create_order')).toBeVisible();
    await expect(page.locator('.react-flow__edge')).toHaveCount(6);
    // Its notes explain it: the whole flow, and each step.
    await expect(page.getByTestId('workflow-note')).toContainText(
      'paid for in the background',
    );
    const repeat = page.getByTestId('node-wait_until_paid');
    await expect(repeat).toContainText('Payment takes a few seconds');
    await repeat.locator('.repeat-title').click();
    await expect(page.getByTestId('step-note')).toContainText(
      'Payment takes a few seconds',
    );
    await capture(page, 'agent-flow.png');

    // Notes can be written by hand too.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByTestId('node-create_order').click();
    await page
      .getByRole('textbox', { name: 'Note' })
      .fill(
        'Any product will do here, so this orders a single book each time.',
      );
    await expect(page.getByTestId('node-create_order')).toContainText(
      'Any product will do here',
    );
    await capture(page, 'notes-editing.png');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByTestId('edit-status')).toHaveCount(0);
    await expect(page.getByTestId('node-create_order')).toContainText(
      'Any product will do here',
    );
    await capture(page, 'notes.png');

    // A run the agent starts plays on the board like any other.
    await page
      .getByLabel('Workflow', { exact: true })
      .selectOption('wf_job_polling');
    await expect(page.getByTestId('node-create_job')).toBeVisible();
    await page.getByRole('tab', { name: 'AI agents' }).click();
    await allowRuns.click();
    await expect(allowRuns).toBeChecked();
    await page.getByRole('tab', { name: 'Workflows' }).click();
    const result = await run();
    expect(result.isError).toBeFalsy();
    await expect(page.getByTestId('run-status')).toHaveText('passed');
    await page.getByRole('tab', { name: /^History/ }).click();
    await expect(page.getByTestId('history')).toContainText('by an agent');
    await capture(page, 'agent-run.png');

    await page.getByRole('tab', { name: 'AI agents' }).click();
    await capture(page, 'agents-allowed.png');
    await connect.click();
    await expect(connect).not.toBeChecked();
    await expect(run()).rejects.toThrow();
  } finally {
    await agent.close();
  }
  await closeApp(app);
});
