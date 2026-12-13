import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  // The computer's own pointer may be over the window; only tests move it.
  await running.firstWindow();
  await running.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      window.setIgnoreMouseEvents(true);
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

/** Runs the demo workflow with the values it suggests. */
async function runDemo(page: Page) {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Run Create and verify a job' })
    .getByRole('button', { name: 'Run', exact: true })
    .click();
}

/** Where the only project in a new profile keeps its files. */
function projectFolder() {
  const projects = join(userData, 'projects');
  return join(projects, readdirSync(projects)[0]!);
}

/** Picks an entry of the project or environment menu at the top. */
async function choose(page: Page, menu: string, entry: string) {
  await page.getByRole('button', { name: new RegExp('^' + menu) }).click();
  await page
    .getByRole('menu')
    .getByRole(/…$/.test(entry) ? 'menuitem' : 'menuitemradio', {
      name: entry,
      exact: true,
    })
    .click();
}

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

  await runDemo(page);
  await expect(
    page.getByRole('button', { name: 'Cancel', exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('iteration')).toBeVisible();
  await expect(page.getByTestId('run-status')).toHaveText('Passed');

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

  // The run is listed step by step; picking one shows what it did.
  const steps = page.getByTestId('run-steps').getByRole('button');
  await expect(steps).toHaveCount(15);
  await steps.filter({ hasText: 'Poll requestround 2' }).click();
  const result = page.getByTestId('step-result');
  await expect(result).toContainText('2 of 3');
  await expect(result.getByTestId('response-status')).toHaveText('200');
  await expect(result.getByTestId('response-body')).toContainText('processing');
  await result.getByRole('button', { name: 'Next time' }).click();
  await expect(result.getByTestId('response-body')).toContainText('completed');
  await capture(page, 'step-result.png');
  // So does clicking a step on the board.
  await page.getByTestId('node-job_accepted').click();
  await expect(result.getByTestId('checks')).toContainText('It was 202');
  await expect(result).toContainText('So the run took the true path');
  await page.getByRole('button', { name: 'Close step' }).click();
  await expect(steps).toHaveCount(15);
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
  await expect(page.getByTestId('run-status')).toHaveText('Passed');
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
  await runDemo(page);
  await expect(page.getByTestId('run-status')).toHaveText('Passed');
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
async function seedWorkflow(bundle: unknown, folder = userData) {
  const store = await openSqliteStore(join(folder, 'workspace.db'));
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
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(
      page.getByRole('tab', { name: 'History (' + attempt + ')' }),
    ).toBeVisible();
    // The stored report loads on its own, without reselecting the run.
    await page.getByTestId('run-steps').getByRole('button').click();
    await expect(page.getByTestId('step-result')).toContainText(
      'The run ended here as passed.',
    );
    await page.getByRole('button', { name: 'Close step' }).click();
  }
  await closeApp(app);
});

