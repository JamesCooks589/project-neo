# Desktop app

apps/desktop is an Electron app for building, running and inspecting
workflows.

```sh
npm ci
npm run desktop
```

On first launch the app creates a demo project with the example job-polling
workflow, and an environment called "Local demo API" that points at a small
API built into the app.

## Projects

A project is usually one API. It has its own workflows, saved requests,
environments, secrets and run history, and nothing is shared between projects.
The menu at the top left switches project, and creates, renames or deletes
one. Beside it is the environment that runs and sends use, such as Local or
Staging. The app remembers the project, workflow and environment you last had
open.

A new project asks where your API runs and starts with an environment called
Local at that address. If you used the app before it had projects, everything
you had is in one called **My project**, which you can rename.

## Workflows

The list on the left shows each workflow with the result of its last run in
the current environment. Pick one to see it on the board, or press **New**.

- **Board:** The main flow runs top to bottom. A repeat step is a group whose
  steps run left to right. Each step shows its type, name and a one-line
  summary, such as the request's method and path or what is checked. A long
  workflow opens at its start in a readable size. Scroll to see the rest; hold
  Ctrl while scrolling, or pinch, to zoom.
- **Run:** Runs the workflow in the current environment. If it starts from
  values you give it, they are asked for first. If the environment lacks a
  secret or value it needs, the app says which, and Run waits until you add it.
  While it runs, steps show their
  status, the connections taken are highlighted and the board follows along.
- **Step results:** Click a step, then **Result**, to see the request it sent
  and the response it got, what a check compared, or why it failed. A step that
  ran several times has a result for each round.
- **About, Run and History:** With no step selected, the side panel shows the
  workflow's name, note and inputs, the steps of the run in order, or earlier
  runs. Selecting an earlier run shows it on the board. A run that did not pass
  says why, such as which request returned 401 when 200 was expected.

Runs an AI agent starts appear live as well, and say **by an agent** in the
history. A workflow's note is shown above its board.

### Editing

There is no separate edit mode. Change anything, and **Save** and **Discard**
appear; Run becomes **Save and run**.

- **Add a step:** Press **+** before, after or between steps, or
  **+ Add step**. Saved requests are listed by name, followed by the other
  kinds of step. Dragging a connection to an empty part of the board adds a
  step there.
- **Move and widen:** Drag a step to move it, or its right edge to make room
  for a long title. **Tidy up** goes back to the automatic layout. This is kept
  as you do it and is not a change to the workflow, so it needs no saving and
  is not part of an exported file.
- **Connect:** Drag from a dot below a step, labelled where there is a choice
  such as true or false, to another step, or choose the next step under
  **Then**. Connections between the main flow and the inside of a repeat, and
  back to an earlier step, are refused; use a repeat step to loop.
- **Choose values:** What a request is given and what a check compares are
  chosen from earlier steps, workflow inputs, the environment or a fixed value.
  After a run, the fields of the real responses are listed. **Edit as JSON** is
  there for anything more involved.
- **Problems:** The workflow is checked after every change. Steps with a
  problem are marked and say what is wrong.
- **Keys:** Ctrl+Z and Ctrl+Y undo and redo, Ctrl+S saves, Enter opens the
  focused step, Delete removes the selected step or connection, and Escape
  closes it.

If the workflow was saved elsewhere meanwhile, for example by an agent, saving
is refused and you can load the newer version. Leaving with unsaved changes
asks first.

## Requests

Switch to **Requests** at the top for the project's saved requests. Select a
request to edit it, or press **New**. A request step's settings also have
**Open saved request**.

- **URL:** The method, a base URL and a path. Typing a {placeholder} in the
  path declares a required string input of that name.
- **Values:** Base URL, query and header values, text bodies and credentials
  come from fixed text, a named environment value, a secret or a request
  input; Template takes any value as JSON. Use Secret for credentials: they
  are resolved when the request is sent and never stored with it.
- **Inputs, query, headers, body, authentication and timeout** each have a
  section. JSON bodies are edited directly, or as a template built from
  inputs.
- **Try it:** Send sends the current draft once with the current
  environment and the input values given, and shows the status, headers and
  body of the response and the request as sent. Nothing is saved and no run
  is recorded. Secrets are redacted as in run traces.
