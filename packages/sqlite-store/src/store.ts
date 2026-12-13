import { resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { migrate } from 'drizzle-orm/sqlite-proxy/migrator';
import type {
  Collection,
  RunRecord,
  RunSummary,
  WorkspaceStore,
} from '@project-neo/app-service';
import {
  arrangements,
  environments,
  requests,
  runs,
  workflows,
} from './schema';

export const migrationsFolder = resolve(__dirname, '../../drizzle');

export interface SqliteStore extends WorkspaceStore {
  /** The database file, or :memory:. */
  readonly path: string;
  close(): void;
}

/*
 * Drizzle's stable release has no node:sqlite driver yet, so its official
 * sqlite-proxy driver is connected to a node:sqlite connection here. Replace
 * this with drizzle-orm/node-sqlite once Drizzle 1.0 is stable.
 */
function connect(database: DatabaseSync) {
  return drizzle(async (query, params: SQLInputValue[], method) => {
    const statement = database.prepare(query);
    if (method === 'run') {
      statement.run(...params);
      return { rows: [] };
    }
    statement.setReturnArrays(true);
    if (method === 'get')
      return { rows: statement.get(...params) as unknown as unknown[] };
    return { rows: statement.all(...params) as unknown as unknown[] };
  });
}

type Database = ReturnType<typeof connect>;
type DefinitionTable = typeof requests | typeof workflows | typeof environments;

function collection<T extends { id: string; revision: number }>(
  db: Database,
  table: DefinitionTable,
): Collection<T> {
  return {
    async get(id) {
      const row = await db
        .select({ definition: table.definition })
        .from(table)
        .where(eq(table.id, id))
        .get();
      return row?.definition as unknown as T | undefined;
    },
    async list() {
      const rows = await db
        .select({ definition: table.definition })
        .from(table)
        .orderBy(asc(table.id));
      return rows.map((row) => row.definition as unknown as T);
    },
    async put(value) {
      const row = { id: value.id, revision: value.revision, definition: value };
      await db
        .insert(table)
        .values(row as unknown as typeof table.$inferInsert)
        .onConflictDoUpdate({
          target: table.id,
          set: { revision: row.revision, definition: row.definition as never },
        });
    },
    async delete(id) {
      await db.delete(table).where(eq(table.id, id));
    },
  };
}

function summaryFrom(row: typeof runs.$inferSelect): RunSummary {
  return {
    runId: row.runId,
    workflowId: row.workflowId,
    workflowRevision: row.workflowRevision,
    ...(row.environmentId === null ? {} : { environmentId: row.environmentId }),
    ...(row.startedBy === null ? {} : { startedBy: row.startedBy }),
    status: row.status as RunSummary['status'],
    startedAt: row.startedAt,
    ...(row.finishedAt === null ? {} : { finishedAt: row.finishedAt }),
    ...(row.problem === null ? {} : { problem: row.problem }),
  };
}

/**
 * Opens (creating if needed) a workspace database and applies any pending
 * migrations. One connection serves one application service; the service
 * serializes writes, so transactions never overlap.
 */
export async function openSqliteStore(path: string): Promise<SqliteStore> {
  const database = new DatabaseSync(path);
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    if (path !== ':memory:') database.exec('PRAGMA journal_mode = WAL');
    const db = connect(database);

    async function transaction<T>(work: () => Promise<T>): Promise<T> {
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = await work();
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }

    await migrate(
      db,
      (queries) =>
        transaction(async () => {
          for (const query of queries) database.exec(query);
        }),
      { migrationsFolder },
    );

    return {
      path,
      requests: collection(db, requests),
      workflows: collection(db, workflows),
      environments: collection(db, environments),
      arrangements: {
        async list() {
          const rows = await db.select().from(arrangements);
          return Object.fromEntries(
            rows.map((row) => [row.workflowId, row.arrangement]),
          );
        },
        async put(workflowId, arrangement) {
          await db
            .insert(arrangements)
            .values({ workflowId, arrangement })
            .onConflictDoUpdate({
              target: arrangements.workflowId,
              set: { arrangement },
            });
        },
        async delete(workflowId) {
          await db
            .delete(arrangements)
            .where(eq(arrangements.workflowId, workflowId));
        },
      },
      runs: {
        async get(runId) {
          const row = await db
            .select({ record: runs.record })
            .from(runs)
            .where(eq(runs.runId, runId))
            .get();
          return row?.record;
        },
        async list(query = {}) {
          const filters: SQL[] = [];
          if (query.workflowId !== undefined)
            filters.push(eq(runs.workflowId, query.workflowId));
          if (query.environmentId !== undefined)
            filters.push(eq(runs.environmentId, query.environmentId));
          if (query.status !== undefined)
            filters.push(eq(runs.status, query.status));
          const select = db
            .select()
            .from(runs)
            .where(and(...filters))
            // rowid keeps insertion order for runs that start in the same ms.
            .orderBy(desc(runs.startedAt), desc(sql`rowid`));
          const rows =
            query.limit === undefined
              ? await select
              : await select.limit(query.limit);
          return rows.map(summaryFrom);
        },
        async put(record: RunRecord) {
          const row = {
            runId: record.runId,
            workflowId: record.workflowId,
            workflowRevision: record.workflowRevision,
            environmentId: record.environmentId ?? null,
            startedBy: record.startedBy ?? null,
            status: record.status,
            startedAt: record.startedAt,
            finishedAt: record.finishedAt ?? null,
            problem: record.problem ?? null,
            record,
          };
          const { runId: _key, ...changes } = row;
          await db
            .insert(runs)
            .values(row)
            .onConflictDoUpdate({ target: runs.runId, set: changes });
        },
      },
      transaction,
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
