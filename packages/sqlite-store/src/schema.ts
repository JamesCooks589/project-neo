import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type {
  Arrangement,
  Environment,
  RunRecord,
  RunStarter,
} from '@project-neo/app-service';
import type { RequestDefinition, Workflow } from '@project-neo/workflow-core';

/*
 * Definitions are stored whole as validated JSON documents, keyed by ID. The
 * revision is copied into its own column so it can be inspected and indexed
 * without parsing. Change this file, then run npm run db:generate and commit
 * the generated migration.
 */

export const requests = sqliteTable('requests', {
  id: text('id').primaryKey(),
  revision: integer('revision').notNull(),
  definition: text('definition', { mode: 'json' })
    .$type<RequestDefinition>()
    .notNull(),
});

export const workflows = sqliteTable('workflows', {
  id: text('id').primaryKey(),
  revision: integer('revision').notNull(),
  definition: text('definition', { mode: 'json' }).$type<Workflow>().notNull(),
});

export const environments = sqliteTable('environments', {
  id: text('id').primaryKey(),
  revision: integer('revision').notNull(),
  definition: text('definition', { mode: 'json' })
    .$type<Environment>()
    .notNull(),
});

/** Where steps were put on the board; not part of the workflow itself. */
export const arrangements = sqliteTable('arrangements', {
  workflowId: text('workflow_id').primaryKey(),
  arrangement: text('arrangement', { mode: 'json' })
    .$type<Arrangement>()
    .notNull(),
});

/** Summary columns support history queries without parsing full reports. */
export const runs = sqliteTable(
  'runs',
  {
    runId: text('run_id').primaryKey(),
    workflowId: text('workflow_id').notNull(),
    workflowRevision: integer('workflow_revision').notNull(),
    environmentId: text('environment_id'),
    startedBy: text('started_by').$type<RunStarter>(),
    status: text('status').notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    problem: text('problem'),
    record: text('record', { mode: 'json' }).$type<RunRecord>().notNull(),
  },
  (table) => [
    index('runs_workflow_started').on(table.workflowId, table.startedAt),
    index('runs_status').on(table.status),
  ],
);
