/**
 * One encounter worker's share of the encounters files: it parses and migrates them, holds them
 * between report loads, and transforms them for each report. Imports nothing from Electron, so it
 * runs in a worker thread.
 */
import { createDateMemo, type MrnMapping, type RawEncounter } from '../shared/transform';
import { encodeBaseRows } from '../shared/encounter-arrow';
import { encounterRow } from '../shared/encounter-row';
import { readEncounters } from './encounter-files';
import { REPORT_FIELDS } from '../shared/report-fields';
import { transformEncounters } from '../shared/transform';
import { usernameToName } from '../shared/usernames';

/** What turns an encounter into its row that the renderer knows and the main process doesn't. */
export interface ReportRowOptions {
  /** Intervention names counted as mental health intervention techniques. */
  mentalHealthInterventions: string[];
  /** Maps an Other encounter's activity field name to its display name. */
  otherCategoryNames: Record<string, string>;
}

/** An encounters file's text, read from the share or from the encrypted cache. */
export interface FileText {
  file: string;
  username: string;
  /** NeDB's UTF-8 bytes from the share, or the parsed encounters as JSON from the cache. */
  text: string | Uint8Array;
  fromCache: boolean;
}

/** What a fix changes on an encounter. */
export interface FixFields {
  dateOfBirth?: string;
  mrn?: string;
  providenceMrn?: string;
}

/** Each encounter's newest fix, by its `${username}-${_id}`. */
export type FixList = [uniqueId: string, fix: FixFields][];

interface Applied {
  /** In the order the reports list them: every file the shard holds, in global file order. */
  files: string[];
  fixes: FixList;
  /** JSON of the Providence and Swedish MRN mappings; null to map none. */
  mrnMappings: string | null;
}

export type ShardRequest =
  /** Holds the files' encounters, and lets go of every file not in keep. */
  | { op: 'load'; texts: FileText[]; keep: string[] }
  /** Each file's held encounters as JSON, for the cache store. */
  | { op: 'json'; files: string[] }
  /** Each file's patient encounters' [Swedish MRN, Providence MRN], flat, after fixes. */
  | { op: 'mrnPairs'; files: string[]; fixes: FixList }
  /** Each file's transformed encounters as the inside of a JSON array. */
  | ({
      op: 'transform';
      encounterTypes?: string[];
      rawFields?: string[];
      reportedInterventionsOnly?: boolean;
    } & Applied)
  /** Every encounter's report row, as an Arrow IPC stream; null when the shard holds none. */
  | ({ op: 'rows'; rowOptions: ReportRowOptions } & Applied)
  /** Each file's encounters of one type, untransformed, as a JSON array. */
  | { op: 'encounters'; files: string[]; encounterType: string };

/** Applies the fixes to copies, so the held encounters keep each file's own data. */
function fixer(fixes: FixList): (encounter: RawEncounter) => RawEncounter {
  const byUniqueId = new Map(fixes);
  // NeDB _ids hold no dashes, so an encounter whose _id has no fix skips building its key
  const fixedIds = new Set(
    fixes.map(([uniqueId]) => uniqueId.slice(uniqueId.lastIndexOf('-') + 1)),
  );

  return (encounter) => {
    if (encounter.encounterType !== 'patient' || !fixedIds.has(encounter._id)) {
      return encounter;
    }
    const fix = byUniqueId.get(`${encounter.username}-${encounter._id}`);
    if (!fix) {
      return encounter;
    }
    const fixed = { ...encounter };
    if (fix.dateOfBirth !== undefined) fixed.dateOfBirth = fix.dateOfBirth;
    if (fix.mrn !== undefined) fixed.mrn = fix.mrn;
    if (fix.providenceMrn !== undefined) fixed.providenceMrn = fix.providenceMrn;
    return fixed;
  };
}

const decoder = new TextDecoder();

const mappingsOf = (json: string | null) =>
  json === null ? undefined : (JSON.parse(json) as [MrnMapping, MrnMapping]);

