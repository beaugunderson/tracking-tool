/**
 * The DuckDB tables the interactive report queries. Every loaded encounter's row goes into the
 * base table once; the controls above the charts then choose which of them, and how, make up the
 * `encounters` table and its chart views.
 */
import { DOCTORS } from '../doctors';
import {
  ENCOUNTER_COLUMNS,
  EVERYONE_ELSE,
  HIDDEN_INTERVENTIONS,
  MAX_INTERVENTIONS_BUCKET,
  PSYCHOSOCIAL_COMPLETED,
  PSYCHOSOCIAL_DAYS_BUCKETS,
  PSYCHOSOCIAL_DAYS_SINCE,
  PSYCHOSOCIAL_NOT_COMPLETED,
} from '../../../shared/encounter-row';
import type { Coordinator } from '@uwdata/mosaic-core';

export {
  type BaseRow,
  BASE_COLUMNS,
  ENCOUNTER_COLUMNS,
  type EncounterRow,
  encounterRow,
  type EncounterRowOptions,
  EVERYONE_ELSE,
  HIDDEN_INTERVENTIONS,
  INTERVENTION_TECHNIQUES,
  LEP_PATIENT,
  MAX_INTERVENTIONS_BUCKET,
  PSYCHOSOCIAL_COMPLETED,
  PSYCHOSOCIAL_DAYS_ORDER,
  PSYCHOSOCIAL_NOT_COMPLETED,
  TIME_BIN_MAX,
  TIME_BIN_WIDTH,
  TRANSPLANT_PATIENT,
} from '../../../shared/encounter-row';

export const ENCOUNTER_TABLE = 'encounters';

/** Every loaded encounter, before the report's controls choose among them. */
export const BASE_TABLE = 'encounter_base';

/** Which of the base table's encounters the charts show, and how, from the report's controls. */
export interface EncounterSelection {
  /** 'yyyy-MM-dd'; both must be set to filter by date. */
  dateFrom: string;
  dateTo: string;
  /** Drops documentation-only encounters, and Documentation from the rest. */
  filterDocumentationTasks: boolean;
  /** Drops Documentation and Care Coordination from the interventions column. */
  hideDocumentationAndCareCoordination: boolean;
  /** Keeps only this social worker's encounters, under any of their usernames. */
  onlySocialWorker?: string;
  /** Groups every social worker but this one as "Everyone else". */
  individualSocialWorker?: string;
  /** Keeps only encounters of these types, as the encounter_type column names them. */
  encounterTypes?: string[];
}

export const ALL_ENCOUNTERS: EncounterSelection = {
  dateFrom: '',
  dateTo: '',
  filterDocumentationTasks: false,
  hideDocumentationAndCareCoordination: false,
};

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

const quoteList = (values: readonly string[]) => `[${values.map(quote).join(', ')}]`;

/** SQL that is true for encounters of these types, as the encounter_type column names them. */
export function encounterTypesCondition(encounterTypes: readonly string[]): string {
  return `list_contains(${quoteList(encounterTypes)}, encounter_type)`;
}

/** SQL that replaces the encounters table with the base table's rows the selection keeps. */
export function selectEncountersSql({
  dateFrom,
  dateTo,
  filterDocumentationTasks,
  hideDocumentationAndCareCoordination,
  onlySocialWorker,
  individualSocialWorker,
  encounterTypes,
}: EncounterSelection): string {
  const conditions: string[] = [];
  const replacements: string[] = [];

  if (encounterTypes !== undefined) {
    conditions.push(encounterTypesCondition(encounterTypes));
  }

  if (dateFrom && dateTo) {
    conditions.push(`encounter_date BETWEEN ${quote(dateFrom)} AND ${quote(dateTo)}`);
  }

  if (onlySocialWorker !== undefined) {
    conditions.push(`social_worker = ${quote(onlySocialWorker)}`);
  }

  if (individualSocialWorker !== undefined) {
    const name = quote(individualSocialWorker);
    replacements.push(
      `CASE WHEN social_worker = ${name} THEN social_worker ELSE ${quote(EVERYONE_ELSE)} END ` +
        'AS social_worker',
    );
  }

  const hidden = [
    ...(filterDocumentationTasks ? ['Documentation'] : []),
    ...(hideDocumentationAndCareCoordination ? HIDDEN_INTERVENTIONS : []),
  ];

  if (hidden.length > 0) {
    replacements.push(
      `list_filter(interventions, lambda i: NOT list_contains(${quoteList(hidden)}, i)) ` +
        'AS interventions',
    );
  }

  if (filterDocumentationTasks) {
    conditions.push('NOT documentation_only');

    // the counts leave out Documentation, which Care Coordination's hiding does not change
    const count = "len(list_filter(interventions, lambda i: i <> 'Documentation'))";
    replacements.push(
      `${count}::INTEGER AS intervention_count`,
      `CASE WHEN ${count} < 1 THEN NULL ELSE least(${count}, ${MAX_INTERVENTIONS_BUCKET}) END` +
        '::INTEGER AS interventions_bucket',
    );
  }

  replacements.push(
    'patient_psychosocial AS psychosocial',
    'patient_psychosocial_days AS psychosocial_days',
  );

  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';

  return (
    `CREATE OR REPLACE TABLE ${ENCOUNTER_TABLE} AS ` +
    'SELECT * EXCLUDE (documentation_only, psychosocial_date, patient_psychosocial, ' +
    `patient_psychosocial_days) REPLACE (${replacements.join(', ')}) ` +
    `FROM (${patientPsychosocialSql()})${where}`
  );
}

