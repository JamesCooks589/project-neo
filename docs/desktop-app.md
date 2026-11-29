# Desktop app

apps/desktop is an Electron app for viewing and running workflows. Board
editing comes in a later milestone.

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

## How it is put together

| Part     | Runs in                  | Does                                                               |
| -------- | ------------------------ | ------------------------------------------------------------------ |
| main     | Electron main process    | Opens the workspace, application service and demo API; serves IPC. |
| preload  | Sandboxed preload script | Exposes window.neo: one invoke call and an event subscription.     |
| renderer | Browser page (React)     | The board, run controls and side panel.                            |
| shared   | Both (pure TypeScript)   | IPC contract, board layout, run state and display summaries.       |

The renderer cannot use Node or Electron APIs. It sends a method name and
arguments over a single channel; the main process accepts only the listed
methods and only from the app's own page. Service events, including live run
events, are forwarded to the window as they happen.

## Testing

Board layout, run state and display summaries are covered by Jest
(test/). The Playwright test in e2e/ launches the built app with a temporary
profile, runs the example, checks node states, the loop count, the skipped
failure branch and the trace, and then restarts the app to check that the run
is still in History. Screenshots are written to test-results/desktop-e2e.

```sh
npm run test:e2e
```
