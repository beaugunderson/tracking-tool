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

function countCells(
  { months, total, declined }: GoalCounts,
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
      <Cell textAlign="right">{declined.toLocaleString()}</Cell>
    </>
  );
}

/** Patient encounters with assessments per social worker per month, one year at a time. */
export function AnnualGoalReport() {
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

  const { rows, totals } = useMemo(() => annualGoal(encounters ?? [], year), [encounters, year]);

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
        not the patient declined it. Declined counts the PHQs, GADs and MoCAs patients declined.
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

        <Table.Footer>
          <Table.Row>
            <Table.HeaderCell>
              <strong>All social workers</strong>
            </Table.HeaderCell>
            {countCells(totals, Table.HeaderCell)}
          </Table.Row>
        </Table.Footer>
      </Table>
    </>
  );
}
