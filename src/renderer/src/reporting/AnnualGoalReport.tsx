import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { annualGoal, type GoalCounts, goalYears } from './annual-goal';
import { Dropdown, Table } from 'semantic-ui-react';
import { PageLoader } from '../components/PageLoader';
import { transform } from './load-encounters';
import type { ReportProgress, TransformedEncounter } from '../../../shared/transform';

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const formatAverage = (average: number | null) =>
  average === null
    ? ''
    : average.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function countCells(
  { months, total, average, declined }: GoalCounts,
  Cell: typeof Table.Cell | typeof Table.HeaderCell = Table.Cell,
) {
  return (
    <>
      {months.map((count, i) => (
        <Cell key={MONTHS[i]} textAlign="right">
          {count.toLocaleString()}
        </Cell>
      ))}
      <Cell textAlign="right">
        <strong>{total.toLocaleString()}</strong>
      </Cell>
      <Cell textAlign="right">{formatAverage(average)}</Cell>
      <Cell textAlign="right">{declined.toLocaleString()}</Cell>
    </>
  );
}

interface AnnualGoalReportProps {
  /** Shows only this social worker's row, for people who see only their own data. */
  onlySocialWorker?: string;
}

/** Patient encounters with assessments per social worker per month, one year at a time. */
export function AnnualGoalReport({ onlySocialWorker }: AnnualGoalReportProps) {
  const [currentYear] = useState(() => new Date().getFullYear());
  const [encounters, setEncounters] = useState<TransformedEncounter[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState<ReportProgress | null>(null);
  const [loadStartTime] = useState(() => Date.now());
  const [year, setYear] = useState(currentYear);

  useEffect(() => {
    transform(true, true, setLoadProgress)
      .then(setEncounters)
      .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, []);

  const yearOptions = useMemo(
    () =>
      goalYears(encounters ?? [], currentYear).map((value) => ({ text: String(value), value })),
    [encounters, currentYear],
  );

  const { rows, totals } = useMemo(
    () => annualGoal(encounters ?? [], year, new Date(), onlySocialWorker),
    [encounters, year, onlySocialWorker],
  );

  const handleYearChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: unknown }) => setYear(data.value as number),
    [],
  );

  if (!encounters) {
    return <PageLoader error={loadError} progress={loadProgress} startTime={loadStartTime} />;
  }

  return (
    <>
      <Dropdown onChange={handleYearChange} options={yearOptions} selection value={year} />

      <p>
        Patient encounters with a PHQ, GAD, MoCA, Suicide/Homicide or Other Assessment, whether or
        not the patient declined it. Average is per month, from the first month each social worker
        tracked anything through December, or through this month in the current year. Declined is
        how many of the Total&apos;s encounters had a PHQ, GAD or MoCA the patient declined.
      </p>

      <Table compact striped>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Social Worker</Table.HeaderCell>
            {MONTHS.map((month) => (
              <Table.HeaderCell key={month} textAlign="right">
                {month}
              </Table.HeaderCell>
            ))}
            <Table.HeaderCell textAlign="right">Total</Table.HeaderCell>
            <Table.HeaderCell textAlign="right">Average</Table.HeaderCell>
            <Table.HeaderCell textAlign="right">Declined</Table.HeaderCell>
          </Table.Row>
        </Table.Header>

        <Table.Body>
          {rows.map((row) => (
            <Table.Row key={row.socialWorker}>
              <Table.Cell>{row.socialWorker}</Table.Cell>
              {countCells(row)}
            </Table.Row>
          ))}
        </Table.Body>

        {/* one person's row is their total */}
        {onlySocialWorker === undefined && (
          <Table.Footer>
            <Table.Row>
              <Table.HeaderCell>
                <strong>All social workers</strong>
              </Table.HeaderCell>
              {countCells(totals, Table.HeaderCell)}
            </Table.Row>
          </Table.Footer>
        )}
      </Table>
    </>
  );
}
