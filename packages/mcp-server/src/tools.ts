import { McpServer } from '@modelcontextprotocol/server';
import {
  type AppService,
  type ImportResult,
  referencedRequestIds,
  ServiceError,
} from '@project-neo/app-service';
import type { JsonValue } from '@project-neo/workflow-core';
import { z } from 'zod';
import { formatGuide, instructions } from './guide';
import { describeRun, describeStep } from './runs';

/** One thing an agent did, for the app to show the user. */
export interface AgentActivity {
  at: string;
  tool: string;
  /** What it was about, such as a flow's name. */
  subject?: string;
  ok: boolean;
  /** Why it was refused or failed. */
  problem?: string;
}

/** A flow an agent created or changed. */
export interface AgentSave {
  workflowId: string;
  name: string;
  change: 'created' | 'updated';
}

export interface AgentToolsOptions {
  service: AppService;
  version: string;
  /** Names only. Secret values are never available to agents. */
  secretNames(environmentId: string): string[];
  /** Read on every call, so turning runs off applies at once. */
  runsAllowed(environmentId: string): boolean;
  onActivity?(activity: AgentActivity): void;
  onSaved?(saved: AgentSave): void;
  /** How long run_flow waits before handing back a run still going. */
  runWaitMs?: number;
}

const flowInput = z
  .record(z.string(), z.unknown())
  .describe('The complete flow object described by get_flow_format.');

/** Whether saving changed anything, counting the flow's own requests. */
function overallChange(changes: ImportResult['changes']) {
  const workflow = changes.find((item) => item.kind === 'workflow')?.change;
  if (workflow === 'created') return 'created';
  return changes.some((item) => item.change !== 'unchanged')
    ? 'updated'
    : 'unchanged';
}

/** The name given in a flow that may not be a valid one. */
function givenName(flow: Record<string, unknown>) {
  const workflow = flow['workflow'] as { name?: unknown } | null | undefined;
  return typeof workflow?.name === 'string' && workflow.name !== ''
    ? workflow.name.slice(0, 100)
    : 'a flow';
}

