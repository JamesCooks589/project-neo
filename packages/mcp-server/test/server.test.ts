import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {
  type AppService,
  createMemoryStore,
  openAppService,
  ServiceError,
} from '@project-neo/app-service';
import {
  executionError,
  type HttpTransport,
  validateWorkflowBundle,
} from '@project-neo/workflow-core';
import {
  type AgentActivity,
  type AgentSave,
  type AgentServer,
  type AgentServerOptions,
  exampleFlow,
  formatGuide,
  startAgentServer,
} from '../src';

const key = 'test-key';
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

type Flow = {
  requests: Record<string, unknown>[];
  workflow: Record<string, unknown> & { nodes: Record<string, unknown>[] };
};

/** The job-polling example, polling without a delay. */
function jobFlow(): Flow {
  const flow = JSON.parse(
    readFileSync(
      resolve(__dirname, '../../../../examples/job-polling.bundle.json'),
      'utf8',
    ),
  ) as Flow;
  flow.workflow.nodes.find((node) => node['type'] === 'repeat')!['intervalMs'] =
    0;
  return flow;
}

/** Answers the job-polling example, after an optional hold. */
function jobTransport(hold?: Promise<void>): HttpTransport {
  let polls = 0;
  return {
    async execute(request) {
      await hold;
      const path = new URL(request.url).pathname;
      const [status, json] =
        request.method === 'POST'
          ? [202, { jobId: 'job_1' }]
          : path === '/jobs/job_1'
            ? [200, { state: ++polls >= 3 ? 'completed' : 'processing' }]
            : [200, { recordIds: ['record_123'] }];
      const text = JSON.stringify(json);
      return {
        status,
        headers: [{ name: 'content-type', value: 'application/json' }],
        body: {
          encoding: 'base64',
          data: Buffer.from(text).toString('base64'),
          byteLength: text.length,
          preview: text,
          previewTruncated: false,
          jsonParse: 'parsed',
        },
        json,
        durationMs: 1,
      };
    },
  };
}

async function start(
  overrides: Partial<AgentServerOptions> & {
    http?: HttpTransport;
    secretNames?: string[];
  } = {},
) {
  const {
    http = jobTransport(),
    secretNames = ['api_token'],
    ...options
  } = overrides;
  const openService = async () => {
    const opened: AppService = await openAppService({
      store: createMemoryStore(),
      http,
      resolveSecret: async () => 'hunter2-secret-value',
    });
    cleanup.push(() => opened.close());
    return opened;
  };
  const service = await openService();
  const other = await openService();
  const services = new Map([
    ['shop', service],
    ['blog', other],
  ]);
  await service.environments.create({
    id: 'local',
    name: 'Local',
    values: { baseUrl: 'http://private-host.test' },
  });
  const activity: AgentActivity[] = [];
  const saved: AgentSave[] = [];
  const server: AgentServer = await startAgentServer({
    projects: {
      list: () => [
        { id: 'shop', name: 'Shop API' },
        { id: 'blog', name: 'Blog API' },
      ],
      async open(id) {
        const opened = services.get(id);
        if (opened === undefined)
          throw new ServiceError('NOT_FOUND', 'No project has ID ' + id + '.');
        return { service: opened, secretNames: () => secretNames };
      },
    },
    version: '0.1.0',
    port: 0,
    key,
    runsAllowed: () => true,
    onActivity: (item) => activity.push(item),
    onSaved: (item) => saved.push(item),
    ...options,
  });
  cleanup.push(() => server.close());
  return { service, other, server, activity, saved };
}

async function connect(server: AgentServer, sentKey = key) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  cleanup.push(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { authorization: 'Bearer ' + sentKey } },
    }),
  );
  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({
      name,
      arguments: { projectId: 'shop', ...args },
    });
    const first = (result.content as { type: string; text: string }[])[0]!;
    return { failed: result.isError === true, text: first.text };
  };
  return {
    client,
    raw,
    /** Calls a tool that should succeed and parses its answer. */
    async call(name: string, args: Record<string, unknown> = {}) {
      const { failed, text } = await raw(name, args);
      if (failed) throw new Error(name + ' failed: ' + text);
      return JSON.parse(text) as Record<string, any>;
    },
  };
}

