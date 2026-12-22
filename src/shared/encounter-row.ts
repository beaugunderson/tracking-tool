/**
 * Flattens transformed encounters into the rows of the DuckDB tables the interactive report
 * queries. A value that does not belong in a chart (a weekend day, a non-patient encounter's
 * age, a missing MRN) is NULL, and each chart leaves NULLs out.
 */
import {
  EXCLUDE_NUMBER_VALUE,
  EXCLUDE_STRING_VALUE,
  type TransformedEncounter,
} from './transform';
import { format, getISODay } from 'date-fns';
import { isBoolean, isString } from 'lodash';
import { parseDate } from './date-utils';

/** Every number-of-interventions count above this lands in one "10+" bucket. */
export const MAX_INTERVENTIONS_BUCKET = 10;

/** Time spent is binned into 10-minute buckets from 0 up to a final "100+" bucket. */
export const TIME_BIN_WIDTH = 10;
export const TIME_BIN_MAX = 100;

/** The `transplant` and `english_proficiency` values of the patients the report can filter to. */
export const TRANSPLANT_PATIENT = 'Transplant patient';
export const LEP_PATIENT = 'LEP';

/** The social worker every encounter but the individual's is grouped under in an individual view. */
export const EVERYONE_ELSE = 'Everyone else';

export const HIDDEN_INTERVENTIONS = ['Documentation', 'Care Coordination'];
export const INTERVENTION_TECHNIQUES = 'Intervention techniques';

/** DuckDB column types of the table the charts query, in table order. */
export const ENCOUNTER_COLUMNS = {
  encounter_date: 'DATE',
  month: 'VARCHAR',
  weekday: 'INTEGER',
  interventions_bucket: 'INTEGER',
  time_bucket: 'INTEGER',
  minutes: 'DOUBLE',
  hours: 'DOUBLE',
  mrn: 'VARCHAR',
  encounter_type: 'VARCHAR',
  social_worker: 'VARCHAR',
  location: 'VARCHAR',
  clinic: 'VARCHAR',
  doctor: 'VARCHAR',
  doctor_secondary: 'VARCHAR',
  doctor_tertiary: 'VARCHAR',
  age_bucket: 'VARCHAR',
  diagnosis_type: 'VARCHAR',
  stage: 'VARCHAR',
  transplant: 'VARCHAR',
  english_proficiency: 'VARCHAR',
  gad: 'VARCHAR',
  moca: 'VARCHAR',
  phq: 'VARCHAR',
  other_category: 'VARCHAR',
  tests: 'VARCHAR[]',
  interventions: 'VARCHAR[]',
  intervention_techniques: 'VARCHAR[]',
  intervention_technique_count: 'INTEGER',
  intervention_count: 'INTEGER',
  /**
   * The patient's psychosocial status over all of their encounters (selectEncountersSql); in the
   * base table, this encounter's own.
   */
  psychosocial: 'VARCHAR',
  /** PSYCHOSOCIAL_DAYS_ORDER bucket of the patient's days to completion (selectEncountersSql). */
  psychosocial_days: 'VARCHAR',
} as const;

/**
 * The base table every report selection is made from: the chart columns, plus what a selection
 * needs that the charts don't.
 */
export const BASE_COLUMNS = {
  ...ENCOUNTER_COLUMNS,
  documentation_only: 'BOOLEAN',
  psychosocial_date: 'DATE',
} as const;

export const PSYCHOSOCIAL_COMPLETED = 'Completed';
export const PSYCHOSOCIAL_NOT_COMPLETED = 'Not completed';

/** Patients first seen on or after this date get a days-to-completion bucket. */
export const PSYCHOSOCIAL_DAYS_SINCE = '2027-01-01';

/** Days from a patient's first encounter to their psychosocial date, as [label, up to days]. */
export const PSYCHOSOCIAL_DAYS_BUCKETS: [string, number][] = [
  ['Before first encounter', -1],
  ['Same day', 0],
  ['1-7 days', 7],
  ['8-14 days', 14],
  ['15-30 days', 30],
  ['31-60 days', 60],
  ['61-90 days', 90],
  ['Over 90 days', Infinity],
];

export const PSYCHOSOCIAL_DAYS_ORDER = PSYCHOSOCIAL_DAYS_BUCKETS.map(([label]) => label);

export type SqlType = (typeof BASE_COLUMNS)[keyof typeof BASE_COLUMNS];

type SqlValue<T extends string> = T extends `${string}[]`
  ? string[]
  : T extends 'INTEGER' | 'DOUBLE'
    ? number | null
    : T extends 'BOOLEAN'
      ? boolean
      : string | null;

export type EncounterRow = {
  [K in keyof typeof ENCOUNTER_COLUMNS]: SqlValue<(typeof ENCOUNTER_COLUMNS)[K]>;
};

export type BaseRow = {
  [K in keyof typeof BASE_COLUMNS]: SqlValue<(typeof BASE_COLUMNS)[K]>;
};

