import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { AppService } from '@project-neo/app-service';
import {
  type AgentActivity,
  type AgentServer,
  startAgentServer,
} from '@project-neo/mcp-server';
import type { AgentEvent, AgentSetup, AgentStatus } from '../shared/api';

/** Fixed, so an agent's saved connection still works after a restart. */
export const defaultAgentPort = 4320;
const maxActivity = 50;

interface Settings {
  enabled: boolean;
  /** The IDs of the environments agents may run flows in. */
  runEnvironments: string[];
  port: number;
  key: string;
}

export interface AgentAccess {
  status(): AgentStatus;
  /** Starts or stops serving agents to match, and remembers the choice. */
  setEnabled(enabled: boolean): Promise<AgentStatus>;
  /** Fails with NOT_FOUND for no such environment. */
  allowRuns(environmentId: string, allowed: boolean): Promise<AgentStatus>;
  /** Replaces the key, which disconnects every agent using the old one. */
  resetKey(): Promise<AgentStatus>;
  /** Connection details to paste into an agent. Contains the key. */
  setupText(kind: AgentSetup): string;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  close(): Promise<void>;
}

export interface AgentAccessOptions {
  service: AppService;
  version: string;
  secretNames(environmentId: string): string[];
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
  const { port, key, runEnvironments } = data;
  return {
    enabled: data['enabled'] === true,
    runEnvironments: Array.isArray(runEnvironments)
      ? runEnvironments.filter((id) => typeof id === 'string')
      : [],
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
    runEnvironments: [],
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

  async function stop() {
    const running = server;
    server = undefined;
    await running?.close();
  }

  async function start() {
    problem = undefined;
    try {
      server = await startAgentServer({
        service: options.service,
        version: options.version,
        secretNames: options.secretNames,
        port: settings.port,
        key: settings.key,
        runsAllowed: (environmentId) =>
          settings.runEnvironments.includes(environmentId),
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
      runEnvironments: settings.runEnvironments,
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

  function forgetEnvironments(gone: (id: string) => boolean) {
    const kept = settings.runEnvironments.filter((id) => !gone(id));
    if (kept.length < settings.runEnvironments.length)
      save({ ...settings, runEnvironments: kept });
  }

  // Permission ends with the environment, so a new one given the same ID
  // does not inherit it.
  const known = new Set(
    (await options.service.environments.list()).map((item) => item.id),
  );
  forgetEnvironments((id) => !known.has(id));
  const unsubscribe = options.service.subscribe((event) => {
    if (
      event.type !== 'definition.changed' ||
      event.kind !== 'environment' ||
      event.change !== 'deleted' ||
      !settings.runEnvironments.includes(event.id)
    )
      return;
    change(async () => forgetEnvironments((id) => id === event.id)).catch(
      (error: unknown) => options.onProblem?.(message(error)),
    );
  });

  if (settings.enabled) await start();

  return {
    status,
    allowRuns: (environmentId, allowed) =>
      change(async () => {
        await options.service.environments.get(environmentId);
        const others = settings.runEnvironments.filter(
          (id) => id !== environmentId,
        );
        save({
          ...settings,
          runEnvironments: allowed ? [...others, environmentId] : others,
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
      return kind === 'claude-code'
        ? 'claude mcp add --scope user --transport http project-neo ' +
            server.url +
            ' --header "Authorization: ' +
            authorization +
            '"'
        : JSON.stringify(
            {
              mcpServers: {
                'project-neo': {
                  type: 'http',
                  url: server.url,
                  headers: { Authorization: authorization },
                },
              },
            },
            null,
            2,
          );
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
