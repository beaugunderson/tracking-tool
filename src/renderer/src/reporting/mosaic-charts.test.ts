import { largestBarsFirst, wholeNumberTicks } from './mosaic-charts';

it('orders bars by their filtered size, ties in the overall order', () => {
  const overall = ['Ailish', 'Mark', 'Heather', 'Sylvia', 'Dora'];

  expect(largestBarsFirst(['Sylvia', 'Dora', 'Mark', 'Ailish'], [66, 2, 631, 2], overall)).toEqual(
    ['Mark', 'Sylvia', 'Ailish', 'Dora'],
  );
});

it('reads BigInt counts and leaves out categories the order does not know', () => {
  expect(largestBarsFirst(['Dora', 'Mark', 'nobody'], [3n, 1n, 9n], ['Mark', 'Dora'])).toEqual([
    'Dora',
    'Mark',
  ]);
});

// Plot calls the interval this way for an axis whose domain is [0, max]
function ticks(max: number, count = 5) {
  const interval = wholeNumberTicks(count);
  return interval.range(0, interval.offset(interval.floor(max)));
}

it('ticks only whole numbers on a small count axis', () => {
  expect(ticks(1)).toEqual([0, 1]);
  expect(ticks(3)).toEqual([0, 1, 2, 3]);
});

it('keeps the usual spacing on a large count axis', () => {
  expect(ticks(500)).toEqual([0, 100, 200, 300, 400, 500]);
  expect(ticks(4, 4)).toEqual([0, 1, 2, 3, 4]);
});
