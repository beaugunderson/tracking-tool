import { encounterDatabase, startDatabase } from './duckdb-node';
import { warmUpRows, warmUpSql } from './warm-up';

beforeAll(startDatabase);

test('the warm-up runs the report queries over its rows and drops every table it made', async () => {
  const rows = warmUpRows(100);
  const db = await encounterDatabase(rows);

  for (const sql of warmUpSql()) {
    db.query(sql);
  }

  expect(db.query('SELECT table_name FROM duckdb_tables()')).toEqual([]);
});

test('the warm-up rows hold a value in every column', () => {
  const [row] = warmUpRows(1);

  expect(Object.values(row).filter((value) => value === null)).toEqual([]);
});
