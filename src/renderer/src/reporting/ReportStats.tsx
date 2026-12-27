import { clausePoint, makeClient, type MosaicClient } from '@uwdata/mosaic-core';
import { count, literal, Query, sql, sum } from '@uwdata/vgplot';
import { ENCOUNTER_TABLE, LEP_PATIENT, TRANSPLANT_PATIENT } from './encounter-table';
import { format } from 'd3';
import { reportCoordinator } from './duckdb';
import { Statistic } from 'semantic-ui-react';
import { sumBy } from 'lodash';
import { useEffect, useRef, useState } from 'react';
import type { ReportFilters } from './mosaic-charts';

const formatTenths = format(',.1~f');
const formatWhole = format(',.0f');

/** One decimal under 100, where it matters; none from 100 up, or on a whole number. */
const formatNumber = (value: number) => (value < 100 ? formatTenths(value) : formatWhole(value));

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
  const hours = totals.minutes / 60;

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

interface FilterTileProps {
  label: string;
  value: number;
  active: boolean;
  onToggle: () => void;
  /** Says what a click does. */
  title: string;
}

/** A number that filters the report to what it counts when clicked. */
function FilterTile({ label, value, active, onToggle, title }: FilterTileProps) {
  return (
    <Statistic
      aria-pressed={active}
      as="button"
      className={active ? 'filter-stat active' : 'filter-stat'}
      onClick={onToggle}
      title={title}
      type="button"
    >
      <Statistic.Value>{formatNumber(value)}</Statistic.Value>
      <Statistic.Label>{label}</Statistic.Label>
    </Statistic>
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
          <FilterTile
            active={active}
            key={label}
            label={label}
            onToggle={onToggle}
            title={active ? 'Show all patients again' : `Show only ${label.toLowerCase()}`}
            value={totals[total]}
          />
        ))}
    </Statistic.Group>
  );
}

/** The query behind the encounter type tiles. */
export function typeCountsQuery(filter: unknown): Query {
  return Query.from(ENCOUNTER_TABLE)
    .select({ type: 'encounter_type', encounters: count() })
    .groupby('encounter_type')
    .where(filter as never);
}

/** A share of a total as a whole percentage, or "<1%" for a sliver. */
export function formatShare(value: number, total: number) {
  const percent = total ? (100 * value) / total : 0;

  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;
}

interface EncounterTypeStatsProps {
  filters: ReportFilters;
  /** The types to show, even at zero, as the encounter_type column names them. */
  types: string[];
}

/**
 * How many encounters of each type, and their share. Clicking a type filters the rest of the
 * report to it, but not these counts, so the other types stay readable.
 */
export function EncounterTypeStats({ filters, types }: EncounterTypeStatsProps) {
  const [counts, setCounts] = useState<Map<string, number>>();
  const [selected, setSelected] = useState<string>();
  const client = useRef<MosaicClient>();

  useEffect(() => {
    let cancelled = false;
    // new filters start with none on
    setSelected(undefined);

    reportCoordinator().then((coordinator) => {
      if (cancelled) {
        return;
      }

      client.current = makeClient({
        coordinator,
        selection: filters.crossfilter,
        query: (filter) => typeCountsQuery(filter),
        queryResult: (data) => {
          const rows = (data as { toArray(): Record<string, unknown>[] }).toArray();
          setCounts(new Map(rows.map((row) => [String(row.type), Number(row.encounters)])));
        },
      });
    });

    return () => {
      cancelled = true;
      client.current?.destroy();
      client.current = undefined;
    };
  }, [filters]);

  const toggle = (type: string) => {
    if (!client.current) {
      return;
    }

    const next = selected === type ? undefined : type;
    setSelected(next);
    filters.chart('encounter_type').update(
      clausePoint('encounter_type', next, {
        // the same for every click, so each replaces the last
        source: client.current,
        clients: new Set([client.current]),
      }),
    );
  };

  const total = sumBy(types, (type) => counts?.get(type) ?? 0);

  return (
    <Statistic.Group className="report-stats filter-stats type-stats" size="mini">
      {counts &&
        types.map((type) => {
          const value = counts.get(type) ?? 0;
          const active = selected === type;

          return (
            <FilterTile
              active={active}
              key={type}
              label={`${type} (${formatShare(value, total)})`}
              // eslint-disable-next-line react-perf/jsx-no-new-function-as-prop -- three tiles
              onToggle={() => toggle(type)}
              title={active ? 'Show all types again' : `Show only ${type} encounters`}
              value={value}
            />
          );
        })}
    </Statistic.Group>
  );
}

export function formatTotal(value: number | undefined) {
  return value === undefined ? '' : formatNumber(value);
}
