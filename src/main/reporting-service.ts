import async from 'async';
import DataStore from '@seald-io/nedb';
import fs from 'node:fs';
import log from 'electron-log';
import os from 'node:os';
import path from 'node:path';
import { type CachedEncounterFile, type EncounterCacheStore } from './encounter-cache-store';
import { encodeBaseRows } from '../shared/encounter-arrow';
import { encounterRow } from '../shared/encounter-row';
import { type Fix } from '../shared/fix';
import { formatDatabase, parseDate } from '../shared/date-utils';
import { glob } from 'glob';
import { isAfter, subYears } from 'date-fns';
import { isEqual } from 'lodash';
import { type RawEncounter, type ReportProgress, transformEncounters } from '../shared/transform';
import { REPORT_FIELDS } from '../shared/report-fields';
import { usernameToName } from '../shared/usernames';

// --- Data migrations (moved from src/data.ts) ---

interface Migration {
  id: string;
  query: object;
  transform: (encounter: RawEncounter) => RawEncounter;
}

/**
 * Goals of Care is either checked directly on the form or, on encounters
 * predating the field, implied by the four legacy Advanced Care Planning
 * interventions it replaced. Never turns an existing true back into false.
 */
function deriveGoalsOfCare(encounter: RawEncounter): boolean {
  return Boolean(
    encounter.goalsOfCare ||
    encounter.facilitation ||
    encounter.valuesAssessment ||
    encounter.advancedIllness ||
    encounter.formCompletion,
  );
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

async function getEncounterFiles(rootPath: string): Promise<string[]> {
  const pattern = normalizeGlobPattern(path.join(rootPath, '*', 'encounters.json'));
  return glob(pattern);
}

/**
 * Identifies the data a report load reads: every encounters file and the fixes file, by
 * modification time and size. Equal versions mean a report window can reuse what it loaded.
 */
export async function encounterDataVersion(rootPath: string): Promise<string> {
  const files = [...(await getEncounterFiles(rootPath))].sort();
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
 * Parse NeDB content (newline-delimited JSON, append-only): later entries
 * for the same _id override earlier ones, and $$deleted entries remove docs.
 */
function parseNedbContent<T extends { _id?: string }>(content: string): T[] {
  const byId = new Map<string, T>();

  for (const line of content.split('\n')) {
    if (!line) continue;
    try {
      const doc = JSON.parse(line);
      if (doc.$$deleted && doc._id) {
        byId.delete(doc._id);
      } else if (doc._id) {
        byId.set(doc._id, doc);
      }
    } catch {
      // Skip malformed lines (partial writes, corruption)
    }
  }

  return Array.from(byId.values());
}

/**
 * Each encounters.json's parsed, migrated encounters, reused while the file's modification
 * time and size are unchanged; transform's cacheStore carries them across app starts. Fixes
 * are applied to copies.
 */
const encounterFileCache = new Map<string, CachedEncounterFile>();

/** Empties the in-memory cache, as an app restart does. */
export function forgetCachedEncounters() {
  encounterFileCache.clear();
}

const isCurrent = (cached: CachedEncounterFile | undefined, mtimeMs: number, size: number) =>
  cached !== undefined && cached.mtimeMs === mtimeMs && cached.size === size;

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

/** Apply data migrations in memory (no NeDB queries needed). Idempotent. */
export function applyMigrationsInMemory(encounters: RawEncounter[]): RawEncounter[] {
  const now = new Date();

  return encounters.map((encounter) => {
    let result = encounter;

    if (result.encounterType === 'patient') {
      const goalsOfCare = deriveGoalsOfCare(result);
      if (result.goalsOfCare !== goalsOfCare) {
        result = { ...result, goalsOfCare };
      }

      const dateOfBirth = parseDate(result.dateOfBirth);
      if (dateOfBirth && isAfter(dateOfBirth, now)) {
        result = { ...result, dateOfBirth: formatDatabase(subYears(dateOfBirth, 100)) };
      }
    }

    if (
      (result.encounterType === 'patient' || result.encounterType === 'community') &&
      result.externalSupportiveCare &&
      !result.otherCommunityResources
    ) {
      result = { ...result, otherCommunityResources: true };
    }

    return result;
  });
}

/**
 * Main reporting pipeline. Reads encounter files directly (bypassing NeDB
 * engine overhead), applies migrations in memory, uses indexed fix lookups,
 * and transforms encounters.
 */
export async function transform({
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
}) {
  const t0 = performance.now();

  // Build fix index for O(1) lookups (replaces O(n) findLast per encounter)
  let fixesByUniqueId: Map<string, Fix> | undefined;
  if (fixMrns) {
    onProgress?.({ phase: 'Loading fixes', current: 0, total: 0 });
    const fixesFilePath = path.join(rootPath, 'fixes', 'fixes.json');
    const fixes = readNedbFileDirect<Fix>(fixesFilePath);
    fixesByUniqueId = new Map();
    // NeDB rewrites the file sorted by _id on every open, so file order says nothing about age
    for (const fix of fixes) {
      const current = fix.uniqueId ? fixesByUniqueId.get(fix.uniqueId) : undefined;
      if (fix.uniqueId && (!current || fixTime(fix) >= fixTime(current))) {
        fixesByUniqueId.set(fix.uniqueId, fix);
      }
    }
  }

  const tFixes = performance.now();

  const files = await loadEncounterFiles({ rootPath, onProgress, cacheStore });

  const tLoad = performance.now();

  // A fix's uniqueId is `${username}-${_id}`, and NeDB _ids hold no dashes, so this set of _ids
  // lets an encounter without a fix skip building its key
  const fixedIds = new Set(
    [...(fixesByUniqueId?.keys() ?? [])].map((uniqueId) =>
      uniqueId.slice(uniqueId.lastIndexOf('-') + 1),
    ),
  );

  // Apply fixes to copies, so the cache keeps each file's own data
  const allEncounters: RawEncounter[] = [];
  for (const encounters of files) {
    for (const encounter of encounters) {
      const fix =
        fixMrns &&
        fixesByUniqueId &&
        encounter.encounterType === 'patient' &&
        fixedIds.has(encounter._id)
          ? fixesByUniqueId.get(`${encounter.username}-${encounter._id}`)
          : undefined;

      if (!fix) {
        allEncounters.push(encounter);
      } else {
        const fixed = { ...encounter };
        if (fix.dateOfBirth !== undefined) fixed.dateOfBirth = fix.dateOfBirth;
        if (fix.mrn !== undefined) fixed.mrn = fix.mrn;
        if (fix.providenceMrn !== undefined) fixed.providenceMrn = fix.providenceMrn;
        allEncounters.push(fixed);
      }
    }
  }

  const tParse = performance.now();
  onProgress?.({ phase: 'Transforming encounters', current: files.length, total: files.length });

  log.debug(
    `transform: fixes=${Math.round(tFixes - t0)}ms (${fixesByUniqueId?.size ?? 0} indexed), load=${Math.round(tLoad - tFixes)}ms, apply fixes=${Math.round(tParse - tLoad)}ms (${allEncounters.length} encounters)`,
  );

  const transformed = transformEncounters(allEncounters, mapMrns, (msg) => log.debug(msg), {
    encounterTypes,
    rawFields,
    reportedInterventionsOnly,
  });
  const tTransform = performance.now();

  log.debug(
    `transform: transformEncounters=${Math.round(tTransform - tParse)}ms, total=${Math.round(tTransform - t0)}ms`,
  );
  return transformed;
}

/** What turns an encounter into its row that the renderer knows and the main process doesn't. */
export interface ReportRowOptions {
  /** Intervention names counted as mental health intervention techniques. */
  mentalHealthInterventions: string[];
  /** Maps an Other encounter's activity field name to its display name. */
  otherCategoryNames: Record<string, string>;
}

/**
 * Every encounter's row for the interactive and Other reports, with MRNs mapped and fixed, as an
 * Arrow IPC stream for the renderer's DuckDB. Each report selects its encounter types from them.
 */
export async function reportRows({
  rootPath,
  rowOptions,
  onProgress,
  cacheStore,
}: {
  rootPath: string;
  rowOptions: ReportRowOptions;
  onProgress?: ProgressCallback;
  cacheStore?: EncounterCacheStore;
}): Promise<Uint8Array> {
  const encounters = await transform({
    rootPath,
    rawFields: REPORT_FIELDS,
    onProgress,
    cacheStore,
  });

  const t0 = performance.now();
  const options = {
    mentalHealthInterventions: new Set(rowOptions.mentalHealthInterventions),
    otherCategoryNames: rowOptions.otherCategoryNames,
    socialWorkerName: usernameToName,
  };
  const rows = encounters.map((encounter) => encounterRow(encounter, options));
  const t1 = performance.now();
  const bytes = encodeBaseRows(rows);
  log.debug(
    `reportRows: rows=${Math.round(t1 - t0)}ms, arrow=${Math.round(performance.now() - t1)}ms (${(bytes.length / 1024 / 1024).toFixed(1)}MB, ${rows.length} rows)`,
  );
  return bytes;
}

/**
 * Every encounters file's parsed, migrated encounters, in file order. Reads only the files that
 * changed since the last load; the rest come from the cache.
 */
export async function loadEncounterFiles({
  rootPath,
  onProgress,
  cacheStore,
}: {
  rootPath: string;
  onProgress?: ProgressCallback;
  cacheStore?: EncounterCacheStore;
}): Promise<RawEncounter[][]> {
  const tStart = performance.now();
  const encounterFiles = await getEncounterFiles(rootPath);
  const total = encounterFiles.length;

  const tGlob = performance.now();

  const CONCURRENCY = 10;

  // Only files that changed since the last report load need copying and parsing
  onProgress?.({ phase: 'Checking encounter files', current: 0, total });
  const changedFiles: { file: string; mtimeMs: number; size: number }[] = [];
  for (let i = 0; i < total; i += CONCURRENCY) {
    const batch = encounterFiles.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (file) => {
        const { mtimeMs, size } = await fs.promises.stat(file);

        if (isCurrent(encounterFileCache.get(file), mtimeMs, size)) {
          return;
        }

        const stored = await cacheStore?.read(file);
        if (stored && isCurrent(stored, mtimeMs, size)) {
          encounterFileCache.set(file, stored);
        } else {
          changedFiles.push({ file, mtimeMs, size });
        }
      }),
    );
  }

  for (const file of encounterFileCache.keys()) {
    if (!encounterFiles.includes(file)) encounterFileCache.delete(file);
  }

  const tStat = performance.now();

  // Copy encounter files to local temp directory first — reading from local disk
  // is much faster than reading from a network drive (S:\), especially for 73+ files.
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tracking-tool-'));
  const changed = changedFiles.length;
  onProgress?.({ phase: 'Copying encounter files', current: 0, total: changed });
  const localFiles: { file: string; username: string; localPath: string }[] = [];
  for (let i = 0; i < changed; i += CONCURRENCY) {
    const batch = changedFiles.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async ({ file }) => {
        const username = usernameFromEncounterPath(file);
        const localPath = path.join(tmpDir, `${username}.json`);
        await fs.promises.copyFile(file, localPath);
        return { file, username, localPath };
      }),
    );
    localFiles.push(...results);
    onProgress?.({ phase: 'Copying encounter files', current: localFiles.length, total: changed });
  }

  const tCopy = performance.now();

  // Read from local temp copies
  onProgress?.({ phase: 'Reading encounter files', current: 0, total: changed });
  const fileContents: { file: string; username: string; content: string }[] = [];
  for (let i = 0; i < localFiles.length; i += CONCURRENCY) {
    const batch = localFiles.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async ({ file, username, localPath }) => ({
        file,
        username,
        content: await fs.promises.readFile(localPath, 'utf-8'),
      })),
    );
    fileContents.push(...results);
    onProgress?.({
      phase: 'Reading encounter files',
      current: fileContents.length,
      total: changed,
    });
  }

  const tRead = performance.now();

  // Clean up temp directory (fire-and-forget)
  fs.promises
    .rm(tmpDir, { recursive: true })
    .catch((err) => log.error('Failed to clean temp dir', err));

  // Parse and migrate the changed files into the cache
  for (let i = 0; i < fileContents.length; i++) {
    const { file, username, content } = fileContents[i];
    onProgress?.({ phase: `Processing ${username}`, current: i + 1, total: changed });

    const rawDocs = parseNedbContent<RawEncounter>(content);
    const encounters = applyMigrationsInMemory(rawDocs.filter((doc) => doc.encounterType));
    for (const encounter of encounters) {
      encounter.username = username;
    }

    const { mtimeMs, size } = changedFiles.find((changedFile) => changedFile.file === file)!;
    const cached = { file, mtimeMs, size, encounters };
    encounterFileCache.set(file, cached);
    await cacheStore
      ?.write(cached)
      .catch((err) => log.error(`encounter cache: write failed (${(err as Error).name})`));
  }

  await cacheStore
    ?.prune(encounterFiles)
    .catch((err) => log.error(`encounter cache: prune failed (${(err as Error).name})`));

  const files = encounterFiles.map((file) => encounterFileCache.get(file)!.encounters);
  const tParse = performance.now();

  log.debug(
    `loadEncounterFiles: glob=${Math.round(tGlob - tStart)}ms (${total} files), stat=${Math.round(tStat - tGlob)}ms (${changed} changed), copy=${Math.round(tCopy - tStat)}ms, read=${Math.round(tRead - tCopy)}ms, parse+migrate=${Math.round(tParse - tRead)}ms`,
  );
  return files;
}
