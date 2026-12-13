# Application service

packages/app-service is the layer between any client (the desktop app,
the MCP server, tests) and the workflow engine. Clients don't call the
engine or storage directly. They use one service, so all of them follow the
same rules and see each other's changes.

It has no UI, Electron or HTTP-client dependency. The host injects an
HttpTransport, a WorkspaceStore and, optionally, a secret resolver.

```ts
import { createUndiciTransport } from '@project-neo/http-adapter';
import { createMemoryStore, openAppService } from '@project-neo/app-service';

const service = await openAppService({
  store: createMemoryStore(),
  http: createUndiciTransport(),
});
await service.importBundle(bundleJson);
await service.environments.create({
  id: 'local',
  name: 'Local',
  values: { baseUrl: 'http://127.0.0.1:4317' },
});
service.subscribe((event) => console.log(event.type));
const run = await service.runs.start({
  workflowId: 'wf_job_polling',
  environmentId: 'local',
});
const record = await run.done;
```

## What it manages

| Area         | Operations                                                                 |
| ------------ | -------------------------------------------------------------------------- |
| requests     | list, get, create, update, delete, plus check and send                     |
| workflows    | the same, plus validate, check, arrangements and arrange                   |
| environments | the same, plus check; named sets of non-secret values                      |
| runs         | start, cancel, active, list (newest first), get                            |
| bundles      | importBundle, previewImport, exportBundle                                  |
| events       | subscribe to definition changes, run start, live run events and run finish |

## Rules

- **Revisions:** The library owns revision numbers. create assigns 1; update
  and delete need the revision the caller last saw, and a mismatch fails with
  REVISION_CONFLICT (details include currentRevision). Writes are serialized,
  so of two edits made from the same revision exactly one wins.
- **Drafts:** Saving checks structure only, so an unfinished workflow can be
  saved. workflows.validate returns graph, reference and type issues against
  the current library; workflows.check does the same for an unsaved workflow,
  such as an editor's draft, without storing it. Starting or exporting a
  workflow requires it to be valid (NOT_RUNNABLE otherwise, with the issues
  attached). requests.check applies the bundle's request rules to one
  request on its own, and environments.check the environment schema.
- **Arrangements:** Where people have put a workflow's steps on the board, and
  how wide they are, is stored beside the workflow, not in it. Arranging makes
  no new revision, never affects a run and is not exported. Deleting the
  workflow deletes it.
- **Trying a request:** requests.send sends a saved request, or an unsaved
  definition, once against an environment, with optional input values. It
  uses the same preparation, timeout and redaction as a workflow step, but
  stores nothing and records no run. Invalid requests fail with NOT_RUNNABLE;
  secrets are resolved with the request ID as context; close cancels sends
  in flight.
- **References:** A saved request used by any workflow, including inside a
  repeat body, can't be deleted (IN_USE, details list the workflows).
- **Import:** A bundle must be fully valid. Identical definitions are left
  unchanged. Different definitions with the same IDs fail with ALREADY_EXISTS
  and nothing is written, unless replace is set, in which case they become the
  next revision. New definitions start at revision 1. previewImport reports
  the same per-definition changes without writing anything, together with
  every secret and environment value the bundle references (from
  workflow-core's bundleReferences), so a host can warn before importing.
- **Runs:** The workflow and its requests are read together under the write
  lock, so a run never mixes revisions. The engine freezes that snapshot, so
  later edits only affect later runs. A run record is stored as running when it
  starts and replaced by the complete redacted report when it finishes. Run
  history keeps the workflow revision and environment ID used, and whether the
  user or an agent started the run when the host says so.
- **Why a run did not pass:** Run summaries have a one-line problem, made from
  the redacted report by workflow-core's describeProblem. It is stored with the
  run, so a list of runs can show it without reading whole reports. Runs from
  before this have none.
- **Interrupted runs:** Opening the service marks runs still stored as running
  (left by a process that stopped) as interrupted, with RUN_INTERRUPTED.
- **Secrets:** Secret values are never stored. The resolver receives the secret
  name plus the workflow and environment IDs, so a host can scope credentials
  per environment, for example in the OS keychain.
- **Close:** close cancels active runs and waits for them and any pending write.
  Later calls fail with SERVICE_CLOSED. The store's creator closes the store.
- **Errors:** Expected failures are ServiceError instances with a code, message,
  validation issues and structured details. Subscriber exceptions are passed to
  onListenerError and never interrupt the service.

## Storage

WorkspaceStore is a small persistence interface: three definition collections,
a run history and a transaction method. There are two implementations, and the
same contract tests run against both:

- createMemoryStore, non-durable, for tests and early UI work. It copies values
  in and out like a real database would.
- openSqliteStore(path) in packages/sqlite-store, which uses node:sqlite and
  Drizzle, applies pending migrations when it opens, and uses WAL journaling
  for files. Pass :memory: for a throwaway database.

Definitions are stored as JSON documents keyed by ID, with the revision in its
own column. Runs keep summary columns for history queries alongside the full
record. Imports run inside one transaction, and change notifications are sent
only after it commits. To change the schema, edit
packages/sqlite-store/src/schema.ts, run npm run db:generate and commit the
generated migration; npm run check fails if they differ.

The SQLite connection is synchronous, so a large query briefly blocks the
process that owns it. In the desktop app that will be the main process (or a
worker), never a renderer. Live run
events are streamed to subscribers, not stored incrementally; the stored report
contains the complete ordered event list.

The desktop app opens one store and one service for each project, so nothing
here knows about projects.

The service assumes it is the only writer to its store. The MCP server in
packages/mcp-server therefore runs inside the desktop app and calls the same
services, rather than opening the databases itself. It imports with
checkRevisions, which refuses to replace a definition unless the bundle
carries its current revision, so an agent cannot overwrite an edit it has
not read.