/** The inside of a JSON array, so arrays from several files join with commas. */
const arrayBody = (values: unknown[]) =>
  values.length ? JSON.stringify(values).slice(1, -1) : '';

export class EncounterShard {
  private readonly held = new Map<string, RawEncounter[]>();

  private encountersOf(file: string) {
    return this.held.get(file) ?? [];
  }

  handle(request: ShardRequest): { result: unknown; transfer: ArrayBuffer[] } {
    switch (request.op) {
      case 'load': {
        for (const { file, username, text, fromCache } of request.texts) {
          const decoded = typeof text === 'string' ? text : decoder.decode(text);
          this.held.set(
            file,
            fromCache
              ? (JSON.parse(decoded) as RawEncounter[])
              : readEncounters(decoded, username),
          );
        }
        const keep = new Set(request.keep);
        for (const file of this.held.keys()) {
          if (!keep.has(file)) this.held.delete(file);
        }
        return { result: null, transfer: [] };
      }

      case 'json':
        return {
          result: request.files.map((file) => JSON.stringify(this.encountersOf(file))),
          transfer: [],
        };

      case 'mrnPairs': {
        const fix = fixer(request.fixes);
        const pairs = request.files.map((file) => {
          const flat: string[] = [];
          for (const raw of this.encountersOf(file)) {
            if (raw.encounterType === 'patient') {
              const encounter = fix(raw);
              if (encounter.mrn && encounter.providenceMrn) {
                flat.push(encounter.mrn, encounter.providenceMrn);
              }
            }
          }
          return flat;
        });
        return { result: pairs, transfer: [] };
      }

      case 'transform': {
        const fix = fixer(request.fixes);
        const mrnMappings = mappingsOf(request.mrnMappings);
        const rawFields = request.rawFields && new Set(request.rawFields);
        const dateMemo = createDateMemo();
        const bodies = request.files.map((file) =>
          arrayBody(
            transformEncounters(this.encountersOf(file).map(fix), false, undefined, {
              dateMemo,
              encounterTypes: request.encounterTypes,
              mrnMappings,
              rawFields,
              reportedInterventionsOnly: request.reportedInterventionsOnly,
            }),
          ),
        );
        return { result: bodies, transfer: [] };
      }

      case 'rows': {
        const fix = fixer(request.fixes);
        const encounters = request.files.flatMap((file) => this.encountersOf(file).map(fix));
        if (!encounters.length) {
          return { result: null, transfer: [] };
        }
        const transformed = transformEncounters(encounters, false, undefined, {
          mrnMappings: mappingsOf(request.mrnMappings),
          rawFields: REPORT_FIELDS,
        });
        const options = {
          mentalHealthInterventions: new Set(request.rowOptions.mentalHealthInterventions),
          otherCategoryNames: request.rowOptions.otherCategoryNames,
          socialWorkerName: usernameToName,
        };
        const bytes = encodeBaseRows(transformed.map((e) => encounterRow(e, options)));
        return { result: bytes, transfer: [bytes.buffer as ArrayBuffer] };
      }

      case 'encounters': {
        const json = request.files.map((file) =>
          JSON.stringify(
            this.encountersOf(file).filter((e) => e.encounterType === request.encounterType),
          ),
        );
        return { result: json, transfer: [] };
      }

      default:
        throw new Error('unknown request');
    }
  }
}

export interface ShardMessage {
  id: number;
  request: ShardRequest;
}

/**
 * A result with how long the shard took over it, or a failure carrying only the error's name:
 * messages can quote the patient data that failed.
 */
export type ShardReply =
  | { id: number; result: unknown; ms: number }
  | { id: number; error: string };

export function reply(
  shard: EncounterShard,
  { id, request }: ShardMessage,
): { message: ShardReply; transfer: ArrayBuffer[] } {
  try {
    const start = performance.now();
    const { result, transfer } = shard.handle(request);
    return { message: { id, result, ms: performance.now() - start }, transfer };
  } catch (err) {
    return { message: { id, error: (err as Error)?.name ?? 'Error' }, transfer: [] };
  }
}
