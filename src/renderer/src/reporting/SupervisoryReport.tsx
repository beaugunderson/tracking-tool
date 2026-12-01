import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Dropdown, Table } from 'semantic-ui-react';
import { formatDisplay, parseDate } from '../../../shared/date-utils';
import { PageLoader } from '../components/PageLoader';
import { socialWorkerNames, supervisoryPatients } from './supervisory-patients';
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

  const patients = useMemo(
    () => supervisoryPatients(encounters ?? [], socialWorker || undefined),
    [encounters, socialWorker],
  );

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

      <Table>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Last Encounter</Table.HeaderCell>
            <Table.HeaderCell>Patient Name</Table.HeaderCell>
            <Table.HeaderCell>Providence MRN</Table.HeaderCell>
            <Table.HeaderCell>MRN</Table.HeaderCell>
            <Table.HeaderCell textAlign="right">Encounters</Table.HeaderCell>
            <Table.HeaderCell textAlign="right">Total Time</Table.HeaderCell>
          </Table.Row>
        </Table.Header>

        <Table.Body>
          {patients.slice(0, shown).map((patient) => (
            <Table.Row key={patient.key}>
              <Table.Cell>{formatEncounterDate(patient.lastEncounterDate)}</Table.Cell>
              <Table.Cell>{patient.patientName}</Table.Cell>
              <Table.Cell>{patient.providenceMrn}</Table.Cell>
              <Table.Cell>{patient.mrn}</Table.Cell>
              <Table.Cell textAlign="right">{patient.encounters}</Table.Cell>
              <Table.Cell textAlign="right">{formatMinutes(patient.minutes)}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>

      <p>
        Showing {Math.min(shown, patients.length).toLocaleString()} of{' '}
        {patients.length.toLocaleString()} patients
      </p>

      {shown < patients.length && <Button onClick={handleShowMore}>Show more</Button>}
    </>
  );
}