test('builds a workflow on the board, saves it and runs it', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();

  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Smoke test');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByTestId('node-passed')).toBeVisible();
  await expect(page.getByTestId('edit-status')).toContainText('Ready to run');

  // Added ahead of the first step, a condition becomes the start and leads
  // on to it. Its other output leads nowhere yet, so it is flagged.
  await page.getByTestId('add-before-passed').click();
  const choices = page.getByRole('dialog', { name: 'Add a step' });
  await expect(choices.getByTestId('add-end')).toHaveCount(0);
  await capture(page, 'add-step.png');
  await choices.getByTestId('add-condition').click();
  const condition = page.getByTestId('node-condition_1');
  await expect(condition).toBeVisible();
  await expect(condition).toContainText('Start');
  await expect(condition).not.toHaveAttribute('data-issues', '0');
  await expect(page.getByTestId('edit-status')).toContainText('to fix');

  const inspector = page.getByTestId('inspector');
  await expect(inspector.getByLabel('Output true')).toHaveValue('passed');
  await inspector.getByLabel('Value', { exact: true }).fill('1');
  await inspector.getByLabel('Compared with', { exact: true }).fill('1');
  await expect(condition).toContainText('1 = 1');

  // Its free output offers to add what comes next.
  await page.getByTestId('add-after-condition_1-false').click();
  await choices.getByTestId('add-end').click();
  await expect(page.getByTestId('node-end_1')).toBeVisible();
  await inspector.getByLabel('Outcome').selectOption('failed');
  await inspector.getByLabel('Name').fill('Never');
  await expect(page.getByTestId('node-end_1')).toContainText('Never');
  await expect(page.getByTestId('edit-status')).toContainText('Ready to run');
  await expect(condition).toHaveAttribute('data-issues', '0');
  await capture(page, 'editing.png');

  // Typing the name is one undo step.
  await page.getByTestId('node-passed').click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByTestId('node-end_1')).not.toContainText('Never');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByTestId('node-end_1')).toContainText('Never');

  await expect(page.getByTestId('workflow-wf_smoke_test')).toContainText(
    'Not run here yet',
  );
  // Running saves first, so what runs is what is on the board.
  await page.getByRole('button', { name: 'Save and run', exact: true }).click();
  await expect(page.getByTestId('run-status')).toHaveText('Passed');
  await expect(page.getByTestId('node-end_1')).toHaveAttribute(
    'data-status',
    'skipped',
  );
  await expect(page.getByTestId('workflow-wf_smoke_test')).toContainText(
    'Passed just now',
  );
  await capture(page, 'edited-run.png');
  await closeApp(app);
});

test('builds a flow from saved requests by choosing, without any JSON', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Look up a job');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByTestId('add-before-passed').click();
  await page.getByTestId('add-req_create_job').click();
  await expect(page.getByTestId('node-request_1')).toContainText('Create job');
  // What the request needs from the environment is taken care of.
  await expect(page.getByTestId('edit-status')).toContainText('Ready to run');

  // Run once, so the real response can be chosen from.
  await page.getByRole('button', { name: 'Save and run' }).click();
  await expect(page.getByTestId('run-status')).toHaveText('Passed');

  await page.getByTestId('add-between-request_1-response').click();
  await page.getByLabel('Search steps').fill('job status');
  await page.keyboard.press('Enter');
  const second = page.getByTestId('node-request_2');
  await expect(second).toContainText('Get job status');
  await expect(second).not.toHaveAttribute('data-issues', '0');
  const values = page.getByTestId('request-values');
  await values.getByRole('button', { name: /Needs a value/ }).click();
  await values
    .getByLabel('jobId comes from')
    .selectOption({ label: 'Create job' });
  const field = values.getByLabel('jobId field');
  await field.selectOption('at:/response/json/jobId');
  await expect(field.locator('option:checked')).toContainText('jobId = "');
  await expect(second).toHaveAttribute('data-issues', '0');
  await capture(page, 'choosing-values.png');

  // A check starts out useful, and reads as a sentence.
  await page.getByTestId('add-between-request_2-response').click();
  await page.getByTestId('add-assert').click();
  const check = page.getByTestId('node-assert_1');
  await expect(check).toContainText('Get job status › status code < 400');
  const inspector = page.getByTestId('inspector');
  await inspector.getByRole('button', { name: 'Add another check' }).click();
  await inspector.getByLabel('Value 2 field').selectOption('other');
  await inspector.getByLabel('Value 2 field name').fill('state');
  await inspector.getByLabel('Comparison 2').selectOption('is');
  await inspector
    .getByLabel('Compared with 2', { exact: true })
    .fill('processing');
  await expect(check).toContainText('and Get job status › state =');
  await capture(page, 'choosing-checks.png');
  await page.getByRole('button', { name: 'Save and run' }).click();
  await expect(page.getByTestId('checks')).toContainText('It was "processing"');
  await expect(page.getByTestId('run-status')).toHaveText('Passed');
  await closeApp(app);
});

