/**
 * Flattens transformed encounters into the rows of the DuckDB `encounters` table that the
 * interactive report queries. A value that does not belong in a chart (a weekend day, a
 * non-patient encounter's age, a missing MRN) is NULL, and each chart leaves NULLs out.
 */
import { DOCTORS } from '../doctors';
import {
  EXCLUDE_NUMBER_VALUE,
  EXCLUDE_STRING_VALUE,
  type TransformedEncounter,
} from '../../../shared/transform';
import { format, getISODay } from 'date-fns';
import { isBoolean, isString } from 'lodash';
import type { Coordinator } from '@uwdata/mosaic-core';

export const ENCOUNTER_TABLE = 'encounters';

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

/** DuckDB column types, in table order. */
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
} as const;

type SqlValue<T extends string> = T extends `${string}[]`
  ? string[]
  : T extends 'INTEGER' | 'DOUBLE'
    ? number | null
    : T extends 'BOOLEAN'
      ? boolean | null
      : string | null;

export type EncounterRow = {
  [K in keyof typeof ENCOUNTER_COLUMNS]: SqlValue<(typeof ENCOUNTER_COLUMNS)[K]>;
};

export interface EncounterRowOptions {
  /** Intervention names counted as mental health intervention techniques. */
  mentalHealthInterventions: ReadonlySet<string>;
  /** Maps an Other encounter's activity field name to its display name. */
  otherCategoryNames: Readonly<Record<string, string>>;
  /** Display name for a username. */
  socialWorkerName: (username: string) => string;
  /** When set, every social worker other than this username is grouped as "Everyone else". */
  individualUsername?: string;
  /** Drops Documentation and Care Coordination from the interventions column. */
  hideDocumentationAndCareCoordination?: boolean;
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

export function encounterRow(
  encounter: TransformedEncounter,
  options: EncounterRowOptions,
): EncounterRow {
  const { mentalHealthInterventions, otherCategoryNames, socialWorkerName, individualUsername } =
    options;

  const isPatient = encounter.encounterType === 'patient';
  const weekday = getISODay(encounter.parsedEncounterDate);

  let socialWorker = socialWorkerName(encounter.username ?? '');

  // by name, since one person can have two usernames
  if (individualUsername !== undefined && socialWorker !== socialWorkerName(individualUsername)) {
    socialWorker = EVERYONE_ELSE;
  }

  let interventions = encounter.interventions.map((intervention) =>
    mentalHealthInterventions.has(intervention) ? INTERVENTION_TECHNIQUES : intervention,
  );

  if (options.hideDocumentationAndCareCoordination) {
    interventions = interventions.filter(
      (intervention) => !HIDDEN_INTERVENTIONS.includes(intervention),
    );
  }

  const interventionTechniques = encounter.interventions.filter((intervention) =>
    mentalHealthInterventions.has(intervention),
  );

  return {
    encounter_date: format(encounter.parsedEncounterDate, 'yyyy-MM-dd'),
    month: format(encounter.parsedEncounterDate, 'yyyy-MM'),
    weekday: weekday > 5 ? null : weekday,
    interventions_bucket: interventionsBucket(encounter.numberOfInterventions),
    time_bucket: timeBucket(encounter.parsedTimeSpent),
    minutes: encounter.parsedTimeSpent,
    hours: encounter.timeSpentHours,
    mrn: present(encounter.providenceOrSwedishMrn),
    encounter_type: encounter.formattedEncounterType,
    social_worker: socialWorker,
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
  };
}

/**
 * Name of the view over the encounters that have a value in `column`, which is what a chart of
 * that column draws. Its columns match the encounters table, so filters from other charts apply.
 */
export function chartView(column: keyof typeof ENCOUNTER_COLUMNS): string {
  return `${ENCOUNTER_TABLE}_${column}`;
}

/** The columns of the providers listed first, second and third on an encounter. */
export const PROVIDER_COLUMNS = ['doctor', 'doctor_secondary', 'doctor_tertiary'] as const;
export type ProviderColumn = (typeof PROVIDER_COLUMNS)[number];

/** The encounters whose provider in `column` is current. */
export function currentProviderView(column: ProviderColumn): string {
  return `${chartView(column)}_current`;
}

/** SQL that is true when the provider in `column` is current. */
function currentProviderCondition(column: ProviderColumn): string {
  const inactive = DOCTORS.filter((doctor) => doctor.inactive)
    .map((doctor) => `'${doctor.value.replaceAll("'", "''")}'`)
    .join(', ');

  return `${column} IS NOT NULL AND ${column} NOT IN (${inactive})`;
}

/**
 * A view's encounters that have an MRN. Charts counting patients draw from it, so encounters
 * with no patient form no bar rather than a bar of zero patients.
 */
export function patientView(view: string): string {
  return `${view}_patients`;
}

/**
 * SQL that creates one chart view per column, plus a currentProviderView per provider column,
 * each with its patientView.
 */
export function createChartViewsSql(): string {
  const views: [string, string][] = [
    ...Object.entries(ENCOUNTER_COLUMNS).map(([column, type]): [string, string] => [
      chartView(column as keyof typeof ENCOUNTER_COLUMNS),
      type.endsWith('[]') ? `len(${column}) > 0` : `${column} IS NOT NULL`,
    ]),
    ...PROVIDER_COLUMNS.map((column): [string, string] => [
      currentProviderView(column),
      currentProviderCondition(column),
    ]),
  ];

  return views
    .flatMap(([view, condition]) => [
      `CREATE OR REPLACE VIEW ${view} AS SELECT * FROM ${ENCOUNTER_TABLE} WHERE ${condition}`,
      `CREATE OR REPLACE VIEW ${patientView(view)} AS SELECT * FROM ${view} WHERE mrn IS NOT NULL`,
    ])
    .join(';\n');
}

/**
 * Replaces the encounters table and its chart views with the rows in the JSON file registered
 * at `path`, disconnecting every chart and emptying the coordinator's query cache.
 *
 * Mosaic answers a chart's filter from pre-aggregated tables it keeps in their own schema, named
 * by the chart's query rather than the data. The SQL is the same after a reload, so those tables
 * are dropped with the old rows; otherwise a filter on the new rows reads the old ones.
 */
export async function replaceEncounterTable(coordinator: Coordinator, path: string) {
  coordinator.clear();
  await coordinator.preaggregator.dropSchema();
  await coordinator.exec(createEncounterTableSql(path));
  await coordinator.exec(createChartViewsSql());
}

/**
 * SQL that creates the encounters table from a JSON array of rows registered at `path`.
 * Column types are spelled out so a column that happens to be all NULL still gets its type.
 */
export function createEncounterTableSql(path: string): string {
  const columns = Object.entries(ENCOUNTER_COLUMNS)
    .map(([name, type]) => `${name}: '${type}'`)
    .join(', ');

  return (
    `CREATE OR REPLACE TABLE ${ENCOUNTER_TABLE} AS ` +
    `SELECT * FROM read_json('${path}', format = 'array', columns = {${columns}})`
  );
}
