# Project Neo

[![CI](https://github.com/JamesCooks589/project-neo/actions/workflows/ci.yml/badge.svg)](https://github.com/JamesCooks589/project-neo/actions/workflows/ci.yml)

A personal, open-source desktop project for creating, running, and inspecting visual API workflows.

## The idea

Combine a familiar library of saved HTTP requests with a visual board where requests can be connected through conditions, typed value bindings, bounded loops, and assertions.

People and external AI assistants will work with the same workflow model. A local execution engine will run those workflows and provide an inspectable history of inputs, responses, decisions, and failures.

This project is intended for learning, personal use, and as a portfolio piece.

![The desktop app after running the example workflow: the board shows each step done, the repeat finished in its third round, and the side panel lists each step with how long it took.](docs/images/desktop-run.png)

## Planned technology

- Electron, React, and TypeScript for the desktop application.
- React Flow for the workflow board.
- Versioned JSON and Zod for the workflow contract and validation.
- A standalone TypeScript runner using Undici for HTTP requests.
- SQLite, through Node's built-in node:sqlite module, and Drizzle for local
  persistence (see [why node:sqlite](#why-nodesqlite)).
- CodeMirror for request and response editing.
- MCP, so AI agents can show you workflows and read what runs did.

### Why node:sqlite

better-sqlite3 is the usual choice for SQLite in Electron apps. It is mature
and fast, but it is a native add-on: it must be rebuilt for each Electron
version, prebuilt binaries have lagged behind new Electron releases, Windows
builds then need C++ build tools, and installers must keep the compiled file
outside the app archive. That is recurring work on every upgrade, in CI on two
operating systems, for a solo project.

node:sqlite ships inside Node itself, so none of that applies. The trade-offs
are that it is a release candidate rather than formally stable in Node, it is
less proven in production, and the Electron version we choose must bundle a
Node release that includes it. We accept those because they are modest and
reversible: storage sits behind the application service's WorkspaceStore
interface and Drizzle, so moving to better-sqlite3 would mean changing the
connection code in one package, not the application.

Drizzle's stable release does not yet include a node:sqlite driver (it is in
the Drizzle 1.0 beta), so the store connects node:sqlite through Drizzle's
official sqlite-proxy driver until 1.0 is stable.

## Testing and delivery direction

- Jest for unit and integration tests.
- Playwright for end-to-end desktop tests.
- GitHub Actions for continuous integration and future release automation.
- Docker for local test APIs and headless tooling, alongside a native desktop application.

Jest unit tests, Playwright desktop tests and GitHub Actions CI are in place.
Containers and release automation will follow their corresponding features.

## Status

Working now:

- An isolated TypeScript workflow-core package with Zod schemas.
- Structural and semantic validation for complete workflow bundles.
- Checks for connections, cycles, bounded loops, typed inputs and output scope.
- A headless runner with typed bindings, branching, bounded loops and assertions.
- Real HTTP execution through a separate Undici adapter.
- A local fixture API and a runnable job-polling example.
- Per-attempt traces, definition snapshots, timeout/cancellation controls and
  redacted JSON reports.
- A shared application service for the saved request library, workflows,
  environments, revision-checked edits, bundle import/export, live run events
  and run history.
- Durable SQLite storage with committed Drizzle migrations, plus an in-memory
  store for tests.
- A desktop app (Electron, React and React Flow) that shows a workflow on a
  board, runs it and shows progress live. Click a step to see the request it
  sent and the response it got. Earlier runs stay in the history.
- Projects, usually one per API, each with its own workflows, requests,
  environments, secrets and history.
- Editing directly on the board: add steps where you want them, connect, move
  and widen them, and choose values from real responses instead of writing
  JSON. Steps are checked as you go, with undo and revision-checked saves.
- A saved request library in the app: edit method, URL, inputs, query,
  headers, body and authentication (with CodeMirror for JSON), check each
  change live and send a draft to see the real response before saving.
- Environments in the app: edit their values, see which requests use them,
  and store secrets encrypted with the OS keychain, outside the workspace.
- Import and export of workflows as files, with a preview of what an import
  changes and a list of the secrets it needs and where they are used, since
  files never contain secret values.
- MCP access for AI agents, off by default: an agent such as Claude Code can
  write a workflow that appears on the board, and can run one only in
  environments you allow. See [AI agents](docs/ai-agents.md).
- Jest unit and real HTTP integration tests, and Playwright tests of the
  desktop app.

Packaged installers are not implemented yet.

## Try it

```sh
npm ci
npm run desktop
```

This opens the desktop app with the example workflow and a local demo API, so
no third-party service or API key is needed. Press Run to watch it create a
job, poll until it completes and check the result. Projects are stored in your
user data folder, so runs remain in History after a restart. See the
[desktop app guide](docs/desktop-app.md).

The same workflow also runs without a window:

```sh
npm run demo
```

This starts a temporary local API, creates a job, polls exactly three times,
fetches its result and passes an assertion. It prints progress and writes the
full trace to tmp/runs/latest.json. No third-party service or API key is needed.

To see a controlled failure:

```sh
npm run demo -- --mode never-complete --interval-ms 0
```

That run makes exactly five polls and fails through the exhausted branch. See
the [headless runner guide](docs/headless-runner.md) for the other scenarios,
report structure and CLI options.

## Development

Use Node.js 24 and npm 11 or 12.

```sh
npm ci
npm run check
```

On Windows PowerShell, use npm.cmd if execution policy prevents npm.ps1 from
running.

| Command               | Purpose                                              |
| --------------------- | ---------------------------------------------------- |
| npm run build         | Compile all workspaces and their tests.              |
| npm run typecheck     | Build dependencies and run strict TypeScript checks. |
| npm run desktop       | Build and open the desktop app.                      |
| npm run test:e2e      | Build and run the Playwright desktop tests.          |
| npm run demo          | Run the example against a temporary local API.       |
| npm run fixture       | Start the standalone local fixture API.              |
| npm test              | Build and run Jest tests.                            |
| npm run test:ci       | Run tests with coverage and a JSON results report.   |
| npm run format        | Format project files.                                |
| npm run format:check  | Check formatting.                                    |
| npm run schema:export | Regenerate the structural JSON Schema.               |
| npm run schema:check  | Check that the exported schema is current.           |
| npm run db:generate   | Generate a migration after changing the DB schema.   |
| npm run db:check      | Check that committed migrations match the schema.    |
| npm run check         | Run the complete local verification sequence.        |

Tests run against compiled JavaScript. Coverage is written to coverage/ and
machine-readable test results to test-results/. Neither is committed.

See the [workflow contract](docs/workflow-contract.md),
[application service](docs/application-service.md),
[AI agents guide](docs/ai-agents.md) and
[implementation decisions](docs/decisions.md).

GitHub Actions checks formatting, types, tests, coverage and schema export on
Windows and Linux for pushes to main and pull requests. It also runs the local
HTTP demo and saves its execution trace with the test reports as workflow
artifacts. See [contributing](CONTRIBUTING.md) for the change workflow.

## Author

James Cooks

## License

[MIT](LICENSE) - Copyright (c) 2026 James Cooks.
