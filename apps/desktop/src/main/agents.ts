import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {
  type AgentActivity,
  type AgentServer,
  startAgentServer,
} from '@project-neo/mcp-server';
import type { AgentEvent, AgentSetup, AgentStatus } from '../shared/api';
import type { Workspace } from './workspace';

/** Fixed, so an agent's saved connection still works after a restart. */
export const defaultAgentPort = 4320;
const maxActivity = 50;

interface Settings {
  enabled: boolean;
  /** For each project, the environments agents may run workflows in. */
  runsIn: Record<string, string[]>;
  port: number;
  key: string;
}

export interface AgentAccess {
  status(): AgentStatus;
  /** Starts or stops serving agents to match, and remembers the choice. */
  setEnabled(enabled: boolean): Promise<AgentStatus>;
  /** Fails with NOT_FOUND for no such project or environment. */
  allowRuns(
    projectId: string,
    environmentId: string,
    allowed: boolean,
  ): Promise<AgentStatus>;
  /** Replaces the key, which disconnects every agent using the old one. */
  resetKey(): Promise<AgentStatus>;
  /** Connection details to paste into an agent. Contains the key. */
  setupText(kind: AgentSetup): string;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  close(): Promise<void>;
}

export interface AgentAccessOptions {
  workspace: Pick<Workspace, 'projects' | 'open' | 'subscribe'>;
  version: string;
  onProblem?: (message: string) => void;
}

