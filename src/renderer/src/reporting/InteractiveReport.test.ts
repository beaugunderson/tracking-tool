import { defaultDates } from './InteractiveReport';
import type { TransformedEncounter } from '../../../shared/transform';

function on(...dates: string[]) {
  return dates.map(
    (date) => ({ parsedEncounterDate: new Date(`${date}T12:00:00`) }) as TransformedEncounter,
  );
}

it('defaults to the five years before the latest encounter', () => {
  expect(defaultDates(on('2015-03-02', '2026-11-18', '2020-01-01'))).toEqual({
    dateFrom: '2021-11-18',
    dateTo: '2026-11-18',
  });
});

it('starts at the first encounter when there are fewer than five years of data', () => {
  expect(defaultDates(on('2024-06-01', '2026-11-18'))).toEqual({
    dateFrom: '2024-06-01',
    dateTo: '2026-11-18',
  });
});

it('leaves the dates empty without encounters', () => {
  expect(defaultDates([])).toEqual({ dateFrom: '', dateTo: '' });
});
