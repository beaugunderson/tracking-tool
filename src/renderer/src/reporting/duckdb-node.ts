/**
 * Test helper: a synchronous DuckDB-WASM instance running in Node, loaded with encounter rows the
 * same way the report loads them in the renderer.
 */
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import {
  createChartViewsSql,
  createEncounterTableSql,
  type EncounterRow,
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

  if (value && typeof value === 'object' && 'toArray' in value) {
    return Array.from((value as { toArray(): unknown[] }).toArray(), plain);
  }

  return value;
}

export async function encounterDatabase(rows: EncounterRow[]): Promise<TestDatabase> {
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

  const connection = db.connect();
  db.registerFileText('rows.json', JSON.stringify(rows));
  connection.query(createEncounterTableSql('rows.json'));
  connection.query(createChartViewsSql());

  return {
    query(sql: string) {
      return connection
        .query(sql)
        .toArray()
        .map((row) =>
          Object.fromEntries(Object.entries(row.toJSON()).map(([k, v]) => [k, plain(v)])),
        );
    },
  };
}