test('connects steps by dragging and deletes a connection', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  const logs: string[] = [];
  page.on('console', (entry) => logs.push(entry.type() + ': ' + entry.text()));
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Drag test');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  // Added at the start, then cut off from what follows.
  await page.getByRole('button', { name: '+ Add step' }).click();
  await page.getByTestId('add-assert').click();
  await page
    .getByTestId('inspector')
    .getByLabel('Output pass')
    .selectOption('');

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

  // Dropped on the board instead, a connection asks which step to add there.
  await page.getByTestId('port-assert_1-pass').hover();
  await page.mouse.down();
  const pane = (await page.locator('.react-flow').boundingBox())!;
  const drop = { x: pane.x + 80, y: pane.y + pane.height - 220 };
  await page.mouse.move(drop.x, drop.y, { steps: 10 });
  await page.mouse.up();
  await page.getByLabel('Search steps').fill('fail');
  await page.getByTestId('add-end').click();
  const dropped = (await page.getByTestId('node-end_1').boundingBox())!;
  expect(Math.abs(dropped.x - drop.x)).toBeLessThan(8);
  expect(Math.abs(dropped.y - drop.y)).toBeLessThan(8);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await page.getByTestId('add-between-assert_1-pass').click();
  await page.getByTestId('add-condition').click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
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

test('shows a long workflow readably, says what it needs and why it failed', async () => {
  const steps = 8;
  const id = (index: number) => 'echo_' + index;
  // Added to the demo project, whose API has an endpoint to call.
  const before = await launch();
  await expect(
    (await before.firstWindow()).getByTestId('node-create_job'),
  ).toBeVisible();
  await closeApp(before);
  const bundle = {
    bundleVersion: 1,
    requests: [
      {
        id: 'req_echo',
        revision: 1,
        name: 'Echo',
        method: 'GET',
        url: {
          base: { kind: 'environment', name: 'baseUrl' },
          path: '/health',
        },
        auth: { kind: 'bearer', token: { kind: 'secret', name: 'session' } },
      },
    ],
    workflow: {
      schemaVersion: 1,
      id: 'wf_long',
      revision: 1,
      name: 'A long one',
      environmentRequirements: ['baseUrl'],
      entryNodeId: id(0),
      nodes: [
        ...Array.from({ length: steps }, (_, index) => ({
          id: id(index),
          type: 'request',
          requestRef: { id: 'req_echo' },
        })),
        {
          id: 'check_last',
          type: 'assert',
          predicate: {
            op: 'eq',
            left: {
              kind: 'stepOutput',
              nodeId: id(steps - 1),
              path: '/response/status',
            },
            right: { kind: 'literal', value: 201 },
          },
        },
        { id: 'done', type: 'end', outcome: 'passed' },
      ],
      edges: [
        ...Array.from({ length: steps }, (_, index) => ({
          from: id(index),
          port: 'response',
          to: index + 1 < steps ? id(index + 1) : 'check_last',
        })),
        { from: 'check_last', port: 'pass', to: 'done' },
      ],
      limits: { maxRunDurationMs: 10_000, maxNodeInvocations: 20 },
    },
  };
  await seedWorkflow(bundle, projectFolder());
  const app = await launch();
  const page = await app.firstWindow();
  await page.getByTestId('workflow-wf_long').click();
  const first = page.getByTestId('node-' + id(0));
  const check = page.getByTestId('node-check_last');
  await expect(first).toBeInViewport({ ratio: 0.99 });
  expect((await first.boundingBox())!.width).toBeGreaterThan(170);
  await expect(check).not.toBeInViewport();

  // What is missing is said before running, with a way to add it.
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await expect(run).toBeDisabled();
  await capture(page, 'missing-secret.png');
  await page
    .getByRole('button', {
      name: 'Local demo API needs the secret session before this can run',
    })
    .click();
  const secrets = page.getByTestId('secrets-panel');
  await secrets.getByLabel('Secret name').fill('session');
  await secrets.getByLabel('Secret value').fill('hunter2');
  await secrets.getByRole('button', { name: 'Add secret' }).click();
  await page.getByRole('tab', { name: 'Workflows' }).click();

  // The board follows the run to the step that failed.
  await run.click();
  await expect(page.getByTestId('run-status')).toHaveText('Failed');
  await expect(check).toBeInViewport({ ratio: 0.99 });
  const why = 'Check last: Echo 7 returned 200, expected 201';
  await expect(page.getByTestId('run-problem')).toHaveText(why);
  await capture(page, 'long-run.png');

  // The wheel scrolls, and picking a step in the list brings it into view.
  await page.getByTestId('run-steps').getByRole('button').first().click();
  await expect(first).toBeInViewport({ ratio: 0.99 });
  await page
    .locator('.react-flow__pane')
    .hover({ position: { x: 20, y: 300 } });
  const start = (await first.boundingBox())!;
  await page.mouse.wheel(0, 200);
  await expect
    .poll(async () => (await first.boundingBox())!.y)
    .toBeLessThan(start.y - 50);
  expect((await first.boundingBox())!.width).toBeCloseTo(start.width, 3);

  // An earlier run is not called the last one.
  await page.getByRole('button', { name: 'Close step' }).click();
  await run.click();
  await expect(page.getByRole('tab', { name: 'History (2)' })).toBeVisible();
  await page.getByRole('tab', { name: /^History/ }).click();
  const history = page.getByTestId('history').getByRole('button');
  await expect(history.first()).toContainText(why);
  await expect(page.locator('.shown-run')).toContainText('Last run');
  await history.last().click();
  await expect(page.locator('.shown-run')).toContainText('Run from');
  await capture(page, 'earlier-run.png');
  await closeApp(app);
});

test('lets steps be moved and widened, and tidied up again', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  const step = page.getByTestId('node-download_result');
  const box = async () => (await step.boundingBox())!;
  const other = page.getByTestId('node-create_job');
  const tidy = page.getByRole('button', { name: 'Tidy up' });
  await expect(step).toBeVisible();
  await expect(tidy).toHaveCount(0);
  const start = await box();
  const otherStart = (await other.boundingBox())!;
  const drag = async (
    from: { x: number; y: number },
    by: { x: number; y: number },
  ) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + by.x / 2, from.y + by.y / 2, { steps: 6 });
    await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
    await page.mouse.up();
  };

  // Not so far that it covers another step, or scrolls a small board.
  await drag({ x: start.x + 20, y: start.y + 12 }, { x: -60, y: 20 });
  await expect(tidy).toBeVisible();
  const moved = await box();
  expect(Math.abs(moved.x - start.x + 60)).toBeLessThan(12);
  expect(Math.abs(moved.y - start.y - 20)).toBeLessThan(12);
  // Nothing else moves, and neither does the view.
  expect(await other.boundingBox()).toEqual(otherStart);

  await drag(
    { x: moved.x + moved.width - 1, y: moved.y + moved.height / 2 },
    { x: 90, y: 0 },
  );
  await expect
    .poll(async () => (await box()).width)
    .toBeGreaterThan(moved.width + 70);
  const widened = await box();
  expect(Math.abs(widened.x - moved.x)).toBeLessThan(2);
  await capture(page, 'arranged.png');

  // It is not a change to the workflow, so there is nothing to save.
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await closeApp(app);

  const again = await launch();
  const later = await again.firstWindow();
  const kept = later.getByTestId('node-download_result');
  const normal = later.getByTestId('node-create_job');
  await expect(kept).toBeVisible();
  const ratio = async () =>
    (await kept.boundingBox())!.width / (await normal.boundingBox())!.width;
  expect(await ratio()).toBeGreaterThan(1.2);
  await later.getByRole('button', { name: 'Tidy up' }).click();
  await expect(later.getByRole('button', { name: 'Tidy up' })).toHaveCount(0);
  await expect.poll(ratio).toBeCloseTo(1, 2);
  await closeApp(again);
});

