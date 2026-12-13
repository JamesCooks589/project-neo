# Implementation decisions

## 2026-11-14: first workflow-core milestone

- **Project and licence:** Project Neo was the working name, confirmed as the name on 2026-12-12. James Cooks selected MIT.
- **Runtime:** Node.js 24 and npm workspaces, with exact direct dependency versions and a committed lockfile. Node 24 is also the CI target.
- **Package boundary:** Start with one private package, workflow-core. Add adapters when there is working behaviour to put in them.
- **TypeScript:** Strict checking, including unchecked-index and exact-optional-property checks. Use the current stable TypeScript 7 release resolved during setup.
- **Module output:** Compile the core and tests to CommonJS using NodeNext resolution. Jest tests the emitted code, with a separate strict type-check command. No additional TypeScript test transformer is needed. The eventual Electron integration can revisit module distribution.
- **Contract:** Adopt bundleVersion 1 and schemaVersion 1 as an evolving draft, based on the handover example. They are not a published compatibility promise.
- **Identifiers and references:** Stable IDs and input/environment/secret names start with a letter or underscore, followed by letters, digits, underscores or hyphens, with at most 128 characters. Display names are separate. Output paths use RFC 6901 JSON Pointer.
- **Graph rules:** Sequential execution, exclusive branches, explicit repeat bodies, and one repeat nesting level. Each required port has exactly one destination. Outer graphs and repeat bodies are acyclic.
- **Availability:** A referenced output must be guaranteed to complete before its consumer on every incoming path. Loop bodies may also read guaranteed upstream ancestor outputs. This is conservative static checking; it does not infer the truth of user predicates.
- **Limits and defaults:** Require explicit positive run duration/invocation limits and repeat bounds. Default request timeouts to 30 seconds; default optional inputs, bindings, headers and query collections to empty. Input declarations default to optional. A required input may be supplied by a default.
- **Validation boundaries:** Structural schemas reject unknown fields. Semantic validation checks graph, references, scope and statically known types. Dynamic response paths and types require a future runner. Validation never dispatches HTTP.
- **Portability:** Commit a generated JSON Schema and the complete job-polling example. CI checks that the exported schema matches the Zod source.
- **Verification:** Use Jest for current contract/validator behaviour. Playwright will exercise real desktop flows once the UI exists. Docker will support the fixture API and headless tooling in a later milestone.
- **Schema portability:** Test the committed JSON Schema with Ajv independently of Zod. Express the URL path prefix with a standard pattern rather than a library-specific format.

## Dependency follow-up: 2026-11-29

The remaining development audit findings came from vulnerable glob and minimatch
versions inside Jest's coverage tooling. Rather than downgrade Jest, package.json
pins patched versions through npm overrides (glob 14.0.7, minimatch 11.0.9). Both
audits are now clean. Remove the overrides once Jest ships patched versions;
check with npm ls glob minimatch --all.

The project-local npm cache setting was removed from .npmrc; npm uses its
normal user cache.

## Still open

Electron packaging targets and release policy remain open. Packaged
installers are not implemented yet.

## 2026-11-14: headless execution and fixture

- **Boundaries:** Keep interpretation, values, predicates and event contracts in
  workflow-core. Use a separate Undici 8 HTTP adapter and separate fixture/runner
  tooling workspaces. Build in dependency order, including fixture types used by
  transport tests.
- **Real execution:** Adopt the validated example without changing its JSON
  contract. Use sequential exclusive branching and fresh repeat-body scopes.
  Successful runs make three polls; never-completing jobs stop after five.
- **Snapshots and history:** Capture a parsed definition copy and input/environment
  configuration before execution. Retain a unique invocation for every node
  attempt and monotonically ordered events. Export redacted diagnostic copies.
- **Failures:** Received HTTP statuses are ordinary responses. Assertion/end
  failures are failed, transport/input/time-limit problems are errored, and
  cancellation is cancelled. Invalid definitions reject before dispatch.
- **Timing:** Enforce saved request deadlines, a global run deadline and an
  invocation budget. Use cancellable delays, chunk long timers, and stop awaiting
  uncooperative injected adapters when aborted. No trailing loop delay.
- **HTTP:** Use an agent without redirect/retry interceptors. Keep raw bounded
  bytes, parsed JSON and display previews separate. Default limits are 1 MiB for
  responses/JSON parsing and 8 KiB for previews.
