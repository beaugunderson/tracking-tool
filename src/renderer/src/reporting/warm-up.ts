/**
 * Made-up rows that exercise DuckDB the way the first report load does. DuckDB-WASM runs its
 * first large insert and grouping about twice as slowly as later ones, and it sits idle while the
 * main process reads the encounters, so the report runs these first.
 */
import {
  ALL_ENCOUNTERS,
  BASE_TABLE,
  ENCOUNTER_TABLE,
  selectEncountersSql,
} from './encounter-table';
import { BASE_COLUMNS, type BaseRow } from '../../../shared/encounter-row';
import { categoryTalliesSql } from './category-order';
import { encodeBaseRows } from '../../../shared/encounter-arrow';

const MEMORY_TABLE = 'warm_up_memory';

/** `count` rows with a value in every column, none of them patient data. */
export function warmUpRows(count: number): BaseRow[] {
  return Array.from({ length: count }, (_, i) => {
    const day = String((i % 28) + 1).padStart(2, '0');
    return Object.fromEntries(
      Object.entries(BASE_COLUMNS).map(([column, type]) => {
        switch (type) {
          case 'VARCHAR[]':
            return [column, [`item ${i % 30}`, `item ${(i + 7) % 30}`]];
          case 'INTEGER':
          case 'DOUBLE':
            return [column, i % 60];
          case 'DATE':
            return [column, `2024-01-${day}`];
          case 'BOOLEAN':
            return [column, i % 2 === 0];
          default:
            return [column, `${column} ${i % 20}`];
        }
      }),
    ) as BaseRow;
  });
}

/**
 * The warm-up rows as the Arrow stream the main process would send, for a new database: they go
 * in the base table, which `warmUpSql` drops.
 */
export function warmUpStream(): { table: string; bytes: Uint8Array } {
  return { table: BASE_TABLE, bytes: encodeBaseRows(warmUpRows(2000)) };
}

/**
 * After inserting the stream: runs the report's select and tallies over it, grows DuckDB's memory
 * to about what the encounters need, and drops every table it made.
 */
export function warmUpSql(): string[] {
  return [
    selectEncountersSql(ALL_ENCOUNTERS),
    categoryTalliesSql(),
    `CREATE TABLE ${MEMORY_TABLE} AS SELECT range AS a, 'item ' || (range % 50) AS b FROM range(5000000)`,
    `DROP TABLE ${MEMORY_TABLE}`,
    `DROP TABLE ${ENCOUNTER_TABLE}`,
    `DROP TABLE ${BASE_TABLE}`,
  ];
}
