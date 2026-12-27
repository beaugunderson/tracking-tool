import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Dropdown, Icon, Table } from 'semantic-ui-react';
import {
  EXCLUDE_STRING_VALUE,
  type ReportProgress,
  type TransformedEncounter,
} from '../../../shared/transform';
import { formatDisplay } from '../../../shared/date-utils';
import { orderBy } from 'lodash';
import { PageLoader } from '../components/PageLoader';
import { reportedInterventions } from '../../../shared/report-fields';
import { socialWorkerNames } from './supervisory-patients';
import { transform } from './load-encounters';
import { usernameToName } from '../../../shared/usernames';

const PAGE_SIZE = 100;

type Direction = 'ascending' | 'descending';

const providenceMrn = (encounter: TransformedEncounter) =>
  encounter.providenceMrn === EXCLUDE_STRING_VALUE ? '' : (encounter.providenceMrn ?? '');

const socialWorkerOf = (encounter: TransformedEncounter) =>
  usernameToName(encounter.username ?? '');

/** Each column's title, and its text (or, for the date, the time) to sort by. */
const COLUMNS = {
  date: ['Date', (encounter) => encounter.parsedEncounterDate.getTime()],
  socialWorker: ['Social Worker', socialWorkerOf],
  providenceMrn: ['Providence MRN', providenceMrn],
  patientName: ['Patient Name', (encounter) => encounter.patientName],
  crises: ['Crises', (encounter) => reportedInterventions(encounter).join(', ')],
  location: ['Location', (encounter) => encounter.location],
  clinic: ['Clinic', (encounter) => encounter.clinic],
} satisfies Record<string, [string, (encounter: TransformedEncounter) => unknown]>;

type SortColumn = keyof typeof COLUMNS;

interface Sort {
  column: SortColumn;
  direction: Direction;
}

/** `encounters` by `column`, ignoring case and with blanks last; ties are newest first. */
function sortEncounters(encounters: TransformedEncounter[], { column, direction }: Sort) {
  const value = (encounter: TransformedEncounter) => {
    const sortBy = COLUMNS[column][1](encounter);
    return typeof sortBy === 'string' ? sortBy.trim().toLowerCase() : sortBy;
  };
  const isBlank = (encounter: TransformedEncounter) => !value(encounter);

  return orderBy(
    encounters,
    [isBlank, value, 'parsedEncounterDate'],
    ['asc', direction === 'ascending' ? 'asc' : 'desc', 'desc'],
  );
}

interface SortableHeaderProps {
  column: SortColumn;
  sort: Sort;
  onSort: (column: SortColumn) => void;
}

function SortableHeader({ column, sort, onSort }: SortableHeaderProps) {
  const handleClick = useCallback(() => onSort(column), [column, onSort]);

  return (
    <Table.HeaderCell
      onClick={handleClick}
      sorted={sort.column === column ? sort.direction : undefined}
    >
      {COLUMNS[column][0]}
    </Table.HeaderCell>
  );
}

/** Encounters with a reported intervention, for everyone or for one social worker. */
export function CrisisReport() {
  const [encounters, setEncounters] = useState<TransformedEncounter[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState<ReportProgress | null>(null);
  const [loadStartTime] = useState(() => Date.now());
  const [socialWorker, setSocialWorker] = useState('');
  const [sort, setSort] = useState<Sort>({ column: 'date', direction: 'descending' });
  const [shown, setShown] = useState(PAGE_SIZE);

  useEffect(() => {
    transform(true, true, setLoadProgress, { reportedInterventionsOnly: true })
      .then(setEncounters)
      .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, []);

  const options = useMemo(
    () => socialWorkerNames(encounters ?? []).map((name) => ({ text: name, value: name })),
    [encounters],
  );

  const listed = useMemo(
    () =>
      sortEncounters(
        (encounters ?? []).filter(
          (encounter) => !socialWorker || socialWorkerOf(encounter) === socialWorker,
        ),
        sort,
      ),
    [encounters, socialWorker, sort],
  );

  // a new column sorts A to Z, or newest first; the same column again flips the order
  const handleSort = useCallback(
    (column: SortColumn) =>
      setSort((current) => {
        if (current.column === column) {
          return {
            column,
            direction: current.direction === 'ascending' ? 'descending' : 'ascending',
          };
        }

        return { column, direction: column === 'date' ? 'descending' : 'ascending' };
      }),
    [],
  );

  const handleSocialWorkerChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: unknown }) => {
      setSocialWorker((data.value as string) || '');
      setShown(PAGE_SIZE);
    },
    [],
  );

  const handleShowMore = useCallback(() => setShown((count) => count + PAGE_SIZE), []);

  const handleCopyClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    window.trackingTool.writeClipboard(e.currentTarget.dataset.text!);
  }, []);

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

      <Table sortable>
        <Table.Header>
          <Table.Row>
            {(Object.keys(COLUMNS) as SortColumn[]).map((column) => (
              <SortableHeader column={column} key={column} onSort={handleSort} sort={sort} />
            ))}
          </Table.Row>
        </Table.Header>

        <Table.Body>
          {listed.slice(0, shown).map((encounter) => (
            <Table.Row key={`${encounter.username}|${encounter._id}`}>
              <Table.Cell>{formatDisplay(encounter.parsedEncounterDate)}</Table.Cell>
              <Table.Cell>{socialWorkerOf(encounter)}</Table.Cell>
              <Table.Cell>
                <button
                  className="button-link"
                  data-text={encounter.providenceMrn}
                  onClick={handleCopyClick}
                  type="button"
                >
                  {providenceMrn(encounter)} <Icon name="copy" />
                </button>
              </Table.Cell>
              <Table.Cell>{encounter.patientName}</Table.Cell>
              <Table.Cell>{reportedInterventions(encounter).join(', ')}</Table.Cell>
              <Table.Cell>{encounter.location}</Table.Cell>
              <Table.Cell>{encounter.clinic}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>

      <div className="report-footer">
        <p>
          Showing {Math.min(shown, listed.length).toLocaleString()} of{' '}
          {listed.length.toLocaleString()} encounters
        </p>

        {shown < listed.length && <Button onClick={handleShowMore}>Show more</Button>}
      </div>
    </>
  );
}