/** Sends bare HTTP, so headers fetch would not allow can be set. */
function send(
  server: AgentServer,
  options: { path?: string; headers?: Record<string, string> },
) {
  return new Promise<number>((done, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: server.port,
        path: options.path ?? '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...options.headers,
        },
      },
      (response) => {
        response.resume();
        done(response.statusCode ?? 0);
      },
    );
    request.on('error', reject);
    request.end(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    );
  });
}

describe('access', () => {
  const authorization = 'Bearer ' + key;

  test('needs the key', async () => {
    const { server } = await start();
    expect(await send(server, {})).toBe(401);
    expect(
      await send(server, { headers: { authorization: 'Bearer wrong' } }),
    ).toBe(401);
    expect(await send(server, { headers: { authorization: key } })).toBe(401);
    expect(await send(server, { headers: { authorization } })).toBe(200);
    await expect(connect(server, 'wrong')).rejects.toThrow();
  });

  test('refuses other sites, even with the key', async () => {
    const { server } = await start();
    expect(
      await send(server, {
        headers: { authorization, origin: 'https://evil.test' },
      }),
    ).toBe(403);
    expect(
      await send(server, { headers: { authorization, host: 'evil.test' } }),
    ).toBe(403);
  });

  test('serves only /mcp, and survives odd paths', async () => {
    const { server } = await start();
    for (const path of ['/', '/mcp/other', '//', '/%'])
      expect(await send(server, { path, headers: { authorization } })).toBe(
        404,
      );
    expect(await send(server, { headers: { authorization } })).toBe(200);
  });

  test('reports a port already in use', async () => {
    const other = createServer();
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    cleanup.push(() => new Promise((done) => other.close(done)));
    const { port } = other.address() as { port: number };
    await expect(start({ port })).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  test('stops answering once closed', async () => {
    const { server } = await start();
    await connect(server);
    await server.close();
    await expect(send(server, {})).rejects.toThrow();
  });
});

describe('writing flows', () => {
  test('the example in the guide is valid', () => {
    const result = validateWorkflowBundle(exampleFlow);
    expect(result.ok ? [] : result.errors).toEqual([]);
    expect(formatGuide).toContain('wf_order_is_paid');
  });

  test('describes every tool and how to start', async () => {
    const { server } = await start();
    const { client, raw } = await connect(server);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'check_flow',
      'get_flow',
      'get_flow_format',
      'get_project',
      'get_run',
      'list_projects',
      'list_runs',
      'run_flow',
      'save_flow',
    ]);
    expect(client.getInstructions()).toContain('get_flow_format');
    expect((await raw('get_flow_format')).text).toBe(formatGuide);
  });

  test('checks without saving, then saves and tells the app', async () => {
    const { server, service, saved, activity } = await start();
    const { call } = await connect(server);
    const checked = await call('check_flow', { flow: exampleFlow });
    expect(checked).toMatchObject({
      valid: true,
      issues: [],
      needs: {
        environmentValues: [{ name: 'baseUrl', setInEnvironments: ['local'] }],
        secrets: [{ name: 'api_token', setInEnvironments: ['local'] }],
      },
    });
    expect(await service.workflows.list()).toEqual([]);
    expect(saved).toEqual([]);

    const result = await call('save_flow', { flow: exampleFlow });
    expect(result['saved']).toEqual({
      flowId: 'wf_order_is_paid',
      name: exampleFlow.workflow.name,
      revision: 1,
    });
    expect(saved).toEqual([
      {
        projectId: 'shop',
        workflowId: 'wf_order_is_paid',
        name: exampleFlow.workflow.name,
        change: 'created',
      },
    ]);
    // Saving it again changes nothing, so there is nothing to announce.
    await call('save_flow', { flow: exampleFlow });
    expect(saved).toHaveLength(1);
    expect(activity.map((item) => [item.tool, item.subject, item.ok])).toEqual([
      ['check_flow', exampleFlow.workflow.name, true],
      ['save_flow', exampleFlow.workflow.name, true],
      ['save_flow', exampleFlow.workflow.name, true],
    ]);
  });

  test('explains what is wrong with a flow', async () => {
    const { server, service, activity } = await start();
    const { call, raw } = await connect(server);
    const broken = structuredClone(exampleFlow);
    broken.workflow.edges.pop();
    const issues = [{ nodeId: 'wait_until_paid' }];
    // Checking worked, so finding issues is an answer rather than an error.
    const checked = await call('check_flow', { flow: broken });
    expect(checked).toMatchObject({ valid: false, issues });
    expect(Object.keys(checked)).toEqual(['valid', 'issues']);
    const { failed, text } = await raw('save_flow', { flow: broken });
    expect(failed).toBe(true);
    expect(JSON.parse(text)).toMatchObject({
      code: 'INVALID_DEFINITION',
      issues,
    });
    expect(await service.workflows.list()).toEqual([]);
    const name = exampleFlow.workflow.name;
    expect(activity).toMatchObject([
      {
        tool: 'check_flow',
        subject: name,
        ok: false,
        problem: '1 issue to fix',
      },
      { tool: 'save_flow', subject: name, ok: false },
    ]);

    // Something that is not a flow at all still gets a useful answer.
    for (const flow of [{}, { workflow: null }, { workflow: { name: 5 } }])
      expect(await call('check_flow', { flow })).toMatchObject({
        valid: false,
        issues: expect.arrayContaining([expect.anything()]),
      });
    expect(activity.at(-1)).toMatchObject({ subject: 'a flow' });
  });

  test('never overwrites changes it has not seen', async () => {
    const { server, service, saved } = await start();
    const { call, raw } = await connect(server);
    await call('save_flow', { flow: exampleFlow });
    const { flow } = await call('get_flow', { flowId: 'wf_order_is_paid' });

    // Overwriting has to be asked for.
    flow.workflow.name = 'Changed by an agent';
    const refused = await raw('save_flow', { flow });
    expect(JSON.parse(refused.text).code).toBe('ALREADY_EXISTS');

    // The user edits the flow after the agent read it.
    const current = await service.workflows.get('wf_order_is_paid');
    await service.workflows.update(
      { ...current, name: 'Changed by the user' },
      1,
    );
    const stale = await raw('save_flow', { flow, replace: true });
    expect(JSON.parse(stale.text).code).toBe('REVISION_CONFLICT');
    expect((await service.workflows.get('wf_order_is_paid')).name).toBe(
      'Changed by the user',
    );

    const latest = await call('get_flow', { flowId: 'wf_order_is_paid' });
    latest['flow'].workflow.name = 'Changed by an agent';
    await call('save_flow', { flow: latest['flow'], replace: true });
    expect(await service.workflows.get('wf_order_is_paid')).toMatchObject({
      name: 'Changed by an agent',
      revision: 3,
    });
    expect(saved.at(-1)).toMatchObject({ change: 'updated' });
  });

  test('points out other flows a changed request affects', async () => {
    const { server } = await start();
    const { call } = await connect(server);
    await call('save_flow', { flow: exampleFlow });
    const other = structuredClone(exampleFlow);
    other.workflow.id = 'wf_other';
    other.workflow.name = 'Other';
    other.requests[0]!.name = 'Create order, renamed';
    expect((await call('check_flow', { flow: other }))['needs']).toMatchObject({
      otherFlowsUsingChangedRequests: [{ id: 'wf_order_is_paid' }],
    });
  });

  test('reads an unfinished flow along with its issues', async () => {
    const { server, service } = await start();
    const { call } = await connect(server);
    const flow = jobFlow();
    await service.importBundle(flow);
    const workflow = await service.workflows.get('wf_job_polling');
    await service.workflows.update(
      { ...workflow, edges: workflow.edges.slice(1) },
      1,
    );
    const result = await call('get_flow', { flowId: 'wf_job_polling' });
    expect(result['flow'].requests).toHaveLength(3);
    expect(result['issues'].length).toBeGreaterThan(0);
  });
});

