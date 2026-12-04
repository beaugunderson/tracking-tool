import async from 'async';
import DataStore from '@seald-io/nedb';
import fs from 'node:fs';
import log from 'electron-log';
import os from 'node:os';
import path from 'node:path';
import { deriveGoalsOfCare, parseNedbContent } from './encounter-files';
import { encodeBaseRows } from '../shared/encounter-arrow';
import { type EncounterCacheStore, type StoredEncounterFile } from './encounter-cache-store';
import { EncounterPool } from './encounter-pool';
import { type FileText, type FixList, type ReportRowOptions } from './encounter-shard';
import { type Fix } from '../shared/fix';
import { formatDatabase, parseDate } from '../shared/date-utils';
import { glob } from 'glob';
import { inferMrns, type RawEncounter, type ReportProgress } from '../shared/transform';
import { isAfter, subYears } from 'date-fns';
import { isEqual } from 'lodash';

export { applyMigrationsInMemory } from './encounter-files';
export type { ReportRowOptions } from './encounter-shard';

// --- Data migrations (moved from src/data.ts) ---

interface Migration {
  id: string;
  query: object;
  transform: (encounter: RawEncounter) => RawEncounter;
}

const migrations: Migration[] = [
  {
    id: '0b0ac661-956b-43e4-a130-7fba4425651f',
    query: { encounterType: 'patient' },
    transform: (encounter) => ({
      ...encounter,
      goalsOfCare: deriveGoalsOfCare(encounter),
    }),
  },
  {
    id: 'c1823bb1-1509-4684-8c3c-f0cad40b24e9',
    query: { encounterType: 'patient' },
    transform: (encounter) => {
      const dateOfBirth = parseDate(encounter.dateOfBirth);
      if (dateOfBirth && isAfter(dateOfBirth, new Date())) {
        return {
          ...encounter,
          dateOfBirth: formatDatabase(subYears(dateOfBirth, 100)),
        };
      }
      return encounter;
    },
  },
  {
    id: 'c8656182-2424-11ea-b2c2-3bd0ed5f017c',
    query: { encounterType: 'patient' },
    transform: (encounter) => {
      if (encounter.externalSupportiveCare && !encounter.otherCommunityResources) {
        return { ...encounter, otherCommunityResources: true };
      }
      return encounter;
    },
  },
  {
    id: '998a042a-2425-11ea-a6cf-6b377a9d7b45',
    query: { encounterType: 'community' },
    transform: (encounter) => {
      if (encounter.externalSupportiveCare && !encounter.otherCommunityResources) {
        return { ...encounter, otherCommunityResources: true };
      }
      return encounter;
    },
  },
];

export function applyMigrations(dataStore: DataStore): Promise<DataStore> {
  return new Promise((resolve, reject) => {
    async.eachSeries(
      migrations,
      (migration: Migration, cbMigration: (err?: Error | null) => void) => {
        dataStore.findOne(
          { migration: migration.id },
          {},
          (findErr: Error | null, found: unknown) => {
            if (findErr) return cbMigration(findErr);
            if (found) return cbMigration();

            dataStore.find<RawEncounter>(
              migration.query,
              {},
              (queryErr: Error | null, results) => {
                if (queryErr) return cbMigration(queryErr);

                async.eachSeries(
                  results,
                  (result: RawEncounter, cbEncounter: (err?: Error | null) => void) => {
                    const transformed = migration.transform(result);
                    if (!isEqual(result, transformed)) {
                      dataStore.update(
                        { _id: transformed._id },
                        transformed,
                        {},
                        (updateErr: Error | null, n: number) => {
                          if (updateErr || n !== 1) {
                            cbEncounter(
                              updateErr || new Error(`Update failed for _id "${transformed._id}"`),
                            );
                          } else {
                            cbEncounter();
                          }
                        },
                      );
                    } else {
                      cbEncounter();
                    }
                  },
                  (encounterErr?: Error | null) => {
                    if (encounterErr) return cbMigration(encounterErr);
                    dataStore.insert({ migration: migration.id }, (insertErr) =>
                      cbMigration(insertErr),
                    );
                  },
                );
              },
            );
          },
        );
      },
      (err?: Error | null) => {
        if (err) reject(err);
        else resolve(dataStore);
      },
    );
  });
}

