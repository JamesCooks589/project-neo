import { type ReactNode, useEffect, useState } from 'react';
import type { Environment } from '@project-neo/app-service';
import {
  type AgentSetup,
  agentSetups,
  type AgentStatus,
  type Project,
} from '../shared/api';
import { describeActivity } from '../shared/agents';
import { appApi, onAppEvent, useApi } from './api';
import { recall, remember } from './remember';

/** What to copy for each agent, and what to do with it. */
const setups: Record<
  AgentSetup,
  { name: string; copy: string; steps: ReactNode }
> = {
  'claude-code': {
    name: 'Claude Code',
    copy: 'Copy Claude Code command',
    steps:
      'Run the command in a terminal, then start a new Claude Code session. If you connected it before, first run claude mcp remove --scope user project-neo.',
  },
  codex: {
    name: 'Codex',
    copy: 'Copy Codex settings',
    steps: (
      <>
        Paste the settings at the end of Codex’s settings file, then restart
        Codex. The file is <code>.codex\config.toml</code> in your user folder;
        create it if it isn’t there. If it already has a{' '}
        <code>[mcp_servers.project-neo]</code> section, replace that instead.
      </>
    ),
  },
  gemini: {
    name: 'Gemini CLI',
    copy: 'Copy Gemini CLI command',
    steps:
      'Run the command in a terminal, then start a new Gemini CLI session. It only uses connections like this in folders you have told it to trust.',
  },
  json: {
    name: 'Another agent',
    copy: 'Copy settings as JSON',
    steps:
      'Add the settings to any MCP client on this computer that supports HTTP. The names it expects may differ a little, so check its instructions. Websites such as ChatGPT can’t connect, as they can’t reach this computer.',
  },
};

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Lets AI agents connect over MCP, and shows what they have done. */
export function AgentsView({
  hidden,
  project,
  environments,
}: {
  hidden: boolean;
  project: Project;
  environments: Environment[];
}) {
  const api = useApi();
  const [status, setStatus] = useState<AgentStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<AgentSetup>();
  const [kind, setKind] = useState<AgentSetup>(
    () => agentSetups.find((item) => item === recall('agent')) ?? 'claude-code',
  );

  useEffect(() => {
    appApi
      .getAgentStatus()
      .then(setStatus)
      .catch((failure: unknown) => setError(message(failure)));
    return onAppEvent((event) => {
      if (event.type === 'agent.status') setStatus(event.status);
    });
  }, []);

  useEffect(() => {
    if (copied === undefined) return;
    const timer = setTimeout(() => setCopied(undefined), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function act(work: () => Promise<AgentStatus | void>) {
    setBusy(true);
    setError(undefined);
    try {
      const next = await work();
      if (next !== undefined) setStatus(next);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  const copy = () =>
    act(async () => {
      await appApi.copyAgentSetup(kind);
      setCopied(kind);
    });

  const problem = error ?? status?.problem;
  return (
    <div className="view agents" hidden={hidden} data-testid="agents">
      <div className="agents-page">
        <h2>AI agents</h2>
        <p>
          Let an AI agent, such as Claude Code or Codex, show you how it expects
          your API’s endpoints to fit together. It writes a workflow, and you
          see it on the board.
        </p>

        {problem === undefined ? null : (
          <div className="notice error" role="alert">
            {problem}
          </div>
        )}

        {status === undefined ? null : (
          <>
            <label className="agents-choice">
              <input
                type="checkbox"
                checked={status.enabled}
                disabled={busy}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void act(() => appApi.setAgentAccess(enabled));
                }}
              />
              <span>
                <strong>Let agents connect</strong>
                <small>
                  In every project, they can read your workflows, saved requests
                  and run history, and add or change workflows and requests.
                  They see the names of environment values and secrets, never
                  what they are set to. Anything typed into a request as text
                  can be read, so keep passwords and keys in secrets.
                </small>
              </span>
            </label>
            <fieldset className="agents-runs" disabled={!status.enabled}>
              <legend>Let agents run workflows in {project.name}</legend>
              <small id="agents-runs-hint">
                Running a workflow sends real requests, using the environment’s
                values and secrets, so only tick ones that are safe to change.
                Anywhere else, you press Run yourself; look over what a workflow
                sends first.
              </small>
              {environments.length === 0 ? (
                <p className="muted">There are no environments yet.</p>
              ) : (
                environments.map((item) => (
                  <label key={item.id} className="agents-choice">
                    <input
                      type="checkbox"
                      aria-describedby="agents-runs-hint"
                      checked={
                        status.runsIn[project.id]?.includes(item.id) === true
                      }
                      disabled={busy}
                      onChange={(event) => {
                        const allowed = event.target.checked;
                        void act(() => api.setAgentRuns(item.id, allowed));
                      }}
                    />
                    <span>{item.name}</span>
                  </label>
                ))
              )}
            </fieldset>

            {status.url === undefined ? null : (
              <section aria-label="Connect an agent">
                <h3>Connect an agent</h3>
                <p>
                  Project Neo is listening at <code>{status.url}</code>, on this
                  computer only, while the app is open.
                </p>
                <div
                  className="agents-kinds"
                  role="radiogroup"
                  aria-label="Which agent do you use?"
                >
                  {agentSetups.map((item) => (
                    <label key={item}>
                      <input
                        type="radio"
                        name="agent-kind"
                        checked={kind === item}
                        onChange={() => {
                          setKind(item);
                          remember('agent', item);
                        }}
                      />
                      {setups[item].name}
                    </label>
                  ))}
                </div>
                <div className="agents-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void copy()}
                  >
                    {copied === kind ? 'Copied' : setups[kind].copy}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    title="Agents using the old key stop working until you connect them again"
                    onClick={() => void act(() => appApi.resetAgentKey())}
                  >
                    Replace key
                  </button>
                </div>
                <p data-testid="agent-steps">{setups[kind].steps}</p>
                <p className="muted">
                  What you copy contains a private key, so don’t share it.
                </p>
                <p className="muted">
                  The key works until you replace it, so agents stay connected
                  after you restart the app. If someone else may have seen it,
                  replace it, then connect your agents again.
                </p>
              </section>
            )}

            <section aria-label="Recent activity">
              <h3>Recent activity</h3>
              {status.activity.length === 0 ? (
                <p className="muted">Nothing since the app opened.</p>
              ) : (
                <ol className="agents-activity">
                  {status.activity.map((item, index) => (
                    <li
                      key={status.activity.length - index}
                      className={item.ok ? undefined : 'failed'}
                    >
                      <time dateTime={item.at}>
                        {new Date(item.at).toLocaleTimeString()}
                      </time>
                      <span>
                        {describeActivity(item)}
                        {item.problem === undefined ? null : (
                          <small>{item.problem}</small>
                        )}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
