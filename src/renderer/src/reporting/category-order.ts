import type { EncounterRow } from './encounter-table';
import type { Measure } from './mosaic-charts';

/** Each column's categories, largest first by each measure. */
export type CategoryOrders = Partial<Record<keyof EncounterRow, Record<Measure, string[]>>>;

// Columns no chart draws as categories; mrn alone has a category per patient
const NOT_CATEGORIES = new Set<keyof EncounterRow>(['mrn', 'encounter_date', 'minutes', 'hours']);

interface Tally {
  encounters: number;
  hours: number;
  patients: Set<string>;
}

/**
 * Orders every column's categories by their size over all the loaded rows, so a row chart's bars
 * keep their places while other charts filter it, rather than re-sorting on every click.
 * A category with no patients is left out of the patients order, as the patient charts leave out
 * encounters without an MRN.
 */
export function categoryOrders(rows: EncounterRow[]): CategoryOrders {
  const tallies = new Map<keyof EncounterRow, Map<string, Tally>>();

  for (const row of rows) {
    for (const [column, value] of Object.entries(row) as [keyof EncounterRow, unknown][]) {
      if (NOT_CATEGORIES.has(column)) {
        continue;
      }

      let columnTallies = tallies.get(column);

      if (!columnTallies) {
        columnTallies = new Map();
        tallies.set(column, columnTallies);
      }

      for (const item of Array.isArray(value) ? value : [value]) {
        if (item === null) {
          continue;
        }

        const category = String(item);
        let tally = columnTallies.get(category);

        if (!tally) {
          tally = { encounters: 0, hours: 0, patients: new Set() };
          columnTallies.set(category, tally);
        }

        tally.encounters += 1;
        tally.hours += row.hours ?? 0;

        if (row.mrn !== null) {
          tally.patients.add(row.mrn);
        }
      }
    }
  }

  const largestFirst = (columnTallies: Map<string, Tally>, size: (tally: Tally) => number) =>
    [...columnTallies]
      .filter(([, tally]) => size(tally) > 0)
      .sort(([nameA, a], [nameB, b]) => size(b) - size(a) || nameA.localeCompare(nameB))
      .map(([category]) => category);

  return Object.fromEntries(
    [...tallies].map(([column, columnTallies]) => [
      column,
      {
        encounters: largestFirst(columnTallies, (tally) => tally.encounters),
        hours: largestFirst(columnTallies, (tally) => tally.hours),
        patients: largestFirst(columnTallies, (tally) => tally.patients.size),
      },
    ]),
  );
}
