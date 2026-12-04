/**
 * In-renderer DuckDB for the interactive report. The WebAssembly module and its worker are
 * bundled with the app, so the report works offline.
 */
import * as duckdb from '@duckdb/duckdb-wasm';
import duckdbWasm from '@duckdb/duckdb-wasm/dist/duckdb-base.wasm?url';
// eslint-disable-next-line import/extensions -- the worker file's name ends in .js
import duckdbWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-base.worker.js?url';
import {
  BASE_TABLE,
  ENCOUNTER_TABLE,
  type EncounterSelection,
  encounterTypesCondition,
  replaceEncounterTable,
} from './encounter-table';
import { categoryTalliesSql, type CategoryTally } from './category-order';
import { Coordinator, DuckDBWASMConnector } from '@uwdata/mosaic-core';
import { warmUpSql, warmUpStream } from './warm-up';
import type { ReportProgress } from '../../../shared/transform';

let databasePromise: Promise<duckdb.AsyncDuckDB> | undefined;

async function instantiate(): Promise<duckdb.AsyncDuckDB> {
  const bundle = await duckdb.selectBundle({
    base: { mainModule: duckdbWasm, mainWorker: duckdbWorker },
  });
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);

  const t0 = performance.now();
  const connection = await db.connect();
  try {
    const { table, bytes } = warmUpStream();
    await connection.insertArrowFromIPCStream(bytes, { name: table, create: true });
    for (const sql of warmUpSql()) {
      await connection.query(sql);
    }
  } finally {
    await connection.close();
  }
  window.trackingTool.logDebug(`duckdb: warm-up=${Math.round(performance.now() - t0)}ms`);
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

/** Runs loads one at a time: the report can ask for another while one is still in progress. */
function queued<T>(work: () => Promise<T>): Promise<T> {
  const result = pendingLoad.then(work);
  pendingLoad = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** The rows of a query, as plain objects. */
async function queryRows<T>(coordinator: Coordinator, sql: string): Promise<T[]> {
  const table = (await coordinator.query(sql, { cache: false })) as {
    schema: { fields: { name: string }[] };
    toArray(): Record<string, unknown>[];
  };
  const names = table.schema.fields.map((field) => field.name);
  return table
    .toArray()
    .map((row) => Object.fromEntries(names.map((name) => [name, row[name]])) as T);
}

/** The first and last dates of the base table's encounters, as 'yyyy-MM-dd', or '' when empty. */
export interface DateRange {
  first: string;
  last: string;
}

/** The data version the base table holds, so a report reopened over unchanged data reuses it. */
let loadedVersion: string | undefined;

/** How many chunk tables the base table's view reads, to drop on the next load. */
let baseChunkTables = 0;

/**
 * Loads every report encounter's row into the base table, unless it already holds the data's
 * current version, and returns the range of the dates of the encounters of these types.
 */
export function loadReportRows(
  encounterTypes: string[],
  rowOptions: Parameters<typeof window.trackingTool.reportRows>[0]['rowOptions'],
  onProgress?: (progress: ReportProgress) => void,
): Promise<DateRange> {
  return queued(async () => {
    const t0 = performance.now();
    const cleanup = onProgress && window.trackingTool.onReportProgress(onProgress);
    // the main process builds the rows while DuckDB starts
    const rows = window.trackingTool
      .reportRows({ rowOptions, knownVersion: loadedVersion })
      .finally(() => cleanup?.());
    const [db, coordinator] = await Promise.all([database(), reportCoordinator()]);
    const tStarted = performance.now();
    const result = await rows;
    const t1 = performance.now();

    if (result.bytes) {
      // measured before the insert hands the bytes to DuckDB's worker, which empties them
      const megabytes = (
        result.bytes.reduce((sum, chunk) => sum + chunk.length, 0) /
        1024 /
        1024
      ).toFixed(1);
      loadedVersion = undefined;
      const connection = await db.connect();
      try {
        // One stream from each encounter worker, each its own table: DuckDB creates a table from
        // a stream several times faster than it appends one to a table
        await connection.query(`DROP VIEW IF EXISTS ${BASE_TABLE}`);
        for (let i = 0; i < baseChunkTables; i += 1) {
          await connection.query(`DROP TABLE IF EXISTS ${BASE_TABLE}_${i}`);
        }
        baseChunkTables = 0;
        for (const [i, chunk] of result.bytes.entries()) {
          await connection.insertArrowFromIPCStream(chunk, {
            name: `${BASE_TABLE}_${i}`,
            create: true,
          });
          baseChunkTables = i + 1;
        }
        await connection.query(
          `CREATE VIEW ${BASE_TABLE} AS ${result.bytes
            .map((_, i) => `SELECT * FROM ${BASE_TABLE}_${i}`)
            .join(' UNION ALL ')}`,
        );
      } finally {
        await connection.close();
      }
      loadedVersion = result.version;
      window.trackingTool.logDebug(
        `duckdb: ipc=${Math.round(t1 - t0)}ms (duckdb started at ${Math.round(tStarted - t0)}ms), insert=${Math.round(performance.now() - t1)}ms (${megabytes}MB)`,
      );
    } else {
      window.trackingTool.logDebug(
        `duckdb: unchanged, reused the base table (check=${Math.round(t1 - t0)}ms)`,
      );
    }

    const [range] = await queryRows<{ first: string | null; last: string | null }>(
      coordinator,
      `SELECT strftime(min(encounter_date), '%Y-%m-%d') AS first, ` +
        `strftime(max(encounter_date), '%Y-%m-%d') AS last FROM ${BASE_TABLE} ` +
        `WHERE ${encounterTypesCondition(encounterTypes)}`,
    );
    return { first: range?.first ?? '', last: range?.last ?? '' };
  });
}

/** What the charts need to know about the selected encounters before they're built. */
export interface Selected {
  /** The first and last months of the selected encounters, as 'yyyy-MM', or null when empty. */
  months: [string, string] | null;
  tallies: CategoryTally[];
}

/**
 * Replaces the encounters table with the base table's rows the selection keeps. Disconnects
 * every chart and empties Mosaic's caches, so charts built afterwards read the new table.
 */
export function selectEncounters(selection: EncounterSelection): Promise<Selected> {
  return queued(async () => {
    const coordinator = await reportCoordinator();

    const t0 = performance.now();
    await replaceEncounterTable(coordinator, selection);

    // A chart built from the previous load can still query while the table is replaced, and
    // its cached result would answer the same SQL after the reload. Queries run in order, so
    // anything cached before this point read the old table.
    coordinator.clear({ clients: false, cache: true });

    const t1 = performance.now();
    const [months] = await queryRows<{ first: string | null; last: string | null }>(
      coordinator,
      `SELECT min(month) AS first, max(month) AS last FROM ${ENCOUNTER_TABLE}`,
    );
    const tallies = await queryRows<CategoryTally>(coordinator, categoryTalliesSql());
    window.trackingTool.logDebug(
      `duckdb: select=${Math.round(t1 - t0)}ms, months+tallies=${Math.round(performance.now() - t1)}ms`,
    );

    return {
      months: months?.first && months.last ? [months.first, months.last] : null,
      tallies,
    };
  });
}