describe('projects', () => {
  test('are listed, and keep their flows apart', async () => {
    const { server, service, other, saved, activity } = await start();
    const { call, raw } = await connect(server);
    expect(await call('list_projects')).toEqual({
      projects: [
        { id: 'shop', name: 'Shop API' },
        { id: 'blog', name: 'Blog API' },
      ],
    });
    await call('save_flow', { projectId: 'blog', flow: exampleFlow });
    expect(await service.workflows.list()).toEqual([]);
    expect(await other.workflows.list()).toHaveLength(1);
    expect(saved).toMatchObject([{ projectId: 'blog' }]);
    expect(activity.at(-1)).toMatchObject({ projectId: 'blog' });

    // The same IDs can be used in another project without replacing anything.
    await call('save_flow', { flow: exampleFlow });
    expect(await call('get_project', { projectId: 'blog' })).toMatchObject({
      project: { name: 'Blog API' },
      flows: [{ id: 'wf_order_is_paid' }],
    });
    const missing = await raw('get_project', { projectId: 'none' });
    expect(JSON.parse(missing.text).code).toBe('NOT_FOUND');
  });
});

describe('what agents can see', () => {
  test('names of environment values and secrets, not their values', async () => {
    const { server, service } = await start();
    const { call, raw } = await connect(server);
    await service.importBundle(jobFlow());
    expect(await call('get_project')).toMatchObject({
      flows: [{ id: 'wf_job_polling', revision: 1 }],
      environments: [
        {
          id: 'local',
          valueNames: ['baseUrl'],
          secretNames: ['api_token'],
          runsAllowed: true,
        },
      ],
    });
    expect((await raw('get_project')).text).not.toContain('private-host');
  });

  test('says when something does not exist', async () => {
    const { server, service } = await start({ runsAllowed: () => false });
    const { raw } = await connect(server);
    await service.importBundle(exampleFlow);
    for (const [tool, args] of [
      ['get_flow', { flowId: 'missing' }],
      ['get_run', { runId: 'missing' }],
      ['run_flow', { flowId: 'missing', environmentId: 'local' }],
      ['run_flow', { flowId: 'wf_order_is_paid', environmentId: 'missing' }],
    ] as const) {
      const { failed, text } = await raw(tool, args);
      expect(failed).toBe(true);
      expect(JSON.parse(text).code).toBe('NOT_FOUND');
    }
  });
});