/** Creates one server. Serving is stateless, so each request gets its own. */
export function createAgentServer(options: AgentToolsOptions): McpServer {
  const { service } = options;
  const server = new McpServer(
    { name: 'project-neo', title: 'Project Neo', version: options.version },
    { instructions },
  );

  /**
   * Runs a tool, reporting it to the app and turning failures into results.
   * A tool can also tell the user about a problem in an answer that worked.
   */
  async function answer(
    tool: string,
    work: (
      about: (subject: string) => void,
      warn: (problem: string) => void,
    ) => Promise<unknown>,
  ) {
    let subject: string | undefined;
    let warning: string | undefined;
    const report = (problem?: string) =>
      options.onActivity?.({
        at: new Date().toISOString(),
        tool,
        ...(subject === undefined ? {} : { subject }),
        ok: problem === undefined,
        ...(problem === undefined ? {} : { problem }),
      });
    const text = (value: unknown) => [
      {
        type: 'text' as const,
        text: typeof value === 'string' ? value : JSON.stringify(value),
      },
    ];
    try {
      const value = await work(
        (next) => (subject = next),
        (problem) => (warning = problem),
      );
      report(warning);
      return { content: text(value) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      report(message);
      return {
        isError: true,
        content: text(
          error instanceof ServiceError
            ? {
                code: error.code,
                message,
                ...(error.issues.length === 0 ? {} : { issues: error.issues }),
              }
            : message,
        ),
      };
    }
  }

  /** What saving a flow would change, and what it needs to run. */
  async function review(flow: unknown) {
    const preview = await service.previewImport(flow);
    const environments = await service.environments.list();
    const needed = (
      kind: 'secret' | 'environment',
      isSet: (
        environment: (typeof environments)[number],
        name: string,
      ) => boolean,
    ) =>
      [
        ...new Set(
          preview.references
            .filter((reference) => reference.kind === kind)
            .map((reference) => reference.name),
        ),
      ].map((name) => ({
        name,
        setInEnvironments: environments
          .filter((item) => isSet(item, name))
          .map((item) => item.id),
      }));
    const changed = new Set(
      preview.changes
        .filter((item) => item.kind === 'request' && item.change === 'updated')
        .map((item) => item.id),
    );
    const affected = (await service.workflows.list()).filter(
      (item) =>
        item.id !== preview.bundle.workflow.id &&
        [...referencedRequestIds(item)].some((id) => changed.has(id)),
    );
    return {
      bundle: preview.bundle,
      changes: preview.changes,
      needs: {
        environmentValues: needed('environment', (item, name) =>
          Object.hasOwn(item.values, name),
        ),
        secrets: needed('secret', (item, name) =>
          options.secretNames(item.id).includes(name),
        ),
        // Saved requests are shared, so changing one changes other flows.
        ...(affected.length === 0
          ? {}
          : {
              otherFlowsUsingChangedRequests: affected.map((item) => ({
                id: item.id,
                name: item.name,
              })),
            }),
      },
    };
  }

  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'get_flow_format',
    {
      title: 'Get the flow format',
      description:
        'Explains how to write a flow, with a complete example. Read it before writing or changing one.',
      annotations: readOnly,
    },
    () => answer('get_flow_format', async () => formatGuide),
  );

  server.registerTool(
    'get_workspace',
    {
      title: 'See what is in the workspace',
      description:
        'Lists the saved flows, saved requests and environments. For environments it gives the names of values and secrets, never what they are set to, and whether the user lets agents run flows there.',
      annotations: readOnly,
    },
    () =>
      answer('get_workspace', async () => {
        const [flows, requests, environments] = await Promise.all([
          service.workflows.list(),
          service.requests.list(),
          service.environments.list(),
        ]);
        return {
          flows: flows.map((item) => ({
            id: item.id,
            name: item.name,
            ...(item.note === undefined ? {} : { note: item.note }),
            revision: item.revision,
          })),
          requests: requests.map((item) => ({
            id: item.id,
            name: item.name,
            revision: item.revision,
            method: item.method,
            path: item.url.path,
          })),
          environments: environments.map((item) => ({
            id: item.id,
            name: item.name,
            valueNames: Object.keys(item.values),
            secretNames: options.secretNames(item.id),
            runsAllowed: options.runsAllowed(item.id),
          })),
        };
      }),
  );

  server.registerTool(
    'get_flow',
    {
      title: 'Read a flow',
      description:
        'Returns a saved flow with the requests it uses, and anything stopping it from running. Keep its revision numbers if you change it.',
      inputSchema: z.object({ flowId: z.string() }),
      annotations: readOnly,
    },
    ({ flowId }) =>
      answer('get_flow', async (about) => {
        about(flowId);
        const workflow = await service.workflows.get(flowId);
        about(workflow.name);
        const used = referencedRequestIds(workflow);
        const requests = await service.requests.list();
        return {
          flow: {
            bundleVersion: 1,
            requests: requests.filter((item) => used.has(item.id)),
            workflow,
          },
          issues: await service.workflows.validate(flowId),
        };
      }),
  );

  server.registerTool(
    'check_flow',
    {
      title: 'Check a flow without saving it',
      description:
        'Checks a flow without saving or sending anything. Always returns valid and issues. For a valid flow, it also says what saving would change and which environment values and secrets it needs.',
      inputSchema: z.object({ flow: flowInput }),
      annotations: readOnly,
    },
    ({ flow }) =>
      answer('check_flow', async (about, warn) => {
        about(givenName(flow));
        try {
          const { changes, needs } = await review(flow);
          return { valid: true, issues: [], changes, needs };
        } catch (error) {
          if (!(error instanceof ServiceError) || error.issues.length === 0)
            throw error;
          // Finding issues is what this tool is for, so it has not failed.
          const { issues } = error;
          warn(
            issues.length === 1
              ? '1 issue to fix'
              : issues.length + ' issues to fix',
          );
          return { valid: false, issues };
        }
      }),
  );

  server.registerTool(
    'save_flow',
    {
      title: 'Save a flow so the user can see it',
      description:
        'Saves a flow and its requests, and tells the user it is there. Nothing is sent to the API. To change a saved flow or request, start from get_flow, keep its revision numbers and set replace to true.',
      inputSchema: z.object({
        flow: flowInput,
        replace: z
          .boolean()
          .default(false)
          .describe('Allow changes to flows and requests already saved.'),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    ({ flow, replace }) =>
      answer('save_flow', async (about) => {
        about(givenName(flow));
        const { bundle, needs } = await review(flow);
        const result = await service.importBundle(bundle, {
          replace,
          checkRevisions: true,
        });
        const { id, name, revision } = result.workflow;
        const change = overallChange(result.changes);
        if (change !== 'unchanged')
          options.onSaved?.({ workflowId: id, name, change });
        return {
          saved: { flowId: id, name, revision },
          changes: result.changes,
          needs,
        };
      }),
  );

  server.registerTool(
    'run_flow',
    {
      title: 'Run a flow',
      description:
        'Runs a saved flow, sending real requests to the environment you name. Only works where get_workspace says runsAllowed for that environment. Returns what each step did, or the run ID if it takes longer than a short wait.',
      inputSchema: z.object({
        flowId: z.string(),
        environmentId: z.string().describe('From get_workspace.'),
        inputs: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Values for the flow's inputs. Defaults fill the rest."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    ({ flowId, environmentId, inputs }) =>
      answer('run_flow', async (about) => {
        about(flowId);
        about((await service.workflows.get(flowId)).name);
        const environment = await service.environments.get(environmentId);
        if (!options.runsAllowed(environmentId))
          throw new Error(
            'The user has not allowed agents to run flows in ' +
              environment.name +
              '. Ask them to press Run themselves, or to allow that environment under AI agents in Project Neo.',
          );
        const { runId, done } = await service.runs.start({
          workflowId: flowId,
          environmentId,
          startedBy: 'agent',
          // They arrived as JSON, so they can only be JSON values.
          ...(inputs === undefined
            ? {}
            : { inputs: inputs as Record<string, JsonValue> }),
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waited = new Promise<undefined>((resolve) => {
          timer = setTimeout(resolve, options.runWaitMs ?? 45_000, undefined);
        });
        const record = await Promise.race([done, waited]).finally(() =>
          clearTimeout(timer),
        );
        return record === undefined
          ? {
              runId,
              status: 'running',
              next: 'Call get_run with this runId to see how it ends.',
            }
          : describeRun(record);
      }),
  );

  server.registerTool(
    'list_runs',
    {
      title: 'List recent runs',
      description:
        'Lists recent runs, newest first. startedBy says whether the user or an agent started each one; it is missing for older runs.',
      inputSchema: z.object({
        flowId: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(10),
      }),
      annotations: readOnly,
    },
    ({ flowId, limit }) =>
      answer('list_runs', async (about) => {
        if (flowId !== undefined) about(flowId);
        return {
          runs: await service.runs.list({
            limit,
            ...(flowId === undefined ? {} : { workflowId: flowId }),
          }),
        };
      }),
  );

  server.registerTool(
    'get_run',
    {
      title: 'See what a run did',
      description:
        'Shows what each step of a run sent, received and decided. Pass stepId for everything recorded about one step. Secrets are redacted.',
      inputSchema: z.object({
        runId: z.string(),
        stepId: z.string().optional(),
      }),
      annotations: readOnly,
    },
    ({ runId, stepId }) =>
      answer('get_run', async (about) => {
        about(stepId === undefined ? runId : stepId + ' in ' + runId);
        const record = await service.runs.get(runId);
        return stepId === undefined
          ? describeRun(record)
          : describeStep(record, stepId);
      }),
  );

  return server;
}
