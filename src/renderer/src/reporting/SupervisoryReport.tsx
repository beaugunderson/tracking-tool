import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Dropdown, Table } from 'semantic-ui-react';
import { formatDisplay, parseDate } from '../../../shared/date-utils';
import {
  LAST_ENCOUNTER_ORDER,
  socialWorkerNames,
  type SupervisoryPatient,
  supervisoryPatients,
} from './supervisory-patients';
import { orderBy } from 'lodash';
import { PageLoader } from '../components/PageLoader';
import { transform } from './load-encounters';
import type { ReportProgress, TransformedEncounter } from '../../../shared/transform';

/** Everyone's patients together run to thousands of rows, so they're shown a page at a time. */
const PAGE_SIZE = 100;

function formatMinutes(minutes: number) {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatEncounterDate(date: string) {
  const parsed = parseDate(date);

  return parsed ? formatDisplay(parsed) : date;
}

/** The columns the table can be sorted by. */
type SortColumn = 'lastEncounterDate' | 'encounters' | 'minutes';
type Direction = 'ascending' | 'descending';

const DEFAULT_SORT = {
  column: 'lastEncounterDate' as SortColumn,
  direction: 'descending' as Direction,
};

/**
 * `patients` by `column`; ties keep their order, most recently seen first. Last Encounter breaks
 * same-day ties by when the encounters were entered, then by patient name.
 */
function sortPatients(
  patients: SupervisoryPatient[],
  { column, direction }: { column: SortColumn; direction: Direction },
) {
  const order = direction === 'ascending' ? 'asc' : 'desc';

  return column === 'lastEncounterDate'
    ? orderBy(patients, LAST_ENCOUNTER_ORDER, [order, order, 'asc'])
    : orderBy(patients, [column], [order]);
}

/** Patients by how recently they were seen, for everyone or for one social worker. */
export function SupervisoryReport() {
  const [encounters, setEncounters] = useState<TransformedEncounter[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState<ReportProgress | null>(null);
  const [loadStartTime] = useState(() => Date.now());
  const [socialWorker, setSocialWorker] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);

  useEffect(() => {
    transform(true, true, setLoadProgress)
      .then(setEncounters)
      .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, []);

  const options = useMemo(
    () => socialWorkerNames(encounters ?? []).map((name) => ({ text: name, value: name })),
    [encounters],
  );

  const [sort, setSort] = useState(DEFAULT_SORT);

  const patients = useMemo(
    () => sortPatients(supervisoryPatients(encounters ?? [], socialWorker || undefined), sort),
    [encounters, socialWorker, sort],
  );

  // a new column sorts largest or newest first; the same column again flips the order
  const sortBy = useCallback(
    (column: SortColumn) =>
      setSort((current) => ({
        column,
        direction:
          current.column === column && current.direction === 'descending'
            ? 'ascending'
            : 'descending',
      })),
    [],
  );
  const sortByLastEncounter = useCallback(() => sortBy('lastEncounterDate'), [sortBy]);
  const sortByEncounters = useCallback(() => sortBy('encounters'), [sortBy]);
  const sortByMinutes = useCallback(() => sortBy('minutes'), [sortBy]);
  const sorted = (column: SortColumn) => (sort.column === column ? sort.direction : undefined);

  const handleSocialWorkerChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: unknown }) => {
      setSocialWorker((data.value as string) || '');
      setShown(PAGE_SIZE);
    },
    [],
  );

  const handleShowMore = useCallback(() => setShown((count) => count + PAGE_SIZE), []);

  if (!encounters) {
    return <PageLoader error={loadError} progress={loadProgress} startTime={loadStartTime} />;
  }

  return (
    <>
      <Dropdown
        clearable
        onChange={handleSocialWorkerChange}
        options={options}
        placeholder="All social workers"
        search
        selectOnBlur={false}
        selection
        value={socialWorker}
      />

      <Table className="supervisory-table" sortable striped>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell onClick={sortByLastEncounter} sorted={sorted('lastEncounterDate')}>
              Last Encounter
            </Table.HeaderCell>
            <Table.HeaderCell>Patient Name</Table.HeaderCell>
            <Table.HeaderCell>Providence MRN</Table.HeaderCell>
            <Table.HeaderCell>Social Worker(s)</Table.HeaderCell>
            <Table.HeaderCell>Psychosocial Completed</Table.HeaderCell>
            <Table.HeaderCell
              onClick={sortByEncounters}
              sorted={sorted('encounters')}
              textAlign="right"
            >
              Encounters
            </Table.HeaderCell>
            <Table.HeaderCell onClick={sortByMinutes} sorted={sorted('minutes')} textAlign="right">
              Total Time
            </Table.HeaderCell>
          </Table.Row>
        </Table.Header>

        <Table.Body>
          {patients.slice(0, shown).map((patient) => (
            <Table.Row key={patient.key}>
              <Table.Cell>{formatEncounterDate(patient.lastEncounterDate)}</Table.Cell>
              <Table.Cell>{patient.patientName}</Table.Cell>
              <Table.Cell>{patient.providenceMrn}</Table.Cell>
              <Table.Cell>{patient.socialWorkers.join(', ')}</Table.Cell>
              <Table.Cell>
                {patient.psychosocialCompletedDates.map(formatEncounterDate).join(', ')}
              </Table.Cell>
              <Table.Cell textAlign="right">{patient.encounters}</Table.Cell>
              <Table.Cell textAlign="right">{formatMinutes(patient.minutes)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>

      <div className="report-footer">
        <p>
          Showing {Math.min(shown, patients.length).toLocaleString()} of{' '}
          {patients.length.toLocaleString()} patients
        </p>

        {shown < patients.length && <Button onClick={handleShowMore}>Show more</Button>}
      </div>
    </>
  );
}
