import type { RawEncounter } from './transform';

/**
 * A text summary of where Other encounters' locations come from, to email from a site whose
 * data can't leave it: only counts, known location names, usernames, months and field names.
 * Any other text is reported by its length.
 */
export function describeOtherLocations({
  encounters,
  knownLocations,
  appVersion,
  generatedAt,
}: {
  encounters: RawEncounter[];
  knownLocations: readonly string[];
  appVersion: string;
  generatedAt: Date;
}): string {
  const others = encounters.filter((encounter) => encounter.encounterType === 'other');
  const known = new Set(knownLocations);

  const byLocation = new Map<string, number>();
  for (const encounter of others) {
    let label: string;
    if (!('location' in encounter) || encounter.location === undefined) {
      label = '(missing field)';
    } else if (encounter.location === '') {
      label = '(empty)';
    } else if (known.has(encounter.location)) {
      label = encounter.location;
    } else {
      label = otherText(String(encounter.location));
    }
    increment(byLocation, label);
  }

  const located = others.filter((encounter) => encounter.location);
  const bySocialWorker = new Map<string, number>();
  const byActivity = new Map<string, number>();
  const byEncounterMonth = new Map<string, number>();
  const byCreatedMonth = new Map<string, number>();
  const byField = new Map<string, number>();
  for (const encounter of located) {
    increment(bySocialWorker, identifier(encounter.username));
    increment(byActivity, identifier(encounter.activity));
    increment(byEncounterMonth, month(encounter.encounterDate));
    increment(byCreatedMonth, createdMonth(encounter.createdAt));
    for (const key of Object.keys(encounter)) {
      increment(byField, identifier(key));
    }
  }

  return [
    'Tracking Tool location diagnostics',
    `App version: ${appVersion}`,
    `Generated: ${isoDate(generatedAt)}`,
    'Holds counts, location names, usernames, months and field names only: no patient information.',
    '',
    `Encounters: ${encounters.length} (Other: ${others.length})`,
    '',
    'Other encounters by location:',
    ...lines(byLocation, 2, LOCATION_FIRST),
    '',
    `Other encounters with a location: ${located.length}`,
    '  by social worker:',
    ...lines(bySocialWorker, 4),
    '  by activity:',
    ...lines(byActivity, 4),
    '  by encounter month:',
    ...lines(byEncounterMonth, 4),
    '  by month created:',
    ...lines(byCreatedMonth, 4),
    '  fields present (how many of these encounters have each):',
    ...lines(byField, 4),
    '',
  ].join('\n');
}

const LOCATION_FIRST = ['(missing field)', '(empty)'];

function increment(counts: Map<string, number>, key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function lines(counts: Map<string, number>, indent: number, first: string[] = []) {
  const rank = (key: string) => (first.includes(key) ? first.indexOf(key) : first.length);
  return [...counts]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([key, count]) => `${' '.repeat(indent)}${key}: ${count}`);
}

const otherText = (text: string) => `(other text, ${text.length} characters)`;

/** A username, activity or field name, which the app writes as a single word. */
function identifier(value: unknown): string {
  if (value === undefined || value === null || value === '') return '(none)';
  const text = String(value);
  return /^[A-Za-z0-9_.$-]{1,60}$/.test(text) ? text : otherText(text);
}

function month(date: unknown): string {
  const match = typeof date === 'string' ? /^(\d{4}-\d{2})-\d{2}$/.exec(date) : null;
  return match ? match[1] : '(unrecognized)';
}

/** NeDB stores dates as {"$$date": ms}; a loaded document has a Date. */
function createdMonth(createdAt: unknown): string {
  let time: number | undefined;
  if (createdAt instanceof Date) time = createdAt.getTime();
  else if (createdAt && typeof createdAt === 'object' && '$$date' in createdAt) {
    time = Number((createdAt as { $$date: unknown }).$$date);
  }
  return time === undefined || Number.isNaN(time)
    ? '(none)'
    : new Date(time).toISOString().slice(0, 7);
}

const isoDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