// --- I/O functions ---

export async function openDataStore(filename: string): Promise<DataStore> {
  const ds = new DataStore({
    autoload: true,
    compareStrings: (a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase()),
    filename,
    timestampData: true,
  });
  await ds.autoloadPromise;
  return ds;
}

type ProgressCallback = (progress: ReportProgress) => void;

/** Normalize a glob pattern for cross-platform use (glob v10+ treats backslashes as escapes). */
export function normalizeGlobPattern(pattern: string): string {
  return pattern.replaceAll('\\', '/');
}

/** Extract username from an encounter file path (works with both / and \ separators). */
export function usernameFromEncounterPath(filePath: string): string {
  return path.basename(path.dirname(filePath));
}

/**
 * Every user's encounters file, sorted, which is the order reports list their encounters in:
 * glob's own order changes from call to call.
 */
async function getEncounterFiles(rootPath: string): Promise<string[]> {
  const pattern = normalizeGlobPattern(path.join(rootPath, '*', 'encounters.json'));
  return (await glob(pattern)).sort();
}

/**
 * Identifies the data a report load reads: every encounters file and the fixes file, by
 * modification time and size. Equal versions mean a report window can reuse what it loaded.
 */
export async function encounterDataVersion(rootPath: string): Promise<string> {
  const files = await getEncounterFiles(rootPath);
  files.push(path.join(rootPath, 'fixes', 'fixes.json'));
  const stats = await Promise.all(
    files.map(async (file) => {
      const stat = await fs.promises.stat(file).catch(() => undefined);
      return `${file}:${stat?.mtimeMs ?? '-'}:${stat?.size ?? '-'}`;
    }),
  );
  return stats.join('\n');
}

export async function getFixes(filename: string): Promise<Fix[]> {
  log.debug(`getFixes: "${filename}"`);
  if (!fs.existsSync(filename)) return [];

  const dataStore = new DataStore({
    autoload: true,
    filename,
    timestampData: true,
  });
  await dataStore.autoloadPromise;

  return new Promise((resolve, reject) => {
    dataStore
      .find<Fix>({})
      .sort({ createdAt: 1 })
      .exec((err: Error | null, results) => {
        if (err) reject(err);
        else resolve(results);
      });
  });
}

// --- Fast reporting pipeline (bypasses NeDB for read-only bulk access) ---

/**
 * Holds each encounters.json's parsed, migrated encounters across report loads, reused while the
 * file's modification time and size are unchanged; the cacheStore carries them across app
 * starts. Fixes are applied to copies.
 */
const pool = new EncounterPool();

/** Stops the encounter workers, so the next load starts from nothing, as an app restart does. */
export function forgetCachedEncounters() {
  pool.reset();
}

/** One report load at a time: a load decides which worker holds which file. */
let loads: Promise<unknown> = Promise.resolve();

function exclusive<T>(load: () => Promise<T>): Promise<T> {
  const next = loads.then(load, load);
  loads = next.catch(() => {});
  return next;
}

/** Cache writes wait until a load has answered, so they never delay a report. */
let cacheWrites: Promise<void> = Promise.resolve();

/** Stores the files the load parsed from the share, then drops entries for files now gone. */
function writeLater(cacheStore: EncounterCacheStore, parsed: Stat[], keep: string[]) {
  cacheWrites = cacheWrites
    .then(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    )
    .then(() =>
      // queued like a load, so what the workers hold can't change while they serialize it
      exclusive(async () => {
        const current = parsed.filter(({ file, mtimeMs, size }) =>
          pool.holds(file, mtimeMs, size),
        );
        const byWorker = pool.byWorker(current.map(({ file }) => file));
        const json = await Promise.all(
          byWorker.map((own, worker) =>
            own.length ? pool.call<string[]>(worker, { op: 'json', files: own }) : [],
          ),
        );
        const byFile = new Map(byWorker.flatMap((own, w) => own.map((f, i) => [f, json[w][i]])));
        return current.map(
          (stat): StoredEncounterFile => ({ ...stat, json: byFile.get(stat.file)! }),
        );
      }),
    )
    .then(async (entries) => {
      for (const entry of entries) {
        await cacheStore
          .write(entry)
          .catch((err) => log.error(`encounter cache: write failed (${(err as Error).name})`));
      }
      await cacheStore
        .prune(keep)
        .catch((err) => log.error(`encounter cache: prune failed (${(err as Error).name})`));
    })
    .catch((err) => log.error(`encounter cache: not written (${(err as Error).name})`));
}

