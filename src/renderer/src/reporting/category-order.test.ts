import { type BaseRow, encounterRow, type EncounterSelection } from './encounter-table';
import { categoryOrders, categoryTalliesSql, type CategoryTally } from './category-order';
import { encounterDatabase, startDatabase } from './duckdb-node';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';

beforeAll(startDatabase);

/** The orders of the rows' categories, sized in DuckDB as the report sizes them. */
async function ordersOf(rows: BaseRow[], selection?: EncounterSelection) {
  const db = await encounterDatabase(rows, selection);
  return categoryOrders(db.query(categoryTalliesSql()) as unknown as CategoryTally[]);
}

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

it('orders categories largest first by each measure', async () => {
  const orders = await ordersOf([
    // Ballard: 2 encounters, 1 hour, 1 patient
    row('1', { location: 'Ballard', mrn: '1001' }),
    row('2', { location: 'Ballard', mrn: '1001' }),
    // Edmonds: 1 encounter, 2 hours, 1 patient
    row('3', { location: 'Edmonds', mrn: '1002', timeSpent: '120' }),
    // Issaquah: 1 encounter, half an hour, no patient
    row('4', { location: 'Issaquah', mrn: '' }),
  ]);

  expect(orders.location).toEqual({
    encounters: ['Ballard', 'Edmonds', 'Issaquah'],
    hours: ['Edmonds', 'Ballard', 'Issaquah'],
    // ties go alphabetically; Issaquah has no patient to count
    patients: ['Ballard', 'Edmonds'],
  });
});

it('leaves out columns that are not categories', async () => {
  const orders = await ordersOf([row('1', { location: 'Ballard', mrn: '1001' })]);

  for (const column of ['mrn', 'encounter_date', 'minutes', 'hours'] as const) {
    expect(orders[column]).toBeUndefined();
  }
});

it("counts each value of a list column, once per encounter's list", async () => {
  const orders = await ordersOf([
    row('1', { food: true, transportation: true }),
    row('2', { transportation: true }),
  ]);

  expect(orders.interventions?.encounters).toEqual(['Transportation', 'Food']);
});

it('orders number categories as the charts name them', async () => {
  const orders = await ordersOf([
    row('1', { encounterDate: '2026-11-18' }),
    row('2', { encounterDate: '2026-11-18' }),
    row('3', { encounterDate: '2026-11-17' }),
  ]);

  expect(orders.weekday?.encounters).toEqual(['3', '2']);
});

it('orders the selected encounters, as the controls change them', async () => {
  const orders = await ordersOf(
    [
      row('1', { username: 'alice' }),
      row('2', { username: 'bob' }),
      row('3', { username: 'carol' }),
    ],
    {
      dateFrom: '',
      dateTo: '',
      filterDocumentationTasks: false,
      hideDocumentationAndCareCoordination: false,
      individualSocialWorker: 'alice',
    },
  );

  expect(orders.social_worker?.encounters).toEqual(['Everyone else', 'alice']);
});
