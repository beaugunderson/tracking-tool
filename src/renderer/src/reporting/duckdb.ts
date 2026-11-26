/**
 * In-renderer DuckDB for the interactive report. The WebAssembly module and its worker are
 * bundled with the app, so the report works offline.
 */
import * as duckdb from '@duckdb/duckdb-wasm';
import duckdbWasm from '@duckdb/duckdb-wasm/dist/duckdb-base.wasm?url';
// eslint-disable-next-line import/extensions -- the worker file's name ends in .js
import duckdbWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-base.worker.js?url';
import { Coordinator, DuckDBWASMConnector } from '@uwdata/mosaic-core';
import {
  createChartViewsSql,
  createEncounterTableSql,
  type EncounterRow,
} from './encounter-table';

const ROWS_FILE = 'encounter-rows.json';

let databasePromise: Promise<duckdb.AsyncDuckDB> | undefined;

async function instantiate(): Promise<duckdb.AsyncDuckDB> {
  const bundle = await duckdb.selectBundle({
    base: { mainModule: duckdbWasm, mainWorker: duckdbWorker },
  });
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  return db;
}

/** The shared DuckDB instance, started on first use. */
export function database(): Promise<duckdb.AsyncDuckDB> {
  databasePromise ??= instantiate();
  return databasePromise;
}

let coordinatorPromise: Promise<Coordinator> | undefined;
let pendingLoad: Promise<void> = Promise.resolve();

/** The Mosaic coordinator every report chart queries through. */
export function reportCoordinator(): Promise<Coordinator> {
  coordinatorPromise ??= database().then(
    (db) => new Coordinator(new DuckDBWASMConnector({ duckdb: db })),
  );
  return coordinatorPromise;
}

/**
 * Replaces the encounters table with the given rows. Disconnects every chart and empties the
 * query cache, so charts built afterwards read the new table.
 */
export function loadEncounterRows(rows: EncounterRow[]): Promise<void> {
  // Loads run one at a time: the report can ask for a reload while one is still in progress
  const load = pendingLoad.then(async () => {
    const db = await database();
    const coordinator = await reportCoordinator();

    coordinator.clear();
    await db.registerFileText(ROWS_FILE, JSON.stringify(rows));
    await coordinator.exec(createEncounterTableSql(ROWS_FILE));
    await coordinator.exec(createChartViewsSql());
    await db.dropFile(ROWS_FILE);

    // A chart built from the previous load can still query while the table is replaced, and
    // its cached result would answer the same SQL after the reload. Queries run in order, so
    // anything cached before this point read the old table.
    coordinator.clear({ clients: false, cache: true });
  });

  pendingLoad = load.catch(() => undefined);
  return load;
}
