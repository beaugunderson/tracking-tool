import { currentYearDates, defaultDates, interventionChartCategories } from './InteractiveReport';

it('covers the calendar year of today', () => {
  expect(currentYearDates(new Date(2027, 2, 14))).toEqual({
    dateFrom: '2027-01-01',
    dateTo: '2027-12-31',
  });
});

it('lists every current intervention for the interventions chart, techniques as one', () => {
  const categories = interventionChartCategories({
    filterDocumentationTasks: false,
    hideDocumentationAndCareCoordination: false,
  });

  expect(categories).toContain('Food');
  expect(categories).toContain('Documentation');
  expect(categories).toContain('Intervention techniques');
  // a mental health intervention is one of the techniques
  expect(categories).not.toContain('CBT');
  // retired
  expect(categories).not.toContain('Behavioral, Safety Plan');
  expect(new Set(categories).size).toBe(categories.length);
});

it('leaves the hidden interventions out of the interventions chart', () => {
  expect(
    interventionChartCategories({
      filterDocumentationTasks: true,
      hideDocumentationAndCareCoordination: false,
    }),
  ).not.toContain('Documentation');

  const hidden = interventionChartCategories({
    filterDocumentationTasks: false,
    hideDocumentationAndCareCoordination: true,
  });
  expect(hidden).not.toContain('Documentation');
  expect(hidden).not.toContain('Care Coordination');
});

it('defaults to five years before the latest encounter, from the first of that month', () => {
  expect(defaultDates({ first: '2015-03-02', last: '2026-12-26' })).toEqual({
    dateFrom: '2021-12-01',
    dateTo: '2026-12-26',
  });
});

it('starts at the first encounter when there are fewer than five years of data', () => {
  expect(defaultDates({ first: '2024-06-01', last: '2026-11-18' })).toEqual({
    dateFrom: '2024-06-01',
    dateTo: '2026-11-18',
  });
});

it('leaves the dates empty without encounters', () => {
  expect(defaultDates({ first: '', last: '' })).toEqual({ dateFrom: '', dateTo: '' });
});
