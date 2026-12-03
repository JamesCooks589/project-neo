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
  path or the condition being checked. Select a step to filter the trace.
- **Run / Cancel:** Runs the selected workflow against the selected
  environment. While it runs, steps show their status, repeat groups show the
  current iteration, and the edges actually taken are highlighted.
- **Events:** The engine's events for the selected run, in order, with their
  time since the run started.
- **Trace:** Every step invocation of a finished run, including each loop
  iteration, with its resolved inputs, output, selected branch and any error.
- **History:** Earlier runs of the workflow, newest first. Selecting one
  shows it on the board exactly as it ran.

Runs started elsewhere through the same service (later, the MCP adapter)
appear live as well.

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
- **Inspector:** Edit the selected step's name and settings, make it where
  runs start, or delete it. Conditions, assertions, bindings and returned
  values are JSON; changes apply once the text is valid JSON. With nothing
  selected, it edits the workflow's name, limits and inputs, or deletes it.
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

## How it is put together

| Part     | Runs in                  | Does                                                               |
| -------- | ------------------------ | ------------------------------------------------------------------ |
| main     | Electron main process    | Opens the workspace, application service and demo API; serves IPC. |
| preload  | Sandboxed preload script | Exposes window.neo: one invoke call and an event subscription.     |
| renderer | Browser page (React)     | The board and editor, run controls, side panel and inspector.      |
| shared   | Both (pure TypeScript)   | IPC contract, layout, run state, editing operations and summaries. |

The renderer cannot use Node or Electron APIs. It sends a method name and
arguments over a single channel; the main process accepts only the listed
methods and only from the app's own page. Service events, including live run
events, are forwarded to the window as they happen.

## Testing

Board layout, run state, display summaries, editing operations, undo and
issue placement are covered by Jest (test/). The Playwright tests in e2e/
launch the built app with a temporary profile. They run the example and check
node states, the loop count, the skipped failure branch and the trace, then
restart the app to check that the run is still in History. They also build a
workflow from scratch, connect steps by dragging, save and run it, and check
the unsaved-changes prompt. Screenshots are written to test-results/desktop-e2e.

```sh
npm run test:e2e
```
