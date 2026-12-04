/**
 * Test helper: a synchronous DuckDB-WASM instance running in Node, loaded with encounter rows the
 * same way the report loads them in the renderer.
 */
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import {
  ALL_ENCOUNTERS,
  type BaseRow,
  createBaseTableSql,
  createChartViewsSql,
  type EncounterSelection,
  replaceEncounterTable,
  selectEncountersSql,
} from './encounter-table';
import { type Connector, Coordinator } from '@uwdata/mosaic-core';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const DIST = dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));

export type QueryRow = Record<string, unknown>;

export interface TestDatabase {
  query(sql: string): QueryRow[];
}

function plain(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return Number(value);
  }

  if (value && typeof value === 'object') {
    // Arrow lists
    if ('toArray' in value && !(Symbol.toPrimitive in value)) {
      return Array.from((value as { toArray(): unknown[] }).toArray(), plain);
    }

    // Arrow 128-bit integers (DuckDB's sum of INTEGER) convert with Number()
    if (Symbol.toPrimitive in value) {
      return Number(value);
    }
  }

  return value;
}

let databasePromise: Promise<duckdb.DuckDBBindings> | undefined;
let files = 0;

/**
 * One database per test file: instantiating DuckDB-WASM takes seconds, and every load replaces
 * the encounters table and its views, so a test never reads an earlier test's rows.
 */
function createDatabase() {
  databasePromise ??= instantiate();
  return databasePromise;
}

/** Instantiates the test file's database up front; call from beforeAll, so no test pays for it. */
export async function startDatabase(): Promise<void> {
  await createDatabase();
}

/** A file name no earlier load in this test file used. */
const nextFile = () => {
  files += 1;
  return `rows-${files}.json`;
};

async function instantiate() {
  const db = await duckdb.createDuckDB(
    {
      base: {
        mainModule: join(DIST, 'duckdb-base.wasm'),
        mainWorker: join(DIST, 'duckdb-node-base.worker.cjs'),
      },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  return db;
}

export async function encounterDatabase(
  rows: BaseRow[],
  selection: EncounterSelection = ALL_ENCOUNTERS,
): Promise<TestDatabase> {
  const db = await createDatabase();
  const connection = db.connect();
  const file = nextFile();
  db.registerFileText(file, JSON.stringify(rows));
  connection.query(createBaseTableSql(file));
  connection.query(selectEncountersSql(selection));
  connection.query(createChartViewsSql());
  db.dropFile(file);

  return {
    query(sql: string) {
      const table = connection.query(sql);
      const names = table.schema.fields.map((field) => field.name);

      return table
        .toArray()
        .map((row) => Object.fromEntries(names.map((name) => [name, plain(row[name])])));
    },
  };
}

export interface TestCoordinator {
  coordinator: Coordinator;
  /** Replaces the encounters table with `rows` the way the report does. */
  load(rows: BaseRow[], selection?: EncounterSelection): Promise<void>;
}

/** A Mosaic coordinator over a Node DuckDB, for exercising chart queries and selections. */
export async function encounterCoordinator(): Promise<TestCoordinator> {
  const db = await createDatabase();
  const connection = db.connect();

  const connector = {
    // Arrow IPC bytes, as the renderer's DuckDB-WASM connector returns them
    query: async ({ type, sql }: { type: string; sql: string }) => {
      const bytes = connection.useUnsafe((bindings, conn) => bindings.runQuery(conn, sql));
      return type === 'exec' ? undefined : bytes;
    },
  } as Connector;

  const coordinator = new Coordinator(connector, { logger: null });

  return {
    coordinator,
    async load(rows, selection = ALL_ENCOUNTERS) {
      const file = nextFile();
      db.registerFileText(file, JSON.stringify(rows));
      await coordinator.exec(createBaseTableSql(file));
      await replaceEncounterTable(coordinator, selection);
      db.dropFile(file);
    },
  };
}
