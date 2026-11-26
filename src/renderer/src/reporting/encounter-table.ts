/**
 * Flattens transformed encounters into the rows of the DuckDB `encounters` table that the
 * interactive report queries. A value that does not belong in a chart (a weekend day, a
 * non-patient encounter's age, a missing MRN) is NULL, and each chart leaves NULLs out.
 */
import {
  EXCLUDE_NUMBER_VALUE,
  EXCLUDE_STRING_VALUE,
  type TransformedEncounter,
} from '../../../shared/transform';
import { format, getISODay } from 'date-fns';
import { isBoolean, isString } from 'lodash';
import { isInactive } from '../doctors';

export const ENCOUNTER_TABLE = 'encounters';

/** Every number-of-interventions count above this lands in one "10+" bucket. */
export const MAX_INTERVENTIONS_BUCKET = 10;

/** Time spent is binned into 10-minute buckets from 0 up to a final "100+" bucket. */
export const TIME_BIN_WIDTH = 10;
export const TIME_BIN_MAX = 100;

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
  current_provider: 'BOOLEAN',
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

  if (
    individualUsername !== undefined &&
    encounter.username?.toLowerCase() !== individualUsername
  ) {
    socialWorker = 'Everyone else';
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

  const doctor = present(encounter.doctorPrimary);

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
    doctor,
    current_provider: doctor === null ? null : !isInactive(doctor),
    age_bucket: isPatient ? ageBucket(encounter) : null,
    diagnosis_type: present(encounter.diagnosisType),
    stage: isPatient ? encounter.diagnosisStage || 'N/A' : null,
    transplant: yesNo(encounter.transplant, 'Transplant patient', 'Non-transplant patient'),
    english_proficiency: yesNo(encounter.limitedEnglishProficiency, 'LEP', 'Non-LEP'),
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

/** The encounters whose primary provider is current. */
export const CURRENT_PROVIDER_VIEW = `${ENCOUNTER_TABLE}_current_doctor`;

/** SQL that creates one chart view per column, plus CURRENT_PROVIDER_VIEW. */
export function createChartViewsSql(): string {
  return [
    ...Object.entries(ENCOUNTER_COLUMNS).map(([column, type]) => {
      const hasValue = type.endsWith('[]') ? `len(${column}) > 0` : `${column} IS NOT NULL`;
      return (
        `CREATE OR REPLACE VIEW ${chartView(column as keyof typeof ENCOUNTER_COLUMNS)} AS ` +
        `SELECT * FROM ${ENCOUNTER_TABLE} WHERE ${hasValue}`
      );
    }),
    `CREATE OR REPLACE VIEW ${CURRENT_PROVIDER_VIEW} AS ` +
      `SELECT * FROM ${ENCOUNTER_TABLE} WHERE current_provider`,
  ].join(';\n');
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