function newKey() {
  return randomBytes(32).toString('base64url');
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Reads each setting only if it is usable, so a bad one cannot open access. */
function parse(text: string): Partial<Settings> {
  const data = JSON.parse(text) as Record<string, unknown> | null;
  if (data === null || typeof data !== 'object' || data['version'] !== 1)
    throw new Error('Unknown agent settings format.');
  const { port, key } = data;
  const runsIn: Settings['runsIn'] = {};
  for (const [projectId, ids] of Object.entries(data['runsIn'] ?? {}))
    if (Array.isArray(ids))
      runsIn[projectId] = ids.filter((id) => typeof id === 'string');
  return {
    enabled: data['enabled'] === true,
    runsIn,
    ...(Number.isInteger(port) && Number(port) >= 0 && Number(port) <= 65535
      ? { port: Number(port) }
      : {}),
    ...(typeof key === 'string' && key.length >= 32 ? { key } : {}),
  };
}

/**
 * Whether AI agents may connect, and the server they connect to. Access is
 * off, and running flows is off for every environment, until the user turns
 * them on.
 */
export async function openAgentAccess(
  path: string,
  options: AgentAccessOptions,
): Promise<AgentAccess> {
  let settings: Settings = {
    enabled: false,
    runsIn: {},
    port: defaultAgentPort,
    key: newKey(),
  };
  if (existsSync(path)) {
    try {
      settings = { ...settings, ...parse(readFileSync(path, 'utf8')) };
    } catch (error) {
      options.onProblem?.(
        'The AI agent settings could not be read, so agents are turned off: ' +
          message(error),
      );
    }
  }

  const listeners = new Set<(event: AgentEvent) => void>();
  const emit = (event: AgentEvent) => {
    for (const listener of listeners) listener(event);
  };
  let activity: AgentActivity[] = [];
  let server: AgentServer | undefined;
  let problem: string | undefined;
  let closed = false;

  /** The key lets a program act as an agent, so only this user may read it. */
  function save(next: Settings) {
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(
        temporary,
        JSON.stringify({ version: 1, ...next }, null, 2) + '\n',
        { mode: 0o600, flag: 'wx' },
      );
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
    settings = next;
  }

  const allowedIn = (projectId: string) =>
    Object.hasOwn(settings.runsIn, projectId)
      ? settings.runsIn[projectId]!
      : [];

  async function stop() {
    const running = server;
    server = undefined;
    await running?.close();
  }

  async function start() {
    problem = undefined;
    try {
      server = await startAgentServer({
        projects: {
          list: () => options.workspace.projects(),
          async open(projectId) {
            const { service, secrets } =
              await options.workspace.open(projectId);
            return { service, secretNames: (id) => secrets.names(id) };
          },
        },
        version: options.version,
        port: settings.port,
        key: settings.key,
        runsAllowed: (projectId, environmentId) =>
          allowedIn(projectId).includes(environmentId),
        onActivity: (item) => {
          activity = [item, ...activity].slice(0, maxActivity);
          emit({ type: 'agent.status', status: status() });
        },
        onSaved: (saved) => emit({ type: 'agent.saved', saved }),
        ...(options.onProblem === undefined
          ? {}
          : { onProblem: options.onProblem }),
      });
    } catch (error) {
      problem =
        (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
          ? 'Port ' +
            settings.port +
            ' is already in use, perhaps by another copy of Project Neo. Close it, then turn this off and on again.'
          : message(error);
    }
  }

  function status(): AgentStatus {
    return {
      enabled: settings.enabled,
      runsIn: settings.runsIn,
      ...(server === undefined ? {} : { url: server.url }),
      ...(problem === undefined ? {} : { problem }),
      activity,
    };
  }

  // One change at a time, so quick clicks cannot leave two servers running.
  let queue: Promise<unknown> = Promise.resolve();
  function change(work: () => Promise<void>): Promise<AgentStatus> {
    const result = queue.then(async () => {
      if (!closed) await work();
      const next = status();
      emit({ type: 'agent.status', status: next });
      return next;
    });
    queue = result.catch(() => undefined);
    return result;
  }

  /** Keeps only the permissions that pass, if any would go. */
  function keepRuns(
    keep: (projectId: string, environmentId: string) => boolean,
  ) {
    const entries = Object.entries(settings.runsIn);
    const kept = entries
      .map(([id, ids]) => [id, ids.filter((item) => keep(id, item))] as const)
      .filter(([, ids]) => ids.length > 0);
    const count = (list: readonly (readonly [string, string[]])[]) =>
      list.reduce((sum, [, ids]) => sum + ids.length, 0);
    if (count(kept) < count(entries))
      save({ ...settings, runsIn: Object.fromEntries(kept) });
  }
  const projectIds = () =>
    new Set(options.workspace.projects().map((item) => item.id));

  // Permission ends with the environment or project it was given for, so a new
  // environment with the same ID does not inherit it.
  const known = projectIds();
  keepRuns((projectId) => known.has(projectId));
  const unsubscribe = options.workspace.subscribe((update) => {
    let keep: Parameters<typeof keepRuns>[0];
    if (update.type === 'projects.changed') {
      const ids = projectIds();
      keep = (projectId) => ids.has(projectId);
    } else {
      const { projectId, event } = update;
      if (
        event.type !== 'definition.changed' ||
        event.kind !== 'environment' ||
        event.change !== 'deleted'
      )
        return;
      keep = (project, environment) =>
        project !== projectId || environment !== event.id;
    }
    change(async () => keepRuns(keep)).catch((error: unknown) =>
      options.onProblem?.(message(error)),
    );
  });

  if (settings.enabled) await start();

  return {
    status,
    allowRuns: (projectId, environmentId, allowed) =>
      change(async () => {
        const { service } = await options.workspace.open(projectId);
        await service.environments.get(environmentId);
        const others = allowedIn(projectId).filter(
          (id) => id !== environmentId,
        );
        save({
          ...settings,
          runsIn: {
            ...settings.runsIn,
            [projectId]: allowed ? [...others, environmentId] : others,
          },
        });
      }),
    setEnabled: (enabled) =>
      change(async () => {
        save({ ...settings, enabled });
        if (!enabled) {
          problem = undefined;
          await stop();
        } else if (server === undefined) await start();
      }),
    resetKey: () =>
      change(async () => {
        save({ ...settings, key: newKey() });
        await stop();
        if (settings.enabled) await start();
      }),
    setupText(kind) {
      if (server === undefined)
        throw new Error('Turn on access for AI agents first.');
      const authorization = 'Bearer ' + settings.key;
      const { url } = server;
      switch (kind) {
        case 'claude-code':
          return `claude mcp add --scope user --transport http project-neo ${url} --header "Authorization: ${authorization}"`;
        case 'gemini':
          return `gemini mcp add --scope user --transport http project-neo ${url} --header "Authorization: ${authorization}"`;
        case 'codex':
          // Its command takes a key only through an environment variable, so
          // this goes into config.toml. JSON strings are valid TOML strings.
          return [
            '[mcp_servers.project-neo]',
            'url = ' + JSON.stringify(url),
            `http_headers = { Authorization = ${JSON.stringify(authorization)} }`,
            '',
          ].join('\n');
        case 'json':
          return JSON.stringify(
            {
              mcpServers: {
                'project-neo': {
                  type: 'http',
                  url,
                  headers: { Authorization: authorization },
                },
              },
            },
            null,
            2,
          );
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      closed = true;
      unsubscribe();
      await queue;
      await stop();
    },
  };
}
