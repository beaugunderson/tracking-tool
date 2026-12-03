/**
 * Test helper: a synchronous DuckDB-WASM instance running in Node, loaded with encounter rows the
 * same way the report loads them in the renderer.
 */
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import { type Connector, Coordinator } from '@uwdata/mosaic-core';
import {
  createChartViewsSql,
  createEncounterTableSql,
  type EncounterRow,
  replaceEncounterTable,
} from './encounter-table';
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

async function createDatabase() {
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

export async function encounterDatabase(rows: EncounterRow[]): Promise<TestDatabase> {
  const db = await createDatabase();
  const connection = db.connect();
  db.registerFileText('rows.json', JSON.stringify(rows));
  connection.query(createEncounterTableSql('rows.json'));
  connection.query(createChartViewsSql());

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
  load(rows: EncounterRow[]): Promise<void>;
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

  let loads = 0;

  return {
    coordinator,
    async load(rows) {
      loads += 1;
      const file = `rows-${loads}.json`;
      db.registerFileText(file, JSON.stringify(rows));
      await replaceEncounterTable(coordinator, file);
      db.dropFile(file);
    },
  };
}
