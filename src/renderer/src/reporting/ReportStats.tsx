import { count, literal, Query, sql, sum } from '@uwdata/vgplot';
import { ENCOUNTER_TABLE, LEP_PATIENT, TRANSPLANT_PATIENT } from './encounter-table';
import { format } from 'd3';
import { makeClient, type MosaicClient } from '@uwdata/mosaic-core';
import { reportCoordinator } from './duckdb';
import { Statistic } from 'semantic-ui-react';
import { useEffect, useState } from 'react';
import type { ReportFilters } from './mosaic-charts';

const formatNumber = format(',.1~f');

export interface Totals {
  encounters: number;
  /** Encounters with an MRN; only these count toward per-patient and per-encounter time. */
  patientEncounters: number;
  patientMinutes: number;
  patients: number;
  interventionTechniques: number;
  interventions: number;
  minutes: number;
  /** Days with at least one encounter. */
  encounterDays: number;
  transplantPatients: number;
  /** Limited English proficiency patients. */
  lepPatients: number;
}

/** The query behind the report's totals, filtered by every chart's selection. */
export function totalsQuery(filter: unknown): Query {
  return Query.from(ENCOUNTER_TABLE)
    .select({
      encounters: count(),
      patientEncounters: count('mrn'),
      patientMinutes: sql`coalesce(sum(minutes) FILTER (WHERE mrn IS NOT NULL), 0)`,
      patients: count('mrn').distinct(),
      interventionTechniques: sql`coalesce(${sum('intervention_technique_count')}, 0)`,
      interventions: sql`coalesce(${sum('intervention_count')}, 0)`,
      minutes: sql`coalesce(${sum('minutes')}, 0)`,
      encounterDays: count('encounter_date').distinct(),
      transplantPatients: sql`count(DISTINCT mrn) FILTER (WHERE transplant = ${literal(TRANSPLANT_PATIENT)})`,
      lepPatients: sql`count(DISTINCT mrn) FILTER (WHERE english_proficiency = ${literal(LEP_PATIENT)})`,
    })
    .where(filter as never);
}

function ratio(numerator: number, denominator: number) {
  return denominator ? numerator / denominator : 0;
}

export function useTotals(filters: ReportFilters): Totals | undefined {
  const [totals, setTotals] = useState<Totals>();

  useEffect(() => {
    let client: MosaicClient | undefined;
    let cancelled = false;

    reportCoordinator().then((coordinator) => {
      if (cancelled) {
        return;
      }

      client = makeClient({
        coordinator,
        selection: filters.crossfilter,
        query: (filter) => totalsQuery(filter),
        queryResult: (data) => {
          const row = (data as { toArray(): Record<string, unknown>[] }).toArray()[0];
          setTotals({
            encounters: Number(row.encounters),
            patientEncounters: Number(row.patientEncounters),
            patientMinutes: Number(row.patientMinutes),
            patients: Number(row.patients),
            interventionTechniques: Number(row.interventionTechniques),
            interventions: Number(row.interventions),
            minutes: Number(row.minutes),
            encounterDays: Number(row.encounterDays),
            transplantPatients: Number(row.transplantPatients),
            lepPatients: Number(row.lepPatients),
          });
        },
      });
    });

    return () => {
      cancelled = true;
      client?.destroy();
    };
  }, [filters]);

  return totals;
}

/** A total that filters the report to the encounters it counts when clicked. */
export interface FilterStat {
  label: string;
  total: keyof Totals;
  active: boolean;
  onToggle: () => void;
}

interface ReportStatsProps {
  totals?: Totals;
  /** Show the per-patient and intervention totals; Other encounters have neither. */
  patients: boolean;
}

function statsFor(totals: Totals, patients: boolean): [string, number][] {
  // whole hours, as the charts label them
  const hours = Math.round(totals.minutes / 60);

  if (!patients) {
    return [
      ['Total encounters', totals.encounters],
      ['Total hours', hours],
      ['Average minutes/encounter', ratio(totals.minutes, totals.encounters)],
      ['Average encounters/day', ratio(totals.encounters, totals.encounterDays)],
    ];
  }

  return [
    ['Total encounters', totals.encounters],
    ['Average encounters/day', ratio(totals.encounters, totals.encounterDays)],
    ['Total interventions', totals.interventions],
    ['Total hours', hours],
    ['Average minutes/encounter', ratio(totals.patientMinutes, totals.patientEncounters)],
    ['Average encounters/patient', ratio(totals.patientEncounters, totals.patients)],
    ['Average minutes/patient', ratio(totals.patientMinutes, totals.patients)],
    ['Unique Patients (MRNs)', totals.patients],
  ];
}

export function ReportStats({ totals, patients }: ReportStatsProps) {
  const stats = totals ? statsFor(totals, patients) : [];

  return (
    <Statistic.Group className="report-stats" size="small">
      {stats.map(([label, value]) => (
        <Statistic key={label}>
          <Statistic.Value>{formatNumber(value)}</Statistic.Value>
          {/* a narrow column can wrap "minutes/encounter" after the slash */}
          <Statistic.Label>{label.replace('/', '/\u200B')}</Statistic.Label>
        </Statistic>
      ))}
    </Statistic.Group>
  );
}

interface FilterStatsProps {
  totals?: Totals;
  filterStats: FilterStat[];
}

/** Totals that filter the report to what they count when clicked, side by side. */
export function FilterStats({ totals, filterStats }: FilterStatsProps) {
  return (
    <Statistic.Group className="report-stats filter-stats" size="small">
      {totals &&
        filterStats.map(({ label, total, active, onToggle }) => (
          <Statistic
            aria-pressed={active}
            as="button"
            className={active ? 'filter-stat active' : 'filter-stat'}
            key={label}
            onClick={onToggle}
            title={active ? `Show all patients again` : `Show only ${label.toLowerCase()}`}
            type="button"
          >
            <Statistic.Value>{formatNumber(totals[total])}</Statistic.Value>
            <Statistic.Label>{label}</Statistic.Label>
          </Statistic>
        ))}
    </Statistic.Group>
  );
}

export function formatTotal(value: number | undefined) {
  return value === undefined ? '' : formatNumber(value);
}