/** Resolves once the cache writes of every load so far have finished. */
export function settleCacheWrites() {
  return cacheWrites;
}

/** When a fix was made; read straight from the file, NeDB stores dates as {"$$date": ms}. */
function fixTime(fix: Fix): number {
  const createdAt = fix.createdAt as unknown as { $$date?: number } | undefined;
  return createdAt?.$$date ?? 0;
}

/** Read and parse a NeDB file directly, bypassing the NeDB engine. */
function readNedbFileDirect<T extends { _id?: string }>(filename: string): T[] {
  if (!fs.existsSync(filename)) return [];
  return parseNedbContent<T>(fs.readFileSync(filename, 'utf-8'));
}

/** Each encounter's newest fix, read straight from the fixes file; none when not fixing MRNs. */
function readFixes(rootPath: string, fixMrns: boolean): FixList {
  if (!fixMrns) {
    return [];
  }
  const fixesByUniqueId = new Map<string, Fix>();
  // NeDB rewrites the file sorted by _id on every open, so file order says nothing about age
  for (const fix of readNedbFileDirect<Fix>(path.join(rootPath, 'fixes', 'fixes.json'))) {
    const current = fix.uniqueId ? fixesByUniqueId.get(fix.uniqueId) : undefined;
    if (fix.uniqueId && (!current || fixTime(fix) >= fixTime(current))) {
      fixesByUniqueId.set(fix.uniqueId, fix);
    }
  }
  return [...fixesByUniqueId].map(([uniqueId, { dateOfBirth, mrn, providenceMrn }]) => [
    uniqueId,
    { dateOfBirth, mrn, providenceMrn },
  ]);
}

const CONCURRENCY = 10;

/** Runs each in batches of CONCURRENCY, so a network share never sees hundreds of requests. */
async function inBatches<T, R>(items: readonly T[], each: (item: T) => Promise<R>) {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    results.push(...(await Promise.all(items.slice(i, i + CONCURRENCY).map(each))));
  }
  return results;
}

/** A file's bytes, transferred to its worker when they own their buffer, copied otherwise. */
function transferable(bytes: Buffer): { text: Uint8Array; transfer: ArrayBuffer[] } {
  const owns = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  const text = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { text, transfer: owns ? [bytes.buffer as ArrayBuffer] : [] };
}

interface Stat {
  file: string;
  mtimeMs: number;
  size: number;
}

/**
 * Brings the workers' encounters up to date with the share. A file that changed since a worker
 * read it comes from the cache store when that holds its current version, and is otherwise
 * copied from the share and parsed. Returns the files in report order, grouped by the worker
 * holding each, and the newly parsed files for the cache store.
 */