- **Saving:** As with workflows, changes are a draft checked after every
  change, with undo, Save (Ctrl+S) and Discard. The editor shows which
  workflows use the request; saved changes apply to their next runs. A
  request used by a workflow can't be deleted.

## Import and export

- **Export…**, in the **⋯** menu, saves the shown workflow and the saved requests it uses as a
  .neo.json bundle. It needs a workflow without issues. Before choosing
  where to save, the dialog lists the secrets the workflow uses, whose
  values are never exported, and warns about credentials typed in as text,
  such as a literal bearer token or Authorization header, since those would
  be written into the file.
- **Import…** checks a file before anything is written. It shows each
  request and the workflow as new, already here or overwriting yours, and
  which other workflows an overwritten request also changes. Overwriting
  needs ticking a box. It also lists every secret the file uses, where it is
  used (for example request "Create job" → bearer token) and which
  environments already have it, and asks you to get the values from
  whoever sent the file. Environment values it uses are listed the same way.
- Imports are all-or-nothing. Files that are not JSON, larger than 10 MB or
  not a valid workflow are refused with the reason. The main process imports
  the file it checked, so the page never supplies a bundle of its own.

## Environments

Switch to **Environments** for the values requests read when they run, such
as baseUrl, and for each environment's secrets. The environment menu at the
top chooses which one runs and sends use.

- **Values:** Each value has a name and is text or JSON. Each row says which
  requests and workflows use it, and names they use that the environment
  lacks are offered under "Referenced but not set". Values are a draft with
  undo, Save (Ctrl+S), Discard and revision checks, as elsewhere.
- **Secrets:** Tokens and passwords are entered in the Secrets panel and
  apply at once. They are encrypted with the OS keychain through Electron's
  safeStorage (DPAPI on Windows, Keychain on macOS, the desktop secret
  service on Linux) and kept in secrets.json beside the project's database,
  never in it. Only names are sent to the page; a value is never shown again,
  only replaced or removed. On Linux without a secret service, values are
  only obscured, and the panel says so.
- **Using them:** A Secret value in a request is looked up in the
  environment the run or send uses. A missing secret fails that step with
  MISSING_SECRET, and secret values are redacted from traces and responses.
- **Deleting** an environment deletes its secrets. Past runs keep their
  history. While the demo environment exists, its baseUrl is kept pointing
  at the built-in demo API.

## AI agents

Switch to **AI agents** to let an agent such as Claude Code connect over MCP,
and to see what agents have done since the app opened. Access is off until you
turn it on, and agents can run workflows only in environments you tick. When
an agent saves a workflow, a notice offers to show it; it never replaces what
is on screen. See the [AI agents guide](ai-agents.md).

## Where things are stored

Everything is in Electron's user data folder. Set NEO_USER_DATA to use a
different folder, for example for a clean profile.

- **projects.json** lists the projects.
- **projects/** has a folder for each, with its workspace.db and secrets.json.
- **agents.json** holds agent access, its key and where agents may run things.

The project from before there were projects stays where it was, directly in the
user data folder.

## How it is put together

| Part     | Runs in                  | Does                                                                              |
| -------- | ------------------------ | --------------------------------------------------------------------------------- |
| main     | Electron main process    | Opens projects with their services and secrets, the demo API and MCP server; IPC. |
| preload  | Sandboxed preload script | Exposes window.neo: one invoke call and an event subscription.                    |
| renderer | Browser page (React)     | The board, side panel, requests and environments.                                 |
| shared   | Both (pure TypeScript)   | IPC contract, layout, run state, editing operations and summaries.                |

The renderer cannot use Node or Electron APIs. It sends a method name and
arguments over a single channel; the main process accepts only the listed
methods and only from the app's own page. Service events, including live run
events, are forwarded to the window as they happen.

## Testing

The logic that does not need a window is covered by Jest (test/): layout, run
state, editing, choosing fields, results, projects, the secret store and agent
access. The Playwright tests in e2e/ launch the built app with a temporary
profile and cover, among others:

- running the example, reading a step's result and finding the run in the
  history after a restart;
- building a workflow from saved requests by choosing only, and by dragging
  connections;
- moving, widening and tidying steps;
- requests, environments and secrets, checking that a secret never reaches the
  page;
- import and export;
- a real MCP client saving a workflow, and running it only once allowed;
- keeping projects apart.

Screenshots are written to test-results/desktop-e2e.

```sh
npm run test:e2e
```
