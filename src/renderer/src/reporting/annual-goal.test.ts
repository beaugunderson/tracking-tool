import { annualGoal, goalYears } from './annual-goal';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';

function encounter(overrides: Partial<RawEncounter>) {
  return transformEncounter({
    _id: String(Math.random()),
    username: 'lindce2',
    encounterDate: '2026-03-10',
    encounterType: 'patient',
    timeSpent: '30',
    ...overrides,
  });
}

/** Twelve months of zeros, apart from the given months (1 to 12). */
function months(counts: Record<number, number> = {}) {
  return Array.from({ length: 12 }, (_, i) => counts[i + 1] ?? 0);
}

it('counts each encounter with an assessment in the month it was done, and totals the rows and columns', () => {
  const goal = annualGoal(
    [
      encounter({ phq: true, phqScore: '12', gad: true, gadScore: '3' }),
      encounter({ encounterDate: '2026-12-31', suicidehomicide: true, otherAssessment: true }),
      encounter({ username: 'birdre1', encounterDate: '2026-01-01', otherAssessment: true }),
      encounter({ username: 'birdre1', moca: true, mocaScore: '28', food: true }),
      encounter({ username: 'birdre1', food: true }),
    ],
    2026,
  );

  expect(goal).toEqual({
    rows: [
      { socialWorker: 'Caryn Stewart', months: months({ 3: 1, 12: 1 }), total: 2, declined: 0 },
      { socialWorker: 'Rebekah Wyse', months: months({ 1: 1, 3: 1 }), total: 2, declined: 0 },
    ],
    totals: { months: months({ 1: 1, 3: 2, 12: 1 }), total: 4, declined: 0 },
  });
});

it('counts encounters whose assessments were declined, and the declined assessments separately', () => {
  const { rows, totals } = annualGoal(
    [
      encounter({ phq: true, phqScore: 'n/a', gad: true, gadScore: '3' }),
      encounter({ phq: true, phqScore: 'N/A', gad: true, gadScore: 'n/a' }),
      encounter({ moca: true, mocaScore: 'n/a' }),
    ],
    2026,
  );

  expect(rows).toEqual([
    { socialWorker: 'Caryn Stewart', months: months({ 3: 3 }), total: 3, declined: 4 },
  ]);
  expect(totals.declined).toBe(4);
});

it('counts patient encounters only', () => {
  const { totals } = annualGoal(
    [
      encounter({ encounterType: 'community', suicidehomicide: true }),
      encounter({ suicidehomicide: true }),
    ],
    2026,
  );

  expect(totals.total).toBe(1);
});

it('lists everyone with a patient or community encounter that year, even at zero', () => {
  const { rows } = annualGoal(
    [
      encounter({ username: 'lindce2' }),
      encounter({ username: 'birdre1', encounterType: 'community' }),
      encounter({ username: 'foxxva1', encounterType: 'staff' }),
      encounter({ username: 'kanedp2', encounterType: 'other' }),
      encounter({ username: 'mastsr1', encounterDate: '2025-12-31', otherAssessment: true }),
    ],
    2026,
  );

  expect(rows.map(({ socialWorker, total }) => [socialWorker, total])).toEqual([
    ['Caryn Stewart', 0],
    ['Rebekah Wyse', 0],
  ]);
});

it("adds up all of one person's usernames", () => {
  const { rows } = annualGoal(
    [
      encounter({ username: 'khaxtt1', otherAssessment: true }),
      encounter({ username: 'Trang.Magahiz', otherAssessment: true }),
    ],
    2026,
  );

  expect(rows).toMatchObject([{ socialWorker: 'Trang Magahiz', total: 2 }]);
});

it('offers the current year and every year with patient or community encounters, newest first', () => {
  expect(
    goalYears(
      [
        encounter({ encounterDate: '2024-05-01' }),
        encounter({ encounterDate: '2024-06-01' }),
        encounter({ encounterDate: '2022-05-01', encounterType: 'community' }),
        encounter({ encounterDate: '2019-05-01', encounterType: 'staff' }),
      ],
      2027,
    ),
  ).toEqual([2027, 2024, 2022]);
});