async function syncEncounterFiles(
  rootPath: string,
  onProgress: ProgressCallback | undefined,
  cacheStore: EncounterCacheStore | undefined,
) {
  const tStart = performance.now();
  const files = await getEncounterFiles(rootPath);
  onProgress?.({ phase: 'Checking encounter files', current: 0, total: files.length });

  const stats = await inBatches(files, async (file): Promise<Stat> => {
    const { mtimeMs, size } = await fs.promises.stat(file);
    return { file, mtimeMs, size };
  });
  const stale = stats.filter(({ file, mtimeMs, size }) => !pool.holds(file, mtimeMs, size));

  const texts: (FileText & Stat & { transfer: ArrayBuffer[] })[] = [];
  const changed: Stat[] = [];
  await inBatches(stale, async (stat) => {
    const stored = await cacheStore?.read(stat.file);
    if (stored && stored.mtimeMs === stat.mtimeMs && stored.size === stat.size) {
      const username = usernameFromEncounterPath(stat.file);
      texts.push({ ...stat, username, text: stored.json, fromCache: true, transfer: [] });
    } else {
      changed.push(stat);
    }
  });

  const tStored = performance.now();

  // Copy encounter files to a local temp directory first: reading from local disk is much faster
  // than reading from a network drive (S:\)
  onProgress?.({ phase: 'Copying encounter files', current: 0, total: changed.length });
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tracking-tool-'));
  try {
    await inBatches(changed, async (stat) => {
      const username = usernameFromEncounterPath(stat.file);
      const localPath = path.join(tmpDir, `${username}.json`);
      await fs.promises.copyFile(stat.file, localPath);
      const bytes = transferable(await fs.promises.readFile(localPath));
      texts.push({ ...stat, username, ...bytes, fromCache: false });
    });
  } finally {
    fs.promises
      .rm(tmpDir, { recursive: true })
      .catch((err) => log.error(`Failed to clean temp dir (${(err as Error).name})`));
  }

  const tRead = performance.now();

  pool.keepOnly(files);
  const loading = Array.from({ length: pool.size }, () => [] as typeof texts);
  for (const text of texts) {
    const worker = pool.workerFor(text.file);
    pool.record(text.file, { worker, mtimeMs: text.mtimeMs, size: text.size });
    loading[worker].push(text);
  }
  const byWorker = pool.byWorker(files);

  onProgress?.({ phase: 'Reading encounters', current: 0, total: texts.length });
  await Promise.all(
    byWorker.map((keep, worker) =>
      pool.call(
        worker,
        {
          op: 'load',
          texts: loading[worker].map(({ file, username, text, fromCache }) => ({
            file,
            username,
            text,
            fromCache,
          })),
          keep,
        },
        loading[worker].flatMap(({ transfer }) => transfer),
      ),
    ),
  );

  log.debug(
    `syncEncounterFiles: ${files.length} files, ${stale.length} stale (${stale.length - changed.length} from the cache store), stat+store=${Math.round(tStored - tStart)}ms, copy+read=${Math.round(tRead - tStored)}ms, parse=${Math.round(performance.now() - tRead)}ms (workers ${pool.spread()})`,
  );
  return { files, byWorker, parsed: changed };
}

/** In report order, each file's answer from the worker holding it. */
function inFileOrder<T>(files: readonly string[], byWorker: string[][], answers: T[][]): T[] {
  const byFile = new Map<string, T>();
  byWorker.forEach((own, worker) =>
    own.forEach((file, i) => byFile.set(file, answers[worker][i])),
  );
  return files.map((file) => byFile.get(file)!);
}

/** JSON of the Providence and Swedish MRN mappings, inferred from every file's patient MRNs. */
async function inferMrnMappings(files: string[], byWorker: string[][], fixes: FixList) {
  const pairs = await Promise.all(
    byWorker.map((own, worker) =>
      pool.call<string[][]>(worker, { op: 'mrnPairs', files: own, fixes }),
    ),
  );
  const encounters: { mrn: string; providenceMrn: string }[] = [];
  for (const flat of inFileOrder(files, byWorker, pairs)) {
    for (let i = 0; i < flat.length; i += 2) {
      encounters.push({ mrn: flat[i], providenceMrn: flat[i + 1] });
    }
  }
  return JSON.stringify(inferMrns(encounters));
}

/**
 * Main reporting pipeline: every report's encounters, transformed, as a JSON array in file
 * order. Reads encounter files directly (bypassing NeDB engine overhead), applies migrations in
 * memory, and fixes MRNs, all in the encounter workers.
 */
