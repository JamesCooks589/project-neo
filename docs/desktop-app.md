# Desktop app

apps/desktop is an Electron app for building, running and inspecting
workflows.

```sh
npm ci
npm run desktop
```

On first launch the app imports the example job-polling workflow and starts a
local demo API, then points an environment called "Local demo API" at it. The
workspace database is stored as workspace.db in Electron's user data folder.
Set NEO_USER_DATA to use a different folder, for example for a clean profile.

## Using it

- **Board:** The workflow's steps and connections. The main flow runs top to
  bottom; a repeat step is a group whose body runs left to right. Each step
  shows its type, name and a one-line summary such as the request method and
  path or the condition being checked, and the start of its note if it has
  one. Select a step to filter the trace and read its whole note.
- **Run / Cancel:** Runs the selected workflow against the selected
  environment. While it runs, steps show their status, repeat groups show the
  current iteration, and the edges actually taken are highlighted.
- **Events:** The engine's events for the selected run, in order, with their
  time since the run started.
- **Trace:** Every step invocation of a finished run, including each loop
  iteration, with its resolved inputs, output, selected branch and any error.
- **History:** Earlier runs of the workflow, newest first. Selecting one
  shows it on the board exactly as it ran.

Runs an AI agent starts through the same service appear live as well, and say
**by an agent** in the history. A workflow's own note is shown above the board.

## Editing

Press **New** to create a workflow, or **Edit** to change the one shown. While
editing, the side panel becomes an inspector and Run is hidden; runs always use
the saved revision.

- **Add step:** Adds a step with placeholder settings after the selected step,
  connected to its first free output. Select a step inside a repeat group to
  add to its body. Only step types that are valid there are offered.
- **Connect:** Drag from an output dot (labelled with its port, such as true
  or false) and drop anywhere on another step, or pick the destination under
  **Then** in the inspector. Each output leads to one step. Connections between
  the main flow and a repeat body, and back to an earlier step, are refused;
  use a repeat step to loop.
- **Inspector:** Edit the selected step's name, note and settings, make it where
  runs start, or delete it. Conditions, assertions, bindings and returned
  values are JSON; changes apply once the text is valid JSON. With nothing
  selected, it edits the workflow's name, note, limits and inputs, or deletes it.
- **Issues:** The draft is checked after every change. Steps with problems
  are marked and the inspector lists them; the banner shows whether the
  workflow can run once saved.
- **Undo, Save, Discard:** Ctrl+Z / Ctrl+Y undo and redo, Ctrl+S saves,
  Delete removes the selected step or connection and Escape clears the
  selection. Save stores the next revision. If the workflow was saved
  elsewhere meanwhile, saving is refused and you can load the newer revision.
  Closing the window with unsaved changes asks first.

The board's layout is always automatic, so steps are not dragged around and
workflows look the same however they were made.

## Requests

Switch to **Requests** in the toolbar for the saved request library. Select a
request to edit it, or press **New**. A request step's inspector also has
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
- **Try it:** Send sends the current draft once with the toolbar's
  environment and the input values given, and shows the status, headers and
  body of the response and the request as sent. Nothing is saved and no run
  is recorded. Secrets are redacted as in run traces.
- **Saving:** As with workflows, changes are a draft checked after every
  change, with undo, Save (Ctrl+S) and Discard. The editor shows which
  workflows use the request; saved changes apply to their next runs. A
  request used by a workflow can't be deleted.

## Import and export

- **Export…** saves the shown workflow and the saved requests it uses as a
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
as baseUrl, and for each environment's secrets. The toolbar's environment
picker chooses which one runs and sends use.

- **Values:** Each value has a name and is text or JSON. Each row says which
  requests and workflows use it, and names they use that the environment
  lacks are offered under "Referenced but not set". Values are a draft with
  undo, Save (Ctrl+S), Discard and revision checks, as elsewhere.
- **Secrets:** Tokens and passwords are entered in the Secrets panel and
  apply at once. They are encrypted with the OS keychain through Electron's
  safeStorage (DPAPI on Windows, Keychain on macOS, the desktop secret
  service on Linux) and kept in secrets.json beside the workspace database,
  never in it. Only names are sent to the page; a value is never shown again,
  only replaced or removed. On Linux without a secret service, values are
  only obscured, and the panel says so.
- **Using them:** A Secret value in a request is looked up in the
  environment the run or send uses. A missing secret fails that step with
  MISSING_SECRET, and secret values are redacted from traces and responses.
- **Deleting** an environment deletes its secrets. Past runs keep their
  history. The demo environment is recreated when the app next starts, and
  its baseUrl always points at the built-in demo API.

## AI agents

Switch to **AI agents** to let an agent such as Claude Code connect over MCP,
and to see what agents have done since the app opened. Access is off until you
turn it on, and agents can run workflows only in environments you tick. When an agent saves a workflow, a notice offers to show it; it
never replaces what is on screen. See the [AI agents guide](ai-agents.md).

## How it is put together

| Part     | Runs in                  | Does                                                                      |
| -------- | ------------------------ | ------------------------------------------------------------------------- |
| main     | Electron main process    | Opens the workspace, service, secret store, demo API and MCP server; IPC. |
| preload  | Sandboxed preload script | Exposes window.neo: one invoke call and an event subscription.            |
| renderer | Browser page (React)     | The board, run controls, inspector, requests and environments.            |
| shared   | Both (pure TypeScript)   | IPC contract, layout, run state, editing operations and summaries.        |

The renderer cannot use Node or Electron APIs. It sends a method name and
arguments over a single channel; the main process accepts only the listed
methods and only from the app's own page. Service events, including live run
events, are forwarded to the window as they happen.

## Testing

Board layout, run state, display summaries, editing operations, undo, issue
placement, request and environment editing helpers and the secret store
are covered by Jest (test/). The Playwright tests in e2e/
launch the built app with a temporary profile. They run the example and check
node states, the loop count, the skipped failure branch and the trace, then
restart the app to check that the run is still in History. They also build a
workflow from scratch, connect steps by dragging, save and run it, and check
the unsaved-changes prompt. Another creates a request, sends the draft to the
demo API's echo endpoint to check what was sent, saves it, opens a request
from the board and checks that requests in use can't be deleted. The last
creates an environment and a secret, sends a request that uses them and
checks that the secret never reaches the page and goes with its environment.
Another exports the example, changes the file and imports it, checking the
preview, the secret warning and the overwrite confirmation, and that a file
that isn't JSON is refused. One connects a real MCP client as an agent would,
saves a workflow and checks it can be run only once that is allowed.
Screenshots are written to test-results/desktop-e2e.

```sh
npm run test:e2e
```