- **Request preparation:** Resolve inputs before dispatch, encode dynamic path
  segments, reject dot-only dynamic segments and invalid headers, and keep base
  URL credentials/query/fragments out of the base. Auth configuration overrides
  duplicate corresponding headers/query values.
- **Credentials:** Resolve secret references through an injected local resolver,
  caching values per run. Redact auth values, sensitive field/header names and
  known secrets in live/stored diagnostics. Omit encoded bodies when redaction is
  needed; field-name recognition remains heuristic.
- **Fixture:** Bind to loopback, keep counters per job and create a fresh fixture
  for the self-contained demo. Add predictable rejection, exhaustion, missing-ID,
  wrong-result, slow-response and disconnection variants.
- **CLI:** Provide npm run demo and npm run fixture. Save complete reports under
  tmp/runs by default. Use exit codes 0/1/2/130 for passed/failed/errored/cancelled.

## 2026-11-29: shared application service

- **Boundary:** A separate app-service workspace owns the saved library, run
  orchestration and history. The desktop UI and a future MCP adapter will both
  use it, in process, instead of the engine or storage. See
  [the application service guide](application-service.md).
- **Revisions:** The service owns revision numbers and uses optimistic
  concurrency: updates and deletes name the revision they replace. Writes are
  serialized in the service, so stores stay simple.
- **Drafts:** Saving checks structure only; full validation is on demand and
  required before running or exporting.
- **Import:** Imports are all-or-nothing, skip identical definitions and refuse
  to overwrite different ones unless asked.
- **Run IDs:** runWorkflow accepts an optional host-supplied runId, so the
  service can store and stream a run before its first event.
- **Storage:** A WorkspaceStore interface with an in-memory implementation for
  now. Runs still marked running when the service opens are recorded as
  interrupted. Secret values stay outside the store.

## 2026-11-29: SQLite driver

- **Driver:** Use Node's built-in node:sqlite rather than better-sqlite3.
  better-sqlite3 is the conventional choice but is a native add-on that must be
  rebuilt per Electron version, needs build tools on Windows when prebuilt
  binaries are missing, and complicates installers. node:sqlite avoids all of
  that. Accepted risks: it is a release candidate (stability 1.2) rather than
  stable, it is less proven, and the chosen Electron must bundle a Node that
  includes it. Verified on Node 24.18 (SQLite 3.53.1). Switching drivers is
  confined to packages/sqlite-store.
- **Drizzle:** Use stable drizzle-orm 0.45 with its sqlite-proxy driver over a
  node:sqlite connection, because the native node-sqlite driver is only in the
  1.0 beta. Move to drizzle-orm/node-sqlite when 1.0 is stable.
- **Migrations:** Generate SQL with drizzle-kit, commit it, apply it on open,
  and fail npm run check when the schema has uncommitted changes.
- **Storage model:** Definitions are JSON documents keyed by ID; runs add
  summary columns. WorkspaceStore gained transaction(), used for imports, and
  every store write, including finished runs, goes through the service's
  write queue so nothing lands inside another operation's transaction.
- **Audit:** drizzle-kit depends on an esbuild version with a moderate
  development-server advisory. drizzle-kit never starts that server, but an
  npm override pins esbuild 0.25.12 for @esbuild-kit/core-utils so both audits
  stay clean. Remove it when drizzle-kit drops @esbuild-kit.

## 2026-11-30: desktop shell

- **Versions:** Electron 45.5 (bundling Node 24.22.3), React 19 and React Flow 13. node:sqlite was confirmed to work in Electron 45's main process before
  building on it.
- **Process boundary:** The application service, SQLite store, HTTP client
  and demo API run in the main process. The renderer reaches the service only
  through one allow-listed IPC channel exposed by a sandboxed preload, with
  context isolation on and Node integration off. Calls from any frame other
  than the app's own page are refused. Errors cross IPC as data so their codes
  and validation issues survive.
- **Hardening:** A strict Content Security Policy, no navigation, no new
  windows and all permission requests denied.
- **Build:** tsc compiles main and preload to CommonJS; Vite 8 bundles the
  renderer. The window loads built files; there is no dev server yet.
- **Board:** Read-only for this milestone. A small built-in layered layout
  replaces a layout library: the main flow runs top to bottom and each repeat
  body runs left to right inside its group. Run state is derived from the same
  engine events that are streamed live and stored, so live and historical runs
  render identically. Known limitation: long edges that skip a layer can cross
  other nodes.