test('asks for the values a workflow needs before running it', async () => {
  await seedWorkflow({
    bundleVersion: 1,
    requests: [],
    workflow: {
      schemaVersion: 1,
      id: 'wf_inputs',
      revision: 1,
      name: 'Check a quantity',
      inputs: {
        quantity: { type: 'number', required: true },
        currency: { type: 'string', default: 'GBP' },
      },
      entryNodeId: 'check',
      nodes: [
        {
          id: 'check',
          type: 'assert',
          name: 'Enough was ordered',
          predicate: {
            op: 'gte',
            left: { kind: 'workflowInput', name: 'quantity' },
            right: { kind: 'literal', value: 10 },
          },
        },
        { id: 'done', type: 'end', outcome: 'passed' },
      ],
      edges: [{ from: 'check', port: 'pass', to: 'done' }],
      limits: { maxRunDurationMs: 1000, maxNodeInvocations: 5 },
    },
  });
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-check')).toBeVisible();
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await run.click();
  const dialog = page.getByRole('dialog', { name: 'Run Check a quantity' });
  const go = dialog.getByRole('button', { name: 'Run', exact: true });
  await expect(dialog.getByLabel('currency')).toHaveValue('GBP');
  await expect(go).toBeDisabled();
  await dialog.getByLabel('quantity').fill('a few');
  await expect(dialog).toContainText('Enter a number.');
  await expect(go).toBeDisabled();
  await dialog.getByLabel('quantity').fill('4');
  await capture(page, 'run-inputs.png');
  await go.click();
  await expect(page.getByTestId('run-status')).toHaveText('Failed');
  await page.getByTestId('node-check').click();
  await expect(page.getByTestId('checks')).toContainText('It was 4');
  await capture(page, 'failed-check.png');

  // The last values are offered again, to change one and run once more.
  await run.click();
  await expect(dialog.getByLabel('quantity')).toHaveValue('4');
  await dialog.getByLabel('quantity').fill('12');
  await go.click();
  await expect(page.getByTestId('run-status')).toHaveText('Passed');
  await closeApp(app);
});

