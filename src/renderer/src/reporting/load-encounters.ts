import { reportedInterventions } from '../../../shared/report-fields';
import type { ReportProgress, TransformedEncounter } from '../../../shared/transform';

/** Which encounters a report loads. */
export interface Selection {
  /** Every type when omitted. */
  encounterTypes?: string[];
  /** Only the encounters the Intervention Report lists. */
  reportedInterventionsOnly?: boolean;
}

/**
 * Encounters loaded for reports, kept while the window is open: each report asks the main
 * process whether the data changed (its version covers every encounters file and the fixes
 * file) and reuses these when it hasn't. A load of every encounter serves any request with the
 * same MRN options. Frozen, since every report shares them.
 */
interface Loaded {
  mapMrns: boolean;
  fixMrns: boolean;
  selection: Selection;
  version: string;
  encounters: readonly TransformedEncounter[];
}

let loads: Loaded[] = [];

/** Forgets every load, for tests. */
export function forgetLoadedEncounters() {
  loads = [];
}

const sameTypes = (a?: string[], b?: string[]) =>
  a === b || (a !== undefined && b !== undefined && [...a].sort().join() === [...b].sort().join());

const sameSelection = (a: Selection, b: Selection) =>
  sameTypes(a.encounterTypes, b.encounterTypes) &&
  Boolean(a.reportedInterventionsOnly) === Boolean(b.reportedInterventionsOnly);

const everything = (selection: Selection) =>
  !selection.encounterTypes && !selection.reportedInterventionsOnly;

function usableLoad(mapMrns: boolean, fixMrns: boolean, selection: Selection) {
  const matching = loads.filter((load) => load.mapMrns === mapMrns && load.fixMrns === fixMrns);
  return (
    matching.find((load) => sameSelection(load.selection, selection)) ??
    matching.find((load) => everything(load.selection))
  );
}

function selected(load: Loaded, selection: Selection): TransformedEncounter[] {
  if (everything(selection) || sameSelection(load.selection, selection)) {
    return load.encounters as TransformedEncounter[];
  }
  const { encounterTypes, reportedInterventionsOnly } = selection;
  return Object.freeze(
    load.encounters.filter(
      (encounter) =>
        (!encounterTypes || encounterTypes.includes(encounter.encounterType)) &&
        (!reportedInterventionsOnly || reportedInterventions(encounter).length > 0),
    ),
  ) as TransformedEncounter[];
}

function remember(load: Loaded) {
  loads = loads.filter(
    (each) =>
      each.mapMrns !== load.mapMrns ||
      each.fixMrns !== load.fixMrns ||
      // a load of every encounter supersedes the others
      (!everything(load.selection) && !sameSelection(each.selection, load.selection)),
  );
  loads.push(load);
}

/**
 * Full reporting pipeline. The main process handles I/O (file reading,
 * migrations, fixes) and runs transformEncounters, returning JSON via IPC.
 * We parse and reconvert Date fields here (JSON transfer is much faster
 * than structured clone for large arrays).
 */
export async function transform(
  mapMrns = true,
  fixMrns = true,
  onProgress?: (progress: ReportProgress) => void,
  /** Every encounter when omitted. */
  selection: Selection = {},
): Promise<TransformedEncounter[]> {
  let cleanup: (() => void) | undefined;
  if (onProgress) {
    cleanup = window.trackingTool.onReportProgress(onProgress);
  }
  try {
    const usable = usableLoad(mapMrns, fixMrns, selection);

    const tIpc0 = performance.now();
    const { version, json } = await window.trackingTool.reportTransform({
      mapMrns,
      fixMrns,
      ...selection,
      knownVersion: usable?.version,
    });
    const tIpc1 = performance.now();

    if (usable && json === undefined) {
      window.trackingTool.logDebug(
        `load-encounters: unchanged, reused ${usable.encounters.length} encounters (check=${Math.round(tIpc1 - tIpc0)}ms)`,
      );
      return selected(usable, selection);
    }

    const encounters = JSON.parse(json ?? '[]') as TransformedEncounter[];
    const tParse = performance.now();

    // Reconvert date fields (JSON serialized them as ISO strings)
    for (const encounter of encounters) {
      encounter.parsedEncounterDate = new Date(encounter.parsedEncounterDate);
      if (encounter.parsedDateOfBirth) {
        encounter.parsedDateOfBirth = new Date(encounter.parsedDateOfBirth);
      }
      Object.freeze(encounter);
    }
    Object.freeze(encounters);
    const tDates = performance.now();

    remember({ mapMrns, fixMrns, selection, version, encounters });

    window.trackingTool.logDebug(
      `load-encounters: ipc=${Math.round(tIpc1 - tIpc0)}ms, JSON.parse=${Math.round(tParse - tIpc1)}ms (${((json?.length ?? 0) / 1024 / 1024).toFixed(1)}MB), dates+freeze=${Math.round(tDates - tParse)}ms (${encounters.length} encounters)`,
    );

    return encounters;
  } finally {
    cleanup?.();
  }
}
