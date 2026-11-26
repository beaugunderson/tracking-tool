import { count, Query, sql, sum } from '@uwdata/vgplot';
import { ENCOUNTER_TABLE } from './encounter-table';
import { format } from 'd3';
import { makeClient, type MosaicClient } from '@uwdata/mosaic-core';
import { reportCoordinator } from './duckdb';
import { type SemanticWIDTHS, Statistic } from 'semantic-ui-react';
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
}

/** The query behind the report's totals, filtered by every chart's selection. */
export function totalsQuery(filter: unknown) {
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

interface ReportStatsProps {
  totals?: Totals;
  /** Show the per-patient and intervention totals; Other encounters have neither. */
  patients: boolean;
}

function statsFor(totals: Totals, patients: boolean): [string, number][] {
  if (!patients) {
    return [
      ['Total encounters', totals.encounters],
      ['Total hours', totals.minutes / 60],
      ['Average minutes/encounter', ratio(totals.minutes, totals.encounters)],
      ['Average encounters/day', ratio(totals.encounters, totals.encounterDays)],
    ];
  }

  return [
    ['Total encounters', totals.encounters],
    ['Average encounters/day', ratio(totals.encounters, totals.encounterDays)],
    ['Total interventions', totals.interventions],
    ['Total hours', totals.minutes / 60],
    ['Average minutes/encounter', ratio(totals.patientMinutes, totals.patientEncounters)],
    ['Average encounters/patient', ratio(totals.patientEncounters, totals.patients)],
    ['Average minutes/patient', ratio(totals.patientMinutes, totals.patients)],
    ['Unique Patients (MRNs)', totals.patients],
  ];
}

export function ReportStats({ totals, patients }: ReportStatsProps) {
  const stats = totals ? statsFor(totals, patients) : [];

  return (
    <Statistic.Group size="small" widths={(stats.length || 1) as SemanticWIDTHS}>
      {stats.map(([label, value]) => (
        <Statistic key={label}>
          <Statistic.Value>{formatNumber(value)}</Statistic.Value>
          <Statistic.Label>{label}</Statistic.Label>
        </Statistic>
      ))}
    </Statistic.Group>
  );
}

export function formatTotal(value: number | undefined) {
  return value === undefined ? '' : formatNumber(value);
}