test('creates, tries and saves a request, and opens one from the board', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();

  await page.getByRole('tab', { name: 'Requests' }).click();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Echo test');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create', exact: true })
    .click();
  const form = page.getByTestId('request-form');
  await expect(form.getByLabel('Request name')).toHaveValue('Echo test');
  await expect(page.getByTestId('request-status')).toContainText('Saved');

  await form.getByLabel('Method').selectOption('POST');
  await form.getByLabel('Path').fill('/echo');
  await form.getByRole('button', { name: 'Add header' }).click();
  await form.getByLabel('Headers 1 name').fill('X-Trace');
  await form.getByLabel('Headers 1 value', { exact: true }).fill('abc');
  await form.getByLabel('Body type').selectOption('json');
  await form.getByLabel('JSON body').fill('{"hello":"world"}');
  await expect(page.getByTestId('request-status')).toContainText(
    'Unsaved changes',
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
  await page.getByTestId('node-create_job').click();
  const open = page
    .getByTestId('inspector')
    .getByRole('button', { name: 'Open saved request' });
  await expect(open).toBeDisabled();

  await page.getByRole('tab', { name: 'Requests' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('request-status')).toHaveText('Saved');

  // Once saved, a request step on the board opens its saved request.
  await page.getByRole('tab', { name: 'Workflows' }).click();
  await open.click();
  await expect(form.getByLabel('Request name')).toHaveValue('Create job');
  await expect(page.getByText('Used by Create and verify a job')).toBeVisible();
  // A request in use cannot be deleted.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(
    page
      .getByRole('dialog')
      .getByRole('button', { name: 'Delete', exact: true }),
  ).toBeDisabled();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();

  // An unused one can.
  await page.getByTestId('request-req_echo_test').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete', exact: true })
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
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Echo secured');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create', exact: true })
    .click();
  const form = page.getByTestId('request-form');
  await expect(form.getByLabel('Request name')).toHaveValue('Echo secured');
  await form.getByLabel('Method').selectOption('POST');
  await form.getByLabel('Path').fill('/echo');
  await form.getByLabel('Body type').selectOption('json');
  await form.getByLabel('Authentication type').selectOption('bearer');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('request-status')).toHaveText('Saved');

  // The demo environment shows where the built-in API runs.
  await page.getByRole('tab', { name: 'Environments' }).click();
  await page.getByTestId('environment-demo-fixture').click();
  const values = page.getByTestId('values');
  const baseUrl = await values
    .getByLabel('Value 1', { exact: true })
    .inputValue();
  expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Staging');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create', exact: true })
    .click();
  // Wait for the new environment itself; the demo one is saved too.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('environment-staging')).toHaveClass(
    /is-current/,
  );
  const status = page.getByTestId('environment-status');
  await expect(status).toHaveText('Saved');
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
  await expect(status).toContainText('Unsaved changes');
  await expect(page.getByRole('tab', { name: 'Environments •' })).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(status).toHaveText('Saved');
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

  // The environment being edited is the one in use everywhere. Sending with
  // Staging uses its secret, and the response hides it.
  await expect(
    page.getByRole('button', { name: 'Environment: Staging' }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Requests' }).click();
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
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(page.getByTestId('environment-staging')).toHaveCount(0);
  await closeApp(app);

  const store = await openSqliteStore(join(projectFolder(), 'workspace.db'));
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
  expect(
    readFileSync(join(projectFolder(), 'secrets.json'), 'utf8'),
  ).not.toContain('staging');
});

