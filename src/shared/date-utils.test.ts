import {
  ageInYears,
  formatDatabase,
  formatDisplay,
  parseDate,
  parseDateByFormats,
} from './date-utils';
import { differenceInYears, parse } from 'date-fns';

vi.mock('date-fns', async (importOriginal) => {
  const dateFns = await importOriginal<typeof import('date-fns')>();
  return { ...dateFns, parse: vi.fn(dateFns.parse) };
});

describe('parseDate', () => {
  it('reads M/D/YYYY and YYYY-M-D dates without trying date-fns formats', () => {
    vi.mocked(parse).mockClear();

    expect(formatDatabase(parseDate('3/9/1961')!)).toBe('1961-03-09');
    expect(formatDatabase(parseDate('03-09-1962')!)).toBe('1962-03-09');
    expect(formatDatabase(parseDate('1963-03-09')!)).toBe('1963-03-09');
    expect(parse).not.toHaveBeenCalled();
  });

  it('reads every four-digit-year date as trying each date-fns format does', () => {
    const years = [1000, 1899, 1900, 1904, 1999, 2000, 2024, 2025, 2026, 2099, 2100, 2999];
    const parts = (n: number) => [String(n), String(n).padStart(2, '0')];
    const texts: string[] = [];

    for (const year of years) {
      for (let month = 0; month <= 13; month += 1) {
        for (let day = 0; day <= 32; day += 1) {
          for (const m of parts(month)) {
            for (const d of parts(day)) {
              texts.push(`${m}/${d}/${year}`, `${m}-${d}-${year}`, `${year}-${m}-${d}`);
            }
          }
        }
      }
    }
    // every year's February 29th, leap or not
    for (let year = 1000; year <= 2999; year += 1) {
      texts.push(`2/29/${year}`, `${year}-02-29`);
    }

    const times = (parser: (text: string) => Date | null) =>
      texts.map((text) => `${text} ${parser(text)?.getTime() ?? null}`);
    expect(times(parseDate)).toEqual(times(parseDateByFormats));
  });

  it('gives each call its own Date, however often the same text is parsed', () => {
    const first = parseDate('01/15/2023')!;
    first.setFullYear(1999);

    expect(formatDatabase(parseDate('01/15/2023')!)).toBe('2023-01-15');
    expect(parseDate('01/15/2023')).not.toBe(parseDate('01/15/2023'));
  });

  it('expands a two-digit year against the year it is parsed in', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2040, 5, 1));
      expect(formatDatabase(parseDate('1/2/39')!)).toBe('2039-01-02');

      vi.setSystemTime(new Date(2038, 5, 1));
      expect(formatDatabase(parseDate('1/2/39')!)).toBe('1939-01-02');
    } finally {
      vi.useRealTimers();
    }
  });

  it('parses MM/DD/YYYY', () => {
    const d = parseDate('01/15/2023');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-15');
  });

  it('parses M/D/YYYY', () => {
    const d = parseDate('1/5/2023');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-05');
  });

  it('parses M/D/YY with two-digit year <= current year → 2000s', () => {
    const d = parseDate('1/1/18');
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2018);
  });

  it('parses M/D/YY with two-digit year > current year → 1900s', () => {
    const d = parseDate('1/1/99');
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(1999);
  });

  it('two-digit year boundary: current year suffix → 2000s', () => {
    const currentYearSuffix = new Date().getFullYear() - 2000;
    const d = parseDate(`1/1/${currentYearSuffix}`);
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2000 + currentYearSuffix);
  });

  it('two-digit year boundary: current year + 1 suffix → 1900s', () => {
    const nextYearSuffix = new Date().getFullYear() - 2000 + 1;
    const d = parseDate(`1/1/${nextYearSuffix}`);
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(1900 + nextYearSuffix);
  });

  it('parses MM-DD-YYYY', () => {
    const d = parseDate('01-15-2023');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-15');
  });

  it('parses M-D-YYYY', () => {
    const d = parseDate('1-5-2023');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-05');
  });

  it('parses M-D-YY', () => {
    const d = parseDate('1-5-23');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-05');
  });

  it('parses database format YYYY-MM-DD', () => {
    const d = parseDate('2023-01-15');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-15');
  });

  it('returns null for empty string', () => {
    expect(parseDate('')).toBeNull();
  });

  it('returns null for garbage input', () => {
    expect(parseDate('not a date')).toBeNull();
  });

  it('trims whitespace', () => {
    const d = parseDate('  01/15/2023  ');
    expect(d).not.toBeNull();
    expect(formatDatabase(d!)).toBe('2023-01-15');
  });
});

describe('formatDatabase', () => {
  it('formats as yyyy-MM-dd', () => {
    expect(formatDatabase(new Date(2023, 0, 15))).toBe('2023-01-15');
  });
});

describe('formatDisplay', () => {
  it('formats as MM/dd/yyyy', () => {
    expect(formatDisplay(new Date(2023, 0, 15))).toBe('01/15/2023');
  });
});

describe('ageInYears', () => {
  it('calculates age in whole years', () => {
    const encounter = new Date(2023, 5, 15);
    const dob = new Date(1980, 0, 1);
    expect(ageInYears(encounter, dob)).toBe(43);
  });

  it('returns age before birthday in the encounter year', () => {
    const encounter = new Date(2023, 5, 15);
    const dob = new Date(1980, 6, 1);
    expect(ageInYears(encounter, dob)).toBe(42);
  });

  it('returns age on birthday', () => {
    const encounter = new Date(2023, 5, 15);
    const dob = new Date(1980, 5, 15);
    expect(ageInYears(encounter, dob)).toBe(43);
  });

  it("matches date-fns' differenceInYears around birthdays, leap days and month ends", () => {
    const days = (year: number) =>
      Array.from({ length: 366 }, (_, i) => new Date(year, 0, 1 + i)).filter(
        (date) => date.getFullYear() === year,
      );
    // a leap year and a common year of birth dates, against encounters in both kinds of year,
    // including encounters before the birth date
    const births = [...days(1980), ...days(1981)];
    const encounters = [
      ...days(2023).filter((_, i) => i % 3 === 0),
      ...days(2024).filter((_, i) => i % 3 === 1),
      new Date(1979, 11, 31),
      new Date(1980, 1, 29),
    ];

    const mismatches: string[] = [];
    for (const dob of births) {
      for (const encounter of encounters) {
        const expected = differenceInYears(encounter, dob);
        const actual = ageInYears(encounter, dob);
        if (actual !== expected) {
          mismatches.push(`${formatDatabase(dob)} at ${formatDatabase(encounter)}: ${actual}`);
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});