export function transformJson({
  rootPath,
  mapMrns = true,
  fixMrns = true,
  encounterTypes,
  rawFields,
  reportedInterventionsOnly,
  onProgress,
  cacheStore,
}: {
  rootPath: string;
  mapMrns?: boolean;
  fixMrns?: boolean;
  /** The encounter types to transform and return; every type when omitted. */
  encounterTypes?: string[];
  /** The encounters' own fields to keep; all when omitted. */
  rawFields?: ReadonlySet<string>;
  /** Only the encounters the Intervention Report lists. */
  reportedInterventionsOnly?: boolean;
  onProgress?: ProgressCallback;
  cacheStore?: EncounterCacheStore;
}): Promise<string> {
  return exclusive(async () => {
    const t0 = performance.now();
    const fixes = readFixes(rootPath, fixMrns);
    const { files, byWorker, parsed } = await syncEncounterFiles(rootPath, onProgress, cacheStore);
    const t1 = performance.now();

    onProgress?.({ phase: 'Transforming encounters', current: files.length, total: files.length });
    const mrnMappings = mapMrns ? await inferMrnMappings(files, byWorker, fixes) : null;
    const t2 = performance.now();

    const bodies = await Promise.all(
      byWorker.map((own, worker) =>
        pool.call<string[]>(worker, {
          op: 'transform',
          files: own,
          fixes,
          mrnMappings,
          encounterTypes,
          rawFields: rawFields && [...rawFields],
          reportedInterventionsOnly,
        }),
      ),
    );
    const json = `[${inFileOrder(files, byWorker, bodies).filter(Boolean).join(',')}]`;

    log.debug(
      `transformJson: load=${Math.round(t1 - t0)}ms, mrns=${Math.round(t2 - t1)}ms, transform=${Math.round(performance.now() - t2)}ms (${(json.length / 1024 / 1024).toFixed(1)}MB)`,
    );
    if (cacheStore) writeLater(cacheStore, parsed, files);
    return json;
  });
}

/**
 * Every encounter's row for the interactive and Other reports, with MRNs mapped and fixed, as
 * Arrow IPC streams for the renderer's DuckDB, one from each worker holding encounters. Each
 * report selects its encounter types from them.
 */
export function reportRows({
  rootPath,
  rowOptions,
  onProgress,
  cacheStore,
}: {
  rootPath: string;
  rowOptions: ReportRowOptions;
  onProgress?: ProgressCallback;
  cacheStore?: EncounterCacheStore;
}): Promise<Uint8Array[]> {
  return exclusive(async () => {
    const t0 = performance.now();
    const fixes = readFixes(rootPath, true);
    const { files, byWorker, parsed } = await syncEncounterFiles(rootPath, onProgress, cacheStore);
    const t1 = performance.now();

    onProgress?.({ phase: 'Transforming encounters', current: files.length, total: files.length });
    const mrnMappings = await inferMrnMappings(files, byWorker, fixes);
    const t2 = performance.now();

    const chunks = (
      await Promise.all(
        byWorker.map((own, worker) =>
          pool.call<Uint8Array | null>(worker, {
            op: 'rows',
            files: own,
            fixes,
            mrnMappings,
            rowOptions,
          }),
        ),
      )
    ).filter((chunk): chunk is Uint8Array => chunk !== null);
    // with no encounters, one empty chunk still gives the table its columns
    if (!chunks.length) {
      chunks.push(encodeBaseRows([]));
    }

    const megabytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0) / 1024 / 1024;
    log.debug(
      `reportRows: load=${Math.round(t1 - t0)}ms, mrns=${Math.round(t2 - t1)}ms, rows=${Math.round(performance.now() - t2)}ms (workers ${pool.spread()}; ${megabytes.toFixed(1)}MB in ${chunks.length} chunks)`,
    );
    if (cacheStore) writeLater(cacheStore, parsed, files);
    return chunks;
  });
}

/** Every encounter of one type, untransformed, in file order. */
export function encountersOfType({
  rootPath,
  encounterType,
  cacheStore,
}: {
  rootPath: string;
  encounterType: string;
  cacheStore?: EncounterCacheStore;
}): Promise<RawEncounter[]> {
  return exclusive(async () => {
    const { files, byWorker, parsed } = await syncEncounterFiles(rootPath, undefined, cacheStore);
    const json = await Promise.all(
      byWorker.map((own, worker) =>
        pool.call<string[]>(worker, { op: 'encounters', files: own, encounterType }),
      ),
    );
    if (cacheStore) writeLater(cacheStore, parsed, files);
    return inFileOrder(files, byWorker, json).flatMap(
      (text) => JSON.parse(text) as RawEncounter[],
    );
  });
}