test('exports a workflow and imports a changed copy, warning about its secrets', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();
  const exported = join(userData, 'exported.neo.json');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, exported);

  await choose(page, 'More actions', 'Export…');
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
  const chooseFile = (path: string) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [file],
      });
    }, path);
  await chooseFile(received);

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
  await expect(page.getByTestId('workflow-title')).toHaveText('Partner flow');
  await page.getByRole('button', { name: 'Add them in Environments' }).click();
  await expect(page.getByRole('tab', { name: 'Environments' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  // A file that is not a workflow is refused with a reason.
  await page.getByRole('tab', { name: 'Workflows' }).click();
  const broken = join(userData, 'broken.json');
  writeFileSync(broken, 'not json');
  await chooseFile(broken);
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
    .getByRole('group', { name: 'Let agents run workflows in Demo project' })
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

  // Each agent gets its own details and steps.
  await access.getByRole('radio', { name: 'Codex' }).check();
  await expect(access.getByTestId('agent-steps')).toContainText('config.toml');
  await access.getByRole('button', { name: 'Copy Codex settings' }).click();
  await expect
    .poll(() =>
      app.evaluate(() => (globalThis as unknown as { copied: string }).copied),
    )
    .toContain('[mcp_servers.project-neo]');

  const agent = new Client({ name: 'e2e-agent', version: '1.0.0' });
  await agent.connect(
    new StreamableHTTPClientTransport(new URL(url!), {
      requestInit: { headers: { authorization: authorization! } },
    }),
  );
  try {
    const listed = await agent.callTool({ name: 'list_projects' });
    const [{ id: projectId }] = (
      JSON.parse((listed.content as { text: string }[])[0]!.text) as {
        projects: [{ id: string }];
      }
    ).projects;
    const run = () =>
      agent.callTool({
        name: 'run_flow',
        arguments: {
          projectId,
          flowId: 'wf_job_polling',
          environmentId: 'demo-fixture',
        },
      });
    expect((await run()).isError).toBe(true);
    expect(
      (
        await agent.callTool({
          name: 'save_flow',
          arguments: { projectId, flow: exampleFlow },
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
    const note = page.getByRole('textbox', { name: 'Note' });
    await expect(note).toHaveValue(/Payment takes a few seconds/);
    await capture(page, 'agent-flow.png');

    // Notes can be written by hand too.
    await page.getByTestId('node-create_order').click();
    await note.fill(
      'Any product will do here, so this orders a single book each time.',
    );
    await expect(page.getByTestId('node-create_order')).toContainText(
      'Any product will do here',
    );
    await capture(page, 'notes-editing.png');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('edit-status')).toHaveText(
      'Local demo API needs the secret api_token before this can run',
    );
    await expect(page.getByTestId('node-create_order')).toContainText(
      'Any product will do here',
    );
    await capture(page, 'notes.png');

    // A run the agent starts plays on the board like any other.
    await page.getByTestId('workflow-wf_job_polling').click();
    await expect(page.getByTestId('node-create_job')).toBeVisible();
    await page.getByRole('tab', { name: 'AI agents' }).click();
    await allowRuns.click();
    await expect(allowRuns).toBeChecked();
    await page.getByRole('tab', { name: 'Workflows' }).click();
    const result = await run();
    expect(result.isError).toBeFalsy();
    await expect(page.getByTestId('run-status')).toHaveText('Passed');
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

test('keeps each project’s work apart and asks before dropping changes', async () => {
  const app = await launch();
  const page = await app.firstWindow();
  await expect(page.getByTestId('node-create_job')).toBeVisible();

  await choose(page, 'Project', 'New project…');
  const creating = page.getByRole('dialog', { name: 'New project' });
  await creating.getByLabel('Name').fill('Shop API');
  const address = creating.getByLabel('Where does your API run?');
  await address.fill('localhost:3000');
  await expect(creating.getByRole('button', { name: 'Create' })).toBeDisabled();
  await address.fill('http://localhost:3000');
  await creating.getByRole('button', { name: 'Create' }).click();

  // A new project says what to do first, and has an environment ready.
  await expect(
    page.getByRole('heading', { name: 'No workflows yet' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Environment: Local' }),
  ).toBeVisible();
  await capture(page, 'new-project.png');
  for (const name of ['Checkout', 'Refund an order']) {
    await page
      .getByRole('navigation', { name: 'Workflows' })
      .getByRole('button', { name: 'New', exact: true })
      .click();
    await page.getByRole('dialog').getByLabel('Name').fill(name);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByTestId('workflow-title')).toHaveText(name);
  }
  await page.getByLabel('Search workflows').fill('order ref');
  await expect(page.getByTestId('workflow-wf_checkout')).toHaveCount(0);
  await expect(page.getByTestId('workflow-wf_refund_an_order')).toBeVisible();
  await page.getByLabel('Search workflows').fill('');

  // Moving on with unsaved changes offers to keep them.
  const addStep = async (type: string) => {
    await page.getByRole('button', { name: '+ Add step' }).click();
    await page.getByTestId('add-' + type).click();
  };
  await addStep('assert');
  const leaving = page.getByRole('dialog', { name: 'Unsaved changes' });
  await page.getByTestId('workflow-wf_checkout').click();
  await leaving.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('workflow-title')).toHaveText(
    'Refund an order',
  );
  await page.getByTestId('workflow-wf_checkout').click();
  await leaving.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('workflow-title')).toHaveText('Checkout');
  await page.getByTestId('workflow-wf_refund_an_order').click();
  await expect(page.getByTestId('node-assert_1')).toBeVisible();
  await addStep('condition');
  await page.getByTestId('workflow-wf_checkout').click();
  await leaving.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByTestId('workflow-title')).toHaveText('Checkout');

  // The other project is as it was.
  await page.getByRole('button', { name: 'Project: Shop API' }).click();
  await capture(page, 'project-menu.png');
  await page.keyboard.press('Escape');
  await choose(page, 'Project', 'Demo project');
  await expect(page.getByTestId('node-create_job')).toBeVisible();
  await expect(page.getByTestId('workflow-wf_checkout')).toHaveCount(0);

  // Each project opens where it was left, and the app at the last project.
  await choose(page, 'Project', 'Shop API');
  await expect(page.getByTestId('workflow-title')).toHaveText('Checkout');
  await closeApp(app);
  const again = await launch();
  const later = await again.firstWindow();
  await expect(later.getByTestId('workflow-title')).toHaveText('Checkout');

  // Deleting every project leads back to a way to start.
  for (const name of ['Shop API', 'Demo project']) {
    await expect(
      later.getByRole('button', { name: 'Project: ' + name }),
    ).toBeVisible();
    await choose(later, 'Project', 'Delete this project…');
    const deleting = later.getByRole('dialog', { name: 'Delete project' });
    const confirm = deleting.getByRole('button', { name: 'Delete project' });
    await expect(confirm).toBeDisabled();
    await deleting.getByLabel('Project name').fill(name);
    await confirm.click();
    await expect(deleting).toHaveCount(0);
  }
  await capture(later, 'welcome.png');
  await later.getByRole('button', { name: 'Open the demo' }).click();
  await expect(later.getByTestId('node-create_job')).toBeVisible();
  await closeApp(again);
});
