import { McpServer } from '@modelcontextprotocol/server';
import {
  type AppService,
  type ImportResult,
  referencedRequestIds,
  ServiceError,
} from '@project-neo/app-service';
import {
  type BundleReference,
  bundleReferences,
  type JsonValue,
} from '@project-neo/workflow-core';
import { z } from 'zod';
import { formatGuide, instructions } from './guide';
import { describeRun, describeStep } from './runs';

/** One of the user's projects, such as an API, with its own workflows. */
export interface AgentProject {
  id: string;
  name: string;
}

export interface AgentProjects {
  list(): AgentProject[];
  /** Throws a ServiceError, NOT_FOUND, for an unknown ID. */
  open(projectId: string): Promise<{
    service: AppService;
    /** Names only. Secret values are never available to agents. */
    secretNames(environmentId: string): string[];
  }>;
}

/** One thing an agent did, for the app to show the user. */
export interface AgentActivity {
  at: string;
  tool: string;
  projectId?: string;
  /** What it was about, such as a flow's name. */
  subject?: string;
  ok: boolean;
  /** Why it was refused or failed. */
  problem?: string;
}

/** A flow an agent created or changed. */
export interface AgentSave {
  projectId: string;
  workflowId: string;
  name: string;
  change: 'created' | 'updated';
}

export interface AgentToolsOptions {
  projects: AgentProjects;
  version: string;
  /** Read on every call, so turning runs off applies at once. */
  runsAllowed(projectId: string, environmentId: string): boolean;
  onActivity?(activity: AgentActivity): void;
  onSaved?(saved: AgentSave): void;
  /** How long run_flow waits before handing back a run still going. */
  runWaitMs?: number;
}

const projectId = z.string().describe('From list_projects.');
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

type OpenProject = Awaited<ReturnType<AgentProjects['open']>>;

/** The values and secrets a flow names, and the environments that have them. */
async function needsOf(
  { service, secretNames }: OpenProject,
  references: BundleReference[],
) {
  const environments = await service.environments.list();
  const needed = (
    kind: BundleReference['kind'],
    isSet: (
      environment: (typeof environments)[number],
      name: string,
    ) => boolean,
  ) =>
    [
      ...new Set(
        references
          .filter((reference) => reference.kind === kind)
          .map((reference) => reference.name),
      ),
    ].map((name) => ({
      name,
      setInEnvironments: environments
        .filter((item) => isSet(item, name))
        .map((item) => item.id),
    }));
  return {
    environmentValues: needed('environment', (item, name) =>
      Object.hasOwn(item.values, name),
    ),
    secrets: needed('secret', (item, name) =>
      secretNames(item.id).includes(name),
    ),
  };
}

/** A saved flow with the requests it uses. */
async function savedFlow({ service }: OpenProject, flowId: string) {
  const workflow = await service.workflows.get(flowId);
  const used = referencedRequestIds(workflow);
  const requests = await service.requests.list();
  return {
    bundleVersion: 1 as const,
    requests: requests.filter((item) => used.has(item.id)),
    workflow,
  };
}