- **Demo API:** The app starts the local fixture (port 4317, or any free port)
  and keeps a demo environment pointed at it, so the example runs with no
  setup. It is a demonstration aid and will become optional.
- **Testing:** Pure board logic is unit-tested with Jest. Playwright drives
  the real Electron app on Windows and Linux (under xvfb, without Chromium's
  sandbox helper, which GitHub's Linux runners cannot use), including a
  restart to check stored history. CI now also runs the migration check.

## 2026-12-03: board editing

- **Layout stays automatic:** Editing changes a workflow's structure, not
  positions. The board keeps its computed layout, so the contract gains no
  coordinates and a workflow written by hand, by the editor or by an AI client
  looks the same. Steps cannot be dragged around.
- **Drafts:** Editing works on a draft in the window. Save stores it as the
  next revision through the existing revision-checked update; Discard returns
  to the saved revision. Runs always use the saved revision, so Run is hidden
  while editing. A draft may be unfinished, as saving checks structure only.
- **Live checks:** Each change is validated against the saved library through
  a new service call, workflows.check, which runs the same checks as validate
  on an unsaved workflow without storing it. Issues are placed on the step
  they concern, from their node ID or bundle path.
- **Editing tools:** Steps are added with placeholder settings after the
  selected step, taking its first free output. Outputs are connected by
  dragging to anywhere on another step, or from the inspector. The editor
  refuses connections across graphs, to unknown ports and back to an earlier
  step; loops use repeat steps. Only step types valid in the graph are
  offered (no end in a repeat body, no return or nested repeat outside it).
  Undo and redo cover every change; typing in one field undoes as one step.
- **Inspector forms:** Names, saved requests, outcomes and numbers have form
  fields. Predicates, bindings and returned values are edited as JSON for now,
  applied only once the text parses; a structured predicate builder can
  replace them later. Step IDs cannot be renamed yet, because references to a
  step's output would need rewriting.
- **Conflicts:** Saving after the workflow changed elsewhere fails with
  REVISION_CONFLICT and offers to discard and load the newer revision. A draft
  without changes follows the newer revision automatically.
- **Unsaved changes:** Closing the window with unsaved changes asks first.
  Quitting closes the window before shutting the service down, so choosing to
  keep editing leaves the app fully working.

## 2026-12-04: request editing

- **Library view:** Saved requests get their own view beside the board, with
  the same draft model as workflows: live checks, undo, Save and Discard,
  revision conflicts and a prompt before closing with unsaved changes. Both
  views stay mounted, so switching never loses a draft.
- **Standalone checks:** workflow-core gained validateRequestDefinition,
  which applies exactly the bundle's request rules to one request by checking
  it inside a minimal bundle, rather than duplicating them. Environment values
  need not be declared, since that depends on the workflow using the request.
- **Trying requests:** workflow-core gained sendRequest and the service
  requests.send. They reuse the step's preparation, request timeout and
  redaction, store nothing and record no run, so trying a draft has no side
  effects in the workspace. Sends are cancelled when the service closes.
- **Value fields:** Most values are fixed text or a named environment value,
  secret or request input, so forms offer those directly; anything else is a
  JSON template. Typing a {placeholder} in the path declares the input.
- **CodeMirror:** CodeMirror 6 edits JSON throughout the app, including the
  board inspector, and shows response bodies. It is assembled from its
  packages rather than basicSetup, and themed with the app's CSS variables.
- **Content Security Policy:** style-src now allows 'unsafe-inline', because
  CodeMirror inserts its base styles as a style element. Scripts remain
  limited to the app's own files, nothing remote is loaded and connect-src is
  'none'. Serving the app from a custom protocol with a per-load nonce would
  allow removing this and is noted for packaging.
- **Audit:** A new critical advisory for cross-spawn below 7.1 (Windows
  command injection) reached Jest's execa dependency; npm audit fix moved the
  lockfile to cross-spawn 7.1.2 within the existing range, with no override.

## 2026-12-07: environments and secrets

- **Secret storage:** Secret values are encrypted with Electron's safeStorage,
  which uses the OS keychain, and kept in secrets.json beside the workspace
  database. They are never stored in the database, so exported bundles,
  backups of workspace.db and run history cannot contain them. The store
  lives in the main process; the page can set, replace and remove secrets
  and list their names, but never read a value back.
- **Scope:** Secrets belong to one environment, so staging and production
  tokens cannot be mixed up. The service already passed the environment ID
  to resolveSecret; the desktop app looks the name up in that environment
  only. Deleting an environment deletes its secrets.
- **Weak protection:** On Linux without a secret service, safeStorage falls
  back to a fixed key. Secrets are still allowed, since the app is local,
  but the Secrets panel warns that they are only obscured. Where no
  encryption exists at all, secrets cannot be stored.
- **Robustness:** The secrets file is written to a temporary file and
  renamed, so a crash cannot leave half a file. An unreadable file is moved
  aside and reported instead of stopping the app, and a value that cannot be
  decrypted, for example after copying a profile to another machine, counts
  as missing.
- **Applying at once:** Secrets are not part of the environment draft and
  have no undo, because they are not stored with the definition and the
  page never holds their values after sending them.
- **References:** The editor lists which requests and workflows use each
  value and secret, from value specs outside literals and from workflows'
  environmentRequirements, and offers names that are used but not set.
- **Board handles:** Edit mode resizes and moves handles with CSS while
  steps keep their size, and React Flow measures handles only on resize. On
  slow machines a new connection could be left unmeasured and not drawn, so
  steps now ask React Flow to measure again when editing, direction or ports
  change. React Flow's warnings, which production builds drop, are logged.

## 2026-12-10: import and export

- **Preview first:** The service gained previewImport, which validates a
  bundle and reports what importing it would change without writing, so the
  app can show new, unchanged and overwritten definitions before asking.
  Overwriting stays opt-in, as importBundle's replace already required.
- **Secrets in files:** Bundles carry secret names, never values. On import
  the app lists each secret, where it is used and which environments
  already have it, and tells the user to ask the sender where to find the
  values. workflow-core gained bundleReferences, which finds secret and
  environment references in requests and steps, including loop bodies, and
  ignores look-alikes inside literal values.
- **Typed credentials:** A bearer token, password or API key, or a header or
  query parameter with a credential-like name, given as fixed text would be
  exported as it is. The export dialog warns about these rather than
  refusing, since some are harmless test values.
- **Files in the main process:** Open and save dialogs and file access stay
  in the main process. The checked bundle is kept there under a token, and
  confirming imports exactly that bundle. Files over 10 MB are refused, a
  UTF-8 byte order mark is accepted, and exports are written to a temporary
  file and renamed. Temporary files, for exports and the secrets file, get a
  new random name and are created exclusively, so a file that happens to sit
  beside the destination is never overwritten, and are removed on failure.

## 2026-12-13: MCP for AI agents

- **Purpose:** An agent that has built an API can show how it expects the
  endpoints to fit together, as a workflow the user sees and can run.
- **Inside the app:** The MCP server is a package, mcp-server, that the
  desktop app runs in its main process over the shared application service.
  The service must be the only writer to the database, and agents' changes
  and runs then appear live. The cost is that the app has to be open.
- **Transport:** Streamable HTTP on 127.0.0.1 rather than stdio, which would
  need a separate bridge program to reach the running app. Clients that only
  support stdio would need a bridge, which can be added later. The port, 4320,
  is fixed so a saved connection survives restarts.
- **SDK:** Version 2 of the official TypeScript SDK (server 2.5, node 2.1).
  It is the stable line, supports CommonJS and answers clients using earlier
  protocol versions from the same tools.
- **Access:** Off by default. Any local program or web page can reach a
  loopback port, so each request needs a random key, and requests with a
  non-local Host or Origin are refused. The key is kept in agents.json,
  readable only by the user where the system supports file modes. It is not
  encrypted, since agents keep their own copy in plain text. The page never
  receives it; the main process puts it on the clipboard.
- **Running is separate:** Saving a workflow sends nothing. Running one sends
  real requests with real secrets, so it needs a second permission, given for
  one environment at a time and off by default. It is checked on every call,
  and the tool is always listed so that an agent is told why it was refused.
  Permission is removed with its environment, so one created later with the
  same ID does not inherit it.
- **Secrets:** Agents see the names of secrets and environment values, not
  their values, and run history is redacted before it is stored. Two limits
  remain and are documented: text typed into a request can be read, and an
  agent allowed to run workflows could send a secret wherever its request
  points.
- **Whole workflows:** Agents read, check and save complete bundles rather
  than making small edits. Saving is one transaction, reuses the import rules
  and only accepts workflows that could run. Replacing needs both an explicit
  flag and the current revision. There are no tools to delete anything or to
  change environments.

Changes after an agent first used it and reported back:

- **Checking is not failing:** check_flow always returns valid and issues. An
  invalid workflow is an answer, not a tool error; save_flow still fails.
- **Notes:** Workflows and steps have an optional note, so the author can say
  why a step is there. It is part of the contract rather than the board's own
  data, so it survives export and import.
- **Who started a run:** Runs record whether the user or an agent started
  them. Runs from before this are left unknown rather than guessed.
- **Body previews:** A redacted JSON body used to hide its preview although the
  same JSON was shown, redacted, beside it. The preview is now made from that
  redacted JSON. Raw bytes and text that is not JSON stay hidden, since a
  secret there could be in a form that is not recognised.
- **Missing values stay errors:** Comparing a missing value ends the run rather
  than counting as false, which could hide a misspelt path. The guide for agents
  now says so and shows how to check with exists first.
- **Key lifetime:** The key does not expire. It only works on this computer,
  and an expiring one would disconnect agents for no visible reason. The screen
  says this beside **Replace key**.

## 2026-12-13: projects and a direct board

Using the app showed that things were hard to find and the board was awkward to
work with. The aim is that someone new can use it without a guide.

- **Projects:** Workflows and environments of every API used to share one list.
  Now each project has its own, along with its requests, secrets and history.
  Each project is a separate folder and database rather than a column in a
  shared one, so the service and its rules did not change, IDs cannot clash and
  deleting a project removes its files. The cost is that nothing can be shared
  between projects except by exporting it.
- **Existing data:** The original database stays where it was and becomes a
  project called My project. Nothing is moved, so there is nothing to undo if
  something goes wrong.
- **Agents and projects:** Tools take a project ID rather than following what
  is on screen, which can change while an agent works. get_workspace became
  list_projects and get_project. Permission to run is kept for each project and
  environment, since every project may have one called Local.
- **No edit mode:** The board could be read or edited, never both, and looked
  locked to anyone who had not found Edit. A draft now begins with the first
  change. Runs still use the saved revision, so the button says Save and run.
- **Moving steps:** This reverses the earlier rule that layout is always
  automatic. Arrangements are stored apart from the workflow, so moving a step
  makes no revision and cannot conflict with an agent's edit. Workflows nobody
  has arranged, including those agents write, are still laid out automatically.
- **Connections around steps:** A connection whose way is blocked is drawn
  round what is there, so it cannot seem to come from a step it only passes
  behind.
- **Results on the step:** The separate event list and trace were accurate but
  hard to relate to the board. Selecting a step shows what it sent and received.
- **Choosing instead of writing JSON:** Values and checks are chosen from
  earlier steps, using the fields of the last finished run. Nothing is guessed
  from a schema, so before a first run a field's name has to be typed. JSON
  remains for what the choices cannot express. Which environment values a
  workflow needs is now worked out from its steps.

## 2026-12-13: more AI agents

- **Nothing new in the server:** Codex and Gemini CLI connect with the same
  address and key as Claude Code, so only the copied details differ. Each was
  checked with the real tool.
- **Codex by pasting:** Its add command takes a key only through an environment
  variable, which would have to be set up for good. Settings pasted into
  config.toml work at once. The app does not edit that file itself, since it
  belongs to another program.
- **Websites stay out:** Agents that run on someone else's servers would need
  the app reachable from the internet, which its access rules are there to
  prevent.

## 2026-12-13: after trying a large API

Changes after Codex mapped a real API and reported back, and after looking at
the result.

- **Missing secrets stop a run before it starts:** The app and run_flow refuse
  to run in an environment without every secret and value a workflow names.
  Some may only be needed on a path that is not taken, but finding out halfway
  through is worse, and any value will do for a path that is never reached. The
  service itself still allows it, since only its host knows which secrets exist.
- **Problems are worked out from the report:** The line saying why a run did not
  pass is made from the redacted report rather than while running, so it cannot
  show a secret.
- **Long step details are shortened value by value:** A large body used to turn
  a whole step into cut-off text, hiding its error. Status, duration, HTTP
  status and error now always stay as fields.
- **Long workflows scroll:** Fitting eleven steps on the board made all of them
  too small to read. When everything cannot be shown at a readable size, the
  board starts at the first step and follows a run. The wheel therefore scrolls
  rather than zooms.
- **Connection errors in plain words:** The common ones say what to check. The
  original code is kept in the error's details.
