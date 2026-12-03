import { type RawEncounter, transformEncounter } from '../../../shared/transform';
import { reportEncounters } from './report-encounters';

function encounter(overrides: Partial<RawEncounter>) {
  return transformEncounter({
    _id: String(Math.random()),
    username: 'alice',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    timeSpent: '30',
    ...overrides,
  });
}

const NO_FILTERS = { dateFrom: '', dateTo: '', filterDocumentationTasks: false };

it('keeps encounters inside the date range, inclusive', () => {
  const encounters = [
    encounter({ encounterDate: '2026-10-31' }),
    encounter({ encounterDate: '2026-11-01' }),
    encounter({ encounterDate: '2026-11-30' }),
    encounter({ encounterDate: '2026-12-01' }),
  ];

  const result = reportEncounters(encounters, {
    ...NO_FILTERS,
    dateFrom: '2026-11-01',
    dateTo: '2026-11-30',
  });

  expect(result.map((e) => e.encounterDate)).toEqual(['2026-11-01', '2026-11-30']);
});

it("keeps only one user's encounters, ignoring case", () => {
  const encounters = [encounter({ username: 'Alice' }), encounter({ username: 'bob' })];

  expect(
    reportEncounters(encounters, { ...NO_FILTERS, onlyUsername: 'alice' }).map((e) => e.username),
  ).toEqual(['Alice']);
});

it("keeps one user's encounters under any of their usernames", () => {
  const encounters = [encounter({ username: 'carynstewart' }), encounter({ username: 'lindce2' })];

  expect(
    reportEncounters(encounters, { ...NO_FILTERS, onlyUsername: 'lindce2' }).map(
      (e) => e.username,
    ),
  ).toEqual(['carynstewart', 'lindce2']);
});

it("keeps only the listed social workers' encounters, under any of their usernames", () => {
  const encounters = [
    encounter({ username: 'khaxtt1' }),
    encounter({ username: 'Trang.Magahiz' }),
    encounter({ username: 'birdre1' }),
    encounter({ username: undefined }),
  ];

  expect(
    reportEncounters(encounters, { ...NO_FILTERS, onlySocialWorkers: ['Trang Magahiz'] }).map(
      (e) => e.username,
    ),
  ).toEqual(['khaxtt1', 'Trang.Magahiz']);
});

it('keeps only the listed encounter types', () => {
  const encounters = [
    encounter({}),
    encounter({ encounterType: 'staff' }),
    encounter({ encounterType: 'other', activity: 'x' }),
  ];
  const types = (encounterTypes: string[]) =>
    reportEncounters(encounters, { ...NO_FILTERS, encounterTypes }).map((e) => e.encounterType);

  expect(types(['other'])).toEqual(['other']);
  expect(types(['patient', 'community', 'staff'])).toEqual(['patient', 'staff']);
});

it('drops documentation-only encounters and Documentation from the rest', () => {
  const encounters = [
    encounter({ documentation: true }),
    encounter({ documentation: true, careCoordination: true }),
  ];

  const result = reportEncounters(encounters, { ...NO_FILTERS, filterDocumentationTasks: true });

  expect(result.map((e) => e.interventions)).toEqual([['Care Coordination']]);
  expect(result[0].numberOfInterventions).toBe(1);
});