/** Creates one server. Serving is stateless, so each request gets its own. */
export function createAgentServer(options: AgentToolsOptions): McpServer {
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
    project: string | undefined,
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
        ...(project === undefined ? {} : { projectId: project }),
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
  async function review(project: OpenProject, flow: unknown) {
    const { service } = project;
    const preview = await service.previewImport(flow);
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
        ...(await needsOf(project, preview.references)),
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

  const nameOf = (id: string) =>
    options.projects.list().find((item) => item.id === id)?.name ?? id;
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'get_flow_format',
    {
      title: 'Get the flow format',
      description:
        'Explains how to write a flow, with a complete example. Read it before writing or changing one.',
      annotations: readOnly,
    },
    () => answer('get_flow_format', undefined, async () => formatGuide),
  );

  server.registerTool(
    'list_projects',
    {
      title: 'List the projects',
      description:
        "Lists the user's projects. Each is usually one API, with its own flows, saved requests and environments. The other tools need a project ID from here.",
      annotations: readOnly,
    },
    () =>
      answer('list_projects', undefined, async () => ({
        projects: options.projects.list(),
      })),
  );

  server.registerTool(
    'get_project',
    {
      title: 'See what is in a project',
      description:
        'Lists the saved flows, saved requests and environments of a project. For environments it gives the names of values and secrets, never what they are set to, and whether the user lets agents run flows there.',
      inputSchema: z.object({ projectId }),
      annotations: readOnly,
    },
    ({ projectId }) =>
      answer('get_project', projectId, async (about) => {
        const { service, secretNames } = await options.projects.open(projectId);
        about(nameOf(projectId));
        const [flows, requests, environments] = await Promise.all([
          service.workflows.list(),
          service.requests.list(),
          service.environments.list(),
        ]);
        return {
          project: { id: projectId, name: nameOf(projectId) },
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
            secretNames: secretNames(item.id),
            runsAllowed: options.runsAllowed(projectId, item.id),
          })),
        };
      }),
  );

  server.registerTool(
    'get_flow',
    {
      title: 'Read a flow',
      description:
        'Returns a saved flow with the requests it uses, any issues in it, and the environment values and secrets it needs, with the environments that have each one. It can run in an environment that has them all. Keep its revision numbers if you change it.',
      inputSchema: z.object({ projectId, flowId: z.string() }),
      annotations: readOnly,
    },
    ({ projectId, flowId }) =>
      answer('get_flow', projectId, async (about) => {
        about(flowId);
        const project = await options.projects.open(projectId);
        const flow = await savedFlow(project, flowId);
        about(flow.workflow.name);
        return {
          flow,
          issues: await project.service.workflows.validate(flowId),
          needs: await needsOf(project, bundleReferences(flow)),
        };
      }),
  );

  server.registerTool(
    'check_flow',
    {
      title: 'Check a flow without saving it',
      description:
        'Checks a flow without saving or sending anything. Always returns valid and issues. For a valid flow, it also says what saving would change and which environment values and secrets it needs.',
      inputSchema: z.object({ projectId, flow: flowInput }),
      annotations: readOnly,
    },
    ({ projectId, flow }) =>
      answer('check_flow', projectId, async (about, warn) => {
        about(givenName(flow));
        const project = await options.projects.open(projectId);
        try {
          const { changes, needs } = await review(project, flow);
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
        projectId,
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
    ({ projectId, flow, replace }) =>
      answer('save_flow', projectId, async (about) => {
        about(givenName(flow));
        const project = await options.projects.open(projectId);
        const { bundle, needs } = await review(project, flow);
        const result = await project.service.importBundle(bundle, {
          replace,
          checkRevisions: true,
        });
        const { id, name, revision } = result.workflow;
        const change = overallChange(result.changes);
        if (change !== 'unchanged')
          options.onSaved?.({ projectId, workflowId: id, name, change });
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
        'Runs a saved flow, sending real requests to the environment you name. Only works where get_project says runsAllowed for that environment. Nothing is sent if the environment lacks a value or secret the flow needs. Returns what each step did, or the run ID if it takes longer than a short wait.',
      inputSchema: z.object({
        projectId,
        flowId: z.string(),
        environmentId: z.string().describe('From get_project.'),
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
    ({ projectId, flowId, environmentId, inputs }) =>
      answer('run_flow', projectId, async (about) => {
        about(flowId);
        const project = await options.projects.open(projectId);
        const { service } = project;
        const flow = await savedFlow(project, flowId);
        about(flow.workflow.name);
        const environment = await service.environments.get(environmentId);
        if (!options.runsAllowed(projectId, environmentId))
          throw new Error(
            'The user has not allowed agents to run flows in ' +
              environment.name +
              '. Ask them to press Run themselves, or to allow that environment under AI agents in Project Neo.',
          );
        // Found out now, rather than as a failed run in the history.
        const needs = await needsOf(project, bundleReferences(flow));
        const missing = (items: typeof needs.secrets) =>
          items
            .filter((item) => !item.setInEnvironments.includes(environmentId))
            .map((item) => item.name);
        const secrets = missing(needs.secrets);
        const values = missing(needs.environmentValues);
        if (secrets.length + values.length > 0)
          throw new Error(
            'Nothing was sent, because ' +
              environment.name +
              ' does not have everything this flow needs. Missing ' +
              [
                ...(secrets.length === 0
                  ? []
                  : ['secrets: ' + secrets.join(', ')]),
                ...(values.length === 0
                  ? []
                  : ['environment values: ' + values.join(', ')]),
              ].join('; ') +
              '. Ask the user to add them in Project Neo, under Environments.',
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
        'Lists recent runs, newest first. problem says why a run did not pass. startedBy says whether the user or an agent started each one; it is missing for older runs.',
      inputSchema: z.object({
        projectId,
        flowId: z.string().optional(),
        environmentId: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(10),
      }),
      annotations: readOnly,
    },
    ({ projectId, flowId, environmentId, limit }) =>
      answer('list_runs', projectId, async (about) => {
        if (flowId !== undefined) about(flowId);
        const { service } = await options.projects.open(projectId);
        return {
          runs: await service.runs.list({
            limit,
            ...(flowId === undefined ? {} : { workflowId: flowId }),
            ...(environmentId === undefined ? {} : { environmentId }),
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
        projectId,
        runId: z.string(),
        stepId: z.string().optional(),
      }),
      annotations: readOnly,
    },
    ({ projectId, runId, stepId }) =>
      answer('get_run', projectId, async (about) => {
        about(stepId === undefined ? runId : stepId + ' in ' + runId);
        const { service } = await options.projects.open(projectId);
        const record = await service.runs.get(runId);
        return stepId === undefined
          ? describeRun(record)
          : describeStep(record, stepId);
      }),
  );

  return server;
}