describe('running flows', () => {
  test('is refused until the user allows it there, and again once they stop', async () => {
    let allowed = false;
    const { server, service } = await start({
      runsAllowed: (project, id) =>
        project === 'shop' && id === 'local' && allowed,
    });
    const { call, raw } = await connect(server);
    await service.importBundle(jobFlow());
    const args = { flowId: 'wf_job_polling', environmentId: 'local' };
    expect(await raw('run_flow', args)).toMatchObject({
      failed: true,
      text: expect.stringContaining('not allowed agents to run flows in Local'),
    });
    expect(await service.runs.list()).toEqual([]);

    allowed = true;
    expect((await call('run_flow', args))['status']).toBe('passed');
    // Allowing one environment says nothing about another.
    await service.environments.create({
      id: 'live',
      name: 'Live',
      values: { baseUrl: 'http://live.test' },
    });
    expect(await raw('run_flow', { ...args, environmentId: 'live' })).toEqual({
      failed: true,
      text: expect.stringContaining('run flows in Live'),
    });
    expect((await call('get_project'))['environments']).toMatchObject([
      { id: 'live', runsAllowed: false },
      { id: 'local', runsAllowed: true },
    ]);
    allowed = false;
    expect((await raw('run_flow', args)).failed).toBe(true);
    expect(await service.runs.list()).toHaveLength(1);
  });

  test('says what each step did, with secrets redacted', async () => {
    const { server, service } = await start();
    const { call, raw } = await connect(server);
    const flow = jobFlow();
    flow.requests[0]!['auth'] = {
      kind: 'bearer',
      token: { kind: 'secret', name: 'api_token' },
    };
    await service.importBundle(flow);
    const run = await call('run_flow', {
      flowId: 'wf_job_polling',
      environmentId: 'local',
    });
    expect(run).toMatchObject({ status: 'passed', skippedStepIds: ['failed'] });
    expect(run['steps'][0]).toMatchObject({
      stepId: 'create_job',
      sent: 'POST http://private-host.test/jobs',
      responseStatus: 202,
      responseBody: '{"jobId":"job_1"}',
    });
    expect(
      run['steps'].filter(
        (step: { stepId: string }) => step.stepId === 'poll_request',
      ),
    ).toHaveLength(3);

    const list = await call('list_runs', { flowId: 'wf_job_polling' });
    expect(list['runs']).toMatchObject([
      { runId: run['runId'], startedBy: 'agent' },
    ]);
    expect(run['startedBy']).toBe('agent');
    const step = await raw('get_run', {
      runId: run['runId'],
      stepId: 'create_job',
    });
    expect(JSON.parse(step.text)).toMatchObject({
      attempts: 1,
      shown: [{ output: { response: { json: { jobId: 'job_1' } } } }],
    });
    // The preview agrees with the parsed JSON beside it.
    expect(JSON.parse(step.text).shown[0].output.response.body).toMatchObject({
      preview: '{"jobId":"job_1"}',
      redacted: true,
    });
    expect(step.text).not.toContain('hunter2');
    expect(step.text).not.toContain('"data"');
  });

  test('says what a flow still needs, and sends nothing without it', async () => {
    const secretNames: string[] = [];
    const { server, service } = await start({ secretNames });
    const { call, raw } = await connect(server);
    const flow = jobFlow();
    flow.requests[0]!['auth'] = {
      kind: 'bearer',
      token: { kind: 'secret', name: 'session' },
    };
    await service.importBundle(flow);
    await service.environments.create({ id: 'bare', name: 'Bare', values: {} });
    expect(await call('get_flow', { flowId: 'wf_job_polling' })).toMatchObject({
      issues: [],
      needs: {
        environmentValues: [{ name: 'baseUrl', setInEnvironments: ['local'] }],
        secrets: [{ name: 'session', setInEnvironments: [] }],
      },
    });
    const run = (environmentId: string) =>
      raw('run_flow', { flowId: 'wf_job_polling', environmentId });
    expect(await run('local')).toEqual({
      failed: true,
      text: expect.stringMatching(
        /^Nothing was sent.*Local.*secrets: session\./,
      ),
    });
    expect((await run('bare')).text).toContain(
      'secrets: session; environment values: baseUrl',
    );
    expect(await service.runs.list()).toEqual([]);

    secretNames.push('session');
    expect((await run('local')).failed).toBe(false);
  });

  test('keeps the error of a step readable beside a large body', async () => {
    const document = { lines: 'x'.repeat(60_000), total: 12 };
    const { server, service } = await start({
      http: {
        execute: () =>
          Promise.reject(executionError('TRANSPORT_ERROR', 'cut off')),
      },
    });
    const { call } = await connect(server);
    const flow = jobFlow();
    flow.requests[0]!['body'] = {
      kind: 'json',
      value: { kind: 'literal', value: document },
    };
    await service.importBundle(flow);
    const run = await call('run_flow', {
      flowId: 'wf_job_polling',
      environmentId: 'local',
    });
    expect(run).toMatchObject({
      status: 'errored',
      problem: 'Create job: cut off',
    });
    expect((await call('list_runs'))['runs']).toMatchObject([
      { problem: 'Create job: cut off' },
    ]);
    const { shown } = await call('get_run', {
      runId: run['runId'],
      stepId: 'create_job',
    });
    expect(shown).toMatchObject([
      {
        status: 'errored',
        durationMs: expect.any(Number),
        error: { code: 'TRANSPORT_ERROR', message: 'cut off' },
        inputs: {
          request: { method: 'POST', url: 'http://private-host.test/jobs' },
        },
      },
    ]);
    expect(shown[0].inputs.request.body).toMatch(/… \(\d+ more\)$/);
    expect(JSON.stringify(shown).length).toBeLessThan(10_000);
  });

  test('takes inputs, and reports assertions and missing values', async () => {
    const { server } = await start();
    const { call, raw } = await connect(server);
    const value = (path: string) => ({
      kind: 'stepOutput',
      nodeId: 'create',
      path,
    });
    const literal = (wanted: unknown) => ({ kind: 'literal', value: wanted });
    const flow = (id: string, predicate: unknown) => ({
      bundleVersion: 1,
      requests: [exampleFlow.requests[0]],
      workflow: {
        schemaVersion: 1,
        id,
        revision: 1,
        name: id,
        inputs: { status: { type: 'number', required: true } },
        environmentRequirements: ['baseUrl'],
        limits: { maxRunDurationMs: 5000, maxNodeInvocations: 5 },
        entryNodeId: 'create',
        nodes: [
          {
            id: 'create',
            type: 'request',
            requestRef: { id: 'req_create_order' },
          },
          { id: 'check', type: 'assert', predicate },
          { id: 'done', type: 'end', outcome: 'passed' },
        ],
        edges: [
          { from: 'create', port: 'response', to: 'check' },
          { from: 'check', port: 'pass', to: 'done' },
        ],
      },
    });
    const run = async (id: string, predicate: unknown, inputs = {}) => {
      await call('save_flow', { flow: flow(id, predicate) });
      return call('run_flow', { flowId: id, environmentId: 'local', inputs });
    };

    const status = {
      op: 'eq',
      left: value('/response/status'),
      right: { kind: 'workflowInput', name: 'status' },
    };
    expect(await run('wf_status', status, { status: 202 })).toMatchObject({
      status: 'passed',
      steps: [{}, { stepId: 'check', took: 'pass' }, {}],
    });
    const args = { flowId: 'wf_status', environmentId: 'local' };
    expect(
      await call('run_flow', { ...args, inputs: { status: 500 } }),
    ).toMatchObject({
      status: 'failed',
      steps: [{}, { evidence: { actual: 202, expected: 500 } }],
    });
    // Without its required input there is nothing to run.
    const { text } = await raw('run_flow', args);
    expect(text).toContain('status');

    // As the guide says: comparing a missing value ends the run, and
    // checking that it exists first avoids that.
    const missing = value('/response/json/missing');
    const equals = { op: 'eq', left: missing, right: literal('x') };
    const inputs = { status: 202 };
    expect(await run('wf_missing', equals, inputs)).toMatchObject({
      status: 'errored',
      error: { code: 'MISSING_VALUE' },
    });
    const guarded = {
      op: 'or',
      args: [
        {
          op: 'and',
          args: [{ op: 'exists', value: missing }, equals],
        },
        status,
      ],
    };
    expect(await run('wf_guarded', guarded, inputs)).toMatchObject({
      status: 'passed',
    });
  });

  test('hands back a slow run to look up later', async () => {
    let release = () => {};
    const hold = new Promise<void>((done) => (release = done));
    const { server, service } = await start({
      http: jobTransport(hold),
      runWaitMs: 20,
    });
    const { call } = await connect(server);
    await service.importBundle(jobFlow());
    const started = await call('run_flow', {
      flowId: 'wf_job_polling',
      environmentId: 'local',
    });
    expect(started['status']).toBe('running');
    const args = { runId: started['runId'] };
    expect((await call('get_run', args))['status']).toBe('running');
    const finished = new Promise<void>((done) =>
      service.subscribe((event) => {
        if (event.type === 'run.finished') done();
      }),
    );
    release();
    await finished;
    expect((await call('get_run', args))['status']).toBe('passed');
  });
});