/**
 * The base table with each encounter's patient's psychosocial status and days-to-completion
 * bucket, from all of the patient's encounters before the selection narrows them: a patient
 * completed on a later encounter is completed on the earlier ones too. A patient with several
 * psychosocial dates counts the days to the one closest to their first encounter; of two equally
 * close, the later.
 */
function patientPsychosocialSql(): string {
  const buckets = PSYCHOSOCIAL_DAYS_BUCKETS.map(([label, upTo]) =>
    Number.isFinite(upTo)
      ? `WHEN closest_days <= ${upTo} THEN ${quote(label)}`
      : `ELSE ${quote(label)}`,
  ).join(' ');

  const patients =
    'SELECT mrn, min(encounter_date) AS first_seen, ' +
    `CASE WHEN bool_or(psychosocial = ${quote(PSYCHOSOCIAL_COMPLETED)}) ` +
    `THEN ${quote(PSYCHOSOCIAL_COMPLETED)} ` +
    `WHEN count(psychosocial) > 0 THEN ${quote(PSYCHOSOCIAL_NOT_COMPLETED)} ` +
    'END AS patient_psychosocial ' +
    `FROM ${BASE_TABLE} WHERE mrn IS NOT NULL GROUP BY mrn`;

  // each psychosocial date, in days after the patient's first encounter
  const days =
    "SELECT mrn, date_diff('day', first_seen, psychosocial_date) AS days " +
    `FROM ${BASE_TABLE} JOIN patients USING (mrn) WHERE psychosocial_date IS NOT NULL`;

  const closest =
    'SELECT mrn, arg_min(days, 2 * abs(days) + (days < 0)::INTEGER) AS closest_days ' +
    `FROM (${days}) GROUP BY mrn`;

  // joining per-patient rows is over twice as fast as the two window passes this would take
  return (
    `WITH patients AS (${patients}), closest AS (${closest}) ` +
    `SELECT ${BASE_TABLE}.*, patient_psychosocial, ` +
    `CASE WHEN closest_days IS NULL OR first_seen < ${quote(PSYCHOSOCIAL_DAYS_SINCE)} THEN NULL ` +
    `${buckets} END AS patient_psychosocial_days ` +
    `FROM ${BASE_TABLE} LEFT JOIN patients USING (mrn) LEFT JOIN closest USING (mrn)`
  );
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
    .map((doctor) => quote(doctor.value))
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
 * Replaces the encounters table and its chart views with the base table's rows the selection
 * keeps, disconnecting every chart and emptying the coordinator's query cache.
 *
 * Mosaic answers a chart's filter from pre-aggregated tables it keeps in their own schema, named
 * by the chart's query rather than the data. The SQL is the same after a reload, so those tables
 * are dropped with the old rows; otherwise a filter on the new rows reads the old ones.
 */
export async function replaceEncounterTable(
  coordinator: Coordinator,
  selection: EncounterSelection,
) {
  coordinator.clear();
  await coordinator.preaggregator.dropSchema();
  await coordinator.exec(selectEncountersSql(selection));
  await coordinator.exec(createChartViewsSql());
}