export interface EncounterRowOptions {
  /** Intervention names counted as mental health intervention techniques. */
  mentalHealthInterventions: ReadonlySet<string>;
  /** Maps an Other encounter's activity field name to its display name. */
  otherCategoryNames: Readonly<Record<string, string>>;
  /** Display name for a username. */
  socialWorkerName: (username: string) => string;
}

function present<T>(value: T | undefined | null, excluded: unknown = EXCLUDE_STRING_VALUE) {
  return value === undefined || value === null || value === '' || value === excluded
    ? null
    : value;
}

function interventionsBucket(count: number): number | null {
  // Per Caryn, encounters with no interventions are left out so the columns don't shift when
  // documentation is filtered.
  if (count === EXCLUDE_NUMBER_VALUE || count < 1) {
    return null;
  }

  return Math.min(count, MAX_INTERVENTIONS_BUCKET);
}

function timeBucket(minutes: number): number {
  if (minutes <= 0) {
    return 0;
  }

  if (minutes >= TIME_BIN_MAX) {
    return TIME_BIN_MAX - TIME_BIN_WIDTH;
  }

  return TIME_BIN_WIDTH * Math.floor(minutes / TIME_BIN_WIDTH);
}

function ageBucket(encounter: TransformedEncounter): string {
  return isString(encounter.ageBucket) ? encounter.ageBucket : 'Unknown';
}

function yesNo(value: unknown, yes: string, no: string): string | null {
  if (!isBoolean(value)) {
    return null;
  }

  return value ? yes : no;
}

interface DateParts {
  date: string;
  month: string;
  weekday: number | null;
}

// a few thousand distinct dates across every row
const dateParts = new Map<number, DateParts>();

function partsOf(date: Date): DateParts {
  let parts = dateParts.get(date.getTime());

  if (!parts) {
    const weekday = getISODay(date);
    parts = {
      date: format(date, 'yyyy-MM-dd'),
      month: format(date, 'yyyy-MM'),
      weekday: weekday > 5 ? null : weekday,
    };
    dateParts.set(date.getTime(), parts);
  }

  return parts;
}

/** A completed psychosocial's date, as 'yyyy-MM-dd'. */
function psychosocialDate(encounter: TransformedEncounter): string | null {
  if (encounter.psychosocialCompleted !== true || !isString(encounter.psychosocialCompletedDate)) {
    return null;
  }

  const parsed = parseDate(encounter.psychosocialCompletedDate);
  return parsed ? format(parsed, 'yyyy-MM-dd') : null;
}

export function encounterRow(
  encounter: TransformedEncounter,
  { mentalHealthInterventions, otherCategoryNames, socialWorkerName }: EncounterRowOptions,
): BaseRow {
  const isPatient = encounter.encounterType === 'patient';
  const { date, month, weekday } = partsOf(encounter.parsedEncounterDate);

  const interventions = encounter.interventions.map((intervention) =>
    mentalHealthInterventions.has(intervention) ? INTERVENTION_TECHNIQUES : intervention,
  );

  const interventionTechniques = encounter.interventions.filter((intervention) =>
    mentalHealthInterventions.has(intervention),
  );

  return {
    encounter_date: date,
    month,
    weekday,
    interventions_bucket: interventionsBucket(encounter.numberOfInterventions),
    time_bucket: timeBucket(encounter.parsedTimeSpent),
    minutes: encounter.parsedTimeSpent,
    hours: encounter.timeSpentHours,
    mrn: present(encounter.providenceOrSwedishMrn),
    encounter_type: encounter.formattedEncounterType,
    social_worker: socialWorkerName(encounter.username ?? ''),
    location: present(encounter.location),
    clinic: present(encounter.clinic),
    doctor: present(encounter.doctorPrimary),
    doctor_secondary: present(encounter.md?.[1]),
    doctor_tertiary: present(encounter.md?.[2]),
    age_bucket: isPatient ? ageBucket(encounter) : null,
    diagnosis_type: present(encounter.diagnosisType),
    stage: isPatient ? encounter.diagnosisStage || 'N/A' : null,
    transplant: yesNo(encounter.transplant, TRANSPLANT_PATIENT, 'Non-transplant patient'),
    english_proficiency: yesNo(encounter.limitedEnglishProficiency, LEP_PATIENT, 'Non-LEP'),
    gad: present(encounter.gadScoreLabel),
    moca: present(encounter.mocaScoreLabel),
    phq: present(encounter.phqScoreLabel),
    other_category: encounter.activity ? (otherCategoryNames[encounter.activity] ?? null) : null,
    tests: encounter.tests,
    interventions,
    intervention_techniques: interventionTechniques,
    intervention_technique_count: interventionTechniques.length,
    intervention_count: Math.max(encounter.numberOfInterventions, 0),
    psychosocial: isPatient
      ? yesNo(encounter.psychosocialCompleted, PSYCHOSOCIAL_COMPLETED, PSYCHOSOCIAL_NOT_COMPLETED)
      : null,
    psychosocial_days: null,
    documentation_only: Boolean(encounter.documentationOnly),
    psychosocial_date: psychosocialDate(encounter),
  };
}
