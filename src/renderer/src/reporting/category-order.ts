import { ENCOUNTER_COLUMNS, ENCOUNTER_TABLE, type EncounterRow } from './encounter-table';
import type { Measure } from './mosaic-charts';

/** Each column's categories, largest first by each measure. */
export type CategoryOrders = Partial<Record<keyof EncounterRow, Record<Measure, string[]>>>;

// Columns no chart draws as categories; mrn alone has a category per patient
const NOT_CATEGORIES = new Set<string>(['mrn', 'encounter_date', 'minutes', 'hours']);

/** One category's size by each measure, as categoryTalliesSql returns it. */
export interface CategoryTally {
  column: string;
  category: string;
  encounters: number;
  hours: number;
  patients: number;
}

/**
 * SQL that sizes every category of every column of the encounters table. A list column counts
 * each of its values once per encounter's list.
 */
export function categoryTalliesSql(): string {
  return Object.entries(ENCOUNTER_COLUMNS)
    .filter(([column]) => !NOT_CATEGORIES.has(column))
    .map(([column, type]) => {
      const source = type.endsWith('[]')
        ? `(SELECT unnest(${column}) AS item, hours, mrn FROM ${ENCOUNTER_TABLE})`
        : `(SELECT ${column} AS item, hours, mrn FROM ${ENCOUNTER_TABLE})`;

      return (
        `SELECT '${column}' AS "column", item::VARCHAR AS category, ` +
        'count(*)::INTEGER AS encounters, sum(hours)::DOUBLE AS hours, ' +
        'count(DISTINCT mrn)::INTEGER AS patients ' +
        `FROM ${source} WHERE item IS NOT NULL GROUP BY item`
      );
    })
    .join('\nUNION ALL\n');
}

/**
 * Orders every column's categories by their size over all the loaded rows. A row chart draws its
 * bars longest first under the current filters, and this order breaks ties, so Reset always
 * returns the bars to the same places.
 * A category with no patients is left out of the patients order, as the patient charts leave out
 * encounters without an MRN.
 */
export function categoryOrders(tallies: CategoryTally[]): CategoryOrders {
  const byColumn = new Map<string, CategoryTally[]>();

  for (const tally of tallies) {
    const column = byColumn.get(tally.column);

    if (column) {
      column.push(tally);
    } else {
      byColumn.set(tally.column, [tally]);
    }
  }

  const largestFirst = (column: CategoryTally[], measure: Measure) =>
    column
      .filter((tally) => tally[measure] > 0)
      .sort((a, b) => b[measure] - a[measure] || a.category.localeCompare(b.category))
      .map((tally) => tally.category);

  return Object.fromEntries(
    [...byColumn].map(([column, columnTallies]) => [
      column,
      {
        encounters: largestFirst(columnTallies, 'encounters'),
        hours: largestFirst(columnTallies, 'hours'),
        patients: largestFirst(columnTallies, 'patients'),
      },
    ]),
  );
}
