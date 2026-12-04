import { isValid as dfIsValid, format, parse } from 'date-fns';

export const FIRST_TRACKING_DATE = new Date(2018, 10, 1); // November 1, 2018
export const OLDEST_POSSIBLE_AGE = 117;

/** Expand two-digit year to four digits using current-year pivot (matching moment.parseTwoDigitYear). */
function expandTwoDigitYear(twoDigitYear: number): number {
  const currentYearSuffix = new Date().getFullYear() % 100;
  return twoDigitYear <= currentYearSuffix ? 2000 + twoDigitYear : 1900 + twoDigitYear;
}

// Patterns that match two-digit-year formats (M/D/YY or M-D-YY)
const RE_SLASH_YY = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/;
const RE_DASH_YY = /^(\d{1,2})-(\d{1,2})-(\d{2})$/;

const FOUR_DIGIT_FORMATS = ['MM/dd/yyyy', 'M/d/yyyy', 'MM-dd-yyyy', 'M-d-yyyy', 'yyyy-MM-dd'];

const REF_DATE = new Date(2000, 0, 1);

function tryParse(trimmed: string, fmt: string): Date | null {
  const parsed = parse(trimmed, fmt, REF_DATE);
  if (!dfIsValid(parsed)) return null;

  // Strict validation: re-format and re-parse to reject overflow (e.g., month 13)
  const reformatted = format(parsed, fmt);
  const reparsed = parse(reformatted, fmt, REF_DATE);
  if (parsed.getTime() !== reparsed.getTime()) return null;

  return parsed;
}

// parseDate's answers as times, by the current year and the text: reports parse each patient's
// date of birth once per encounter, and trying every format is slow
const parsedTimes = new Map<string, number | null>();

/**
 * Parse a date string trying multiple formats in order. Returns null for invalid input.
 * Two-digit year correction: years <= current year suffix → 2000s, else → 1900s.
 */
export function parseDate(date: string): Date | null {
  const key = `${new Date().getFullYear()}\u0000${date}`;
  let time = parsedTimes.get(key);
  if (time === undefined) {
    time = (fourDigitYearDate(date) ?? parseDateByFormats(date))?.getTime() ?? null;
    parsedTimes.set(key, time);
  }
  return time === null ? null : new Date(time);
}

const RE_MONTH_DAY_YEAR = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})$/;
const RE_YEAR_MONTH_DAY = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

/**
 * The date of an M/D/YYYY, M-D-YYYY or YYYY-M-D text whose month and day exist in its year,
 * which is what the formats read it as; undefined for anything else, which they decide.
 */
function fourDigitYearDate(date: string): Date | undefined {
  const trimmed = date ? date.trim() : '';
  let year: number;
  let month: number;
  let day: number;

  const monthDayYear = RE_MONTH_DAY_YEAR.exec(trimmed);
  if (monthDayYear) {
    [month, day, year] = [monthDayYear[1], monthDayYear[3], monthDayYear[4]].map(Number);
  } else {
    const yearMonthDay = RE_YEAR_MONTH_DAY.exec(trimmed);
    if (!yearMonthDay) return undefined;
    [year, month, day] = [yearMonthDay[1], yearMonthDay[2], yearMonthDay[3]].map(Number);
  }

  // years below 100 would read as 19xx in Date's constructor
  if (year < 1000) return undefined;
  const parsed = new Date(year, month - 1, day);
  return parsed.getMonth() === month - 1 && parsed.getDate() === day ? parsed : undefined;
}

/** Parses with each format in turn: the dates `parseDate` reads. */
export function parseDateByFormats(date: string): Date | null {
  const trimmed = date ? date.trim() : '';
  if (!trimmed) return null;

  // Check for two-digit year patterns first, expand to four digits, then parse
  const slashMatch = trimmed.match(RE_SLASH_YY);
  if (slashMatch) {
    const expanded = `${slashMatch[1]}/${slashMatch[2]}/${expandTwoDigitYear(parseInt(slashMatch[3], 10))}`;
    return tryParse(expanded, 'M/d/yyyy');
  }

  const dashMatch = trimmed.match(RE_DASH_YY);
  if (dashMatch) {
    const expanded = `${dashMatch[1]}-${dashMatch[2]}-${expandTwoDigitYear(parseInt(dashMatch[3], 10))}`;
    return tryParse(expanded, 'M-d-yyyy');
  }

  // Try four-digit-year formats
  for (const fmt of FOUR_DIGIT_FORMATS) {
    const result = tryParse(trimmed, fmt);
    if (result) return result;
  }

  return null;
}

/** Format a Date as 'yyyy-MM-dd' (database storage format). */
export function formatDatabase(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

/** Format a Date as 'MM/dd/yyyy' (display format). */
export function formatDisplay(date: Date): string {
  return format(date, 'MM/dd/yyyy');
}

/** A date's local calendar fields: month counts from 0, as Date's does. */
export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

export const calendarDate = (date: Date): CalendarDate => ({
  year: date.getFullYear(),
  month: date.getMonth(),
  day: date.getDate(),
});

function isBefore(a: CalendarDate, b: CalendarDate) {
  if (a.year !== b.year) return a.year < b.year;
  if (a.month !== b.month) return a.month < b.month;
  return a.day < b.day;
}

/**
 * Whole years from the date of birth to the encounter, negative when the encounter comes first,
 * as date-fns' differenceInYears counts them. Takes calendar fields so reports can read each
 * distinct date's fields once instead of once per encounter.
 */
export function ageInCalendarYears(encounterDate: CalendarDate, dateOfBirth: CalendarDate) {
  const negative = isBefore(encounterDate, dateOfBirth);
  const later = negative ? dateOfBirth : encounterDate;
  const earlier = negative ? encounterDate : dateOfBirth;

  let years = later.year - earlier.year;
  // the last year isn't full until the earlier date's month and day come around again
  if (later.month < earlier.month || (later.month === earlier.month && later.day < earlier.day)) {
    years -= 1;
  }

  return negative ? -years : years;
}

/** Whole years from the date of birth to the encounter, as ageInCalendarYears counts them. */
export function ageInYears(encounterDate: Date, dateOfBirth: Date): number {
  return ageInCalendarYears(calendarDate(encounterDate), calendarDate(dateOfBirth));
}
