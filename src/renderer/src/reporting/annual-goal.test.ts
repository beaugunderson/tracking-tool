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

/** A day after 2026, when all of 2026's months have passed. */
const AFTER_2026 = new Date(2027, 0, 15);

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
    AFTER_2026,
  );

  expect(goal).toEqual({
    rows: [
      {
        socialWorker: 'Caryn Stewart',
        months: months({ 3: 1, 12: 1 }),
        total: 2,
        // March, when Caryn first tracked, through December
        average: 2 / 10,
        declined: 0,
      },
      {
        socialWorker: 'Rebekah Wyse',
        months: months({ 1: 1, 3: 1 }),
        total: 2,
        average: 2 / 12,
        declined: 0,
      },
    ],
    totals: { months: months({ 1: 1, 3: 2, 12: 1 }), total: 4, average: 4 / 12, declined: 0 },
  });
});

it('averages over the months from the first one each person ever tracked', () => {
  const { rows } = annualGoal(
    [
      // tracked since 2025, so every month of 2026 counts, the empty ones too
      encounter({ username: 'lindce2', encounterDate: '2025-06-01', encounterType: 'staff' }),
      encounter({ username: 'lindce2', encounterDate: '2026-05-01', otherAssessment: true }),
      // first tracked in October 2026, with an encounter that isn't a patient's
      encounter({ username: 'birdre1', encounterDate: '2026-10-20', encounterType: 'other' }),
      encounter({ username: 'birdre1', encounterDate: '2026-11-03', otherAssessment: true }),
    ],
    2026,
    AFTER_2026,
  );

  expect(rows.map(({ socialWorker, average }) => [socialWorker, average])).toEqual([
    ['Caryn Stewart', 1 / 12],
    ['Rebekah Wyse', 1 / 3],
  ]);
});

it('averages the current year over the months so far', () => {
  const { rows, totals } = annualGoal(
    [
      encounter({ encounterDate: '2026-01-05', otherAssessment: true }),
      encounter({ encounterDate: '2026-03-05', otherAssessment: true }),
    ],
    2026,
    // in April, so January through April
    new Date(2026, 3, 2),
  );

  expect(rows[0].average).toBe(2 / 4);
  expect(totals.average).toBe(2 / 4);
});

it("shows only one person's row when asked", () => {
  const { rows, totals } = annualGoal(
    [
      encounter({ username: 'lindce2', otherAssessment: true }),
      encounter({ username: 'birdre1', otherAssessment: true }),
      encounter({ username: 'birdre1', otherAssessment: true }),
    ],
    2026,
    AFTER_2026,
    'Rebekah Wyse',
  );

  expect(rows.map((row) => row.socialWorker)).toEqual(['Rebekah Wyse']);
  expect(totals.total).toBe(2);
});

it('counts an encounter as declined once, however many of its assessments were', () => {
  const { rows, totals } = annualGoal(
    [
      encounter({ phq: true, phqScore: 'n/a', gad: true, gadScore: '3' }),
      encounter({ phq: true, phqScore: 'N/A', gad: true, gadScore: 'n/a' }),
      encounter({ moca: true, mocaScore: 'n/a' }),
      encounter({ phq: true, phqScore: '4' }),
    ],
    2026,
    AFTER_2026,
  );

  expect(rows).toEqual([
    {
      socialWorker: 'Caryn Stewart',
      months: months({ 3: 4 }),
      total: 4,
      average: 4 / 10,
      declined: 3,
    },
  ]);
  expect(totals.declined).toBe(3);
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
