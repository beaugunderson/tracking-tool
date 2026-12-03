import { categoryOrders } from './category-order';
import { encounterRow } from './encounter-table';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';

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

it('orders categories largest first by each measure', () => {
  const orders = categoryOrders([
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

it('leaves out columns that are not categories', () => {
  const orders = categoryOrders([row('1', { location: 'Ballard', mrn: '1001' })]);

  for (const column of ['mrn', 'encounter_date', 'minutes', 'hours'] as const) {
    expect(orders[column]).toBeUndefined();
  }
});

it("counts each value of a list column, once per encounter's list", () => {
  const orders = categoryOrders([
    row('1', { food: true, transportation: true }),
    row('2', { transportation: true }),
  ]);

  expect(orders.interventions?.encounters).toEqual(['Transportation', 'Food']);
});
