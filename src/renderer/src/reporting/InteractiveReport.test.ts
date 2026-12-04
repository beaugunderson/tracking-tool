import { defaultDates } from './InteractiveReport';

it('defaults to the five years before the latest encounter', () => {
  expect(defaultDates({ first: '2015-03-02', last: '2026-11-18' })).toEqual({
    dateFrom: '2021-11-18',
    dateTo: '2026-11-18',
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
