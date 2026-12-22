import { createAPIContext } from '@uwdata/vgplot';
import { encounterDatabase, startDatabase } from './duckdb-node';
import { encounterRow } from './encounter-table';
import { measure, percentLabels, rowChartMarginLeft, valueLabel } from './mosaic-charts';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';

beforeAll(startDatabase);

const vg = createAPIContext();

const OPTIONS = {
  mentalHealthInterventions: new Set<string>(),
  otherCategoryNames: {},
  socialWorkerName: (username: string) => username,
};

function row(id: string, overrides: Partial<RawEncounter>) {
  return encounterRow(
    transformEncounter({
      _id: id,
      username: 'alice',
      encounterDate: '2026-11-18',
      encounterType: 'patient',
      timeSpent: '30',
      ...overrides,
    }),
    OPTIONS,
  );
}

it('labels hour bars in whole hours while the bar keeps its tenths', async () => {
  const db = await encounterDatabase([
    row('1', { timeSpent: '45' }),
    row('2', { timeSpent: '50' }),
    row('3', { timeSpent: '60' }),
  ]);

  const [result] = db.query(
    `SELECT ${measure(vg, 'hours')} AS bar, ${valueLabel(vg, 'hours')} AS label FROM encounters`,
  );

  // 155 minutes
  expect(result).toEqual({ bar: 2.6, label: 3 });
});

it('widens a row chart margin for labels too wide for it', () => {
  expect(rowChartMarginLeft([3, 12.4, 999])).toBe(48);
  // "12,346"
  expect(rowChartMarginLeft([12345.6, 2])).toBe(64);
  // "390,000"
  expect(rowChartMarginLeft([390000n])).toBe(72);
});

it("writes each category's share of every bar after its name", () => {
  // DuckDB counts arrive as BigInts
  expect([...percentLabels(['Completed', 'Not completed'], [1n, 2n]).values()]).toEqual([
    'Completed (33%)',
    'Not completed (67%)',
  ]);
  expect([...percentLabels([], []).values()]).toEqual([]);
});

it('labels encounter bars with their count', async () => {
  const db = await encounterDatabase([row('1', {}), row('2', {})]);

  const [result] = db.query(`SELECT ${valueLabel(vg, 'encounters')} AS label FROM encounters`);

  expect(result).toEqual({ label: 2 });
});
