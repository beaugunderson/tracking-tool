import { encounterDatabase, startDatabase } from './duckdb-node';

beforeAll(startDatabase);
import { encounterRow } from './encounter-table';
import {
  formatShare,
  formatTotal,
  ReportStats,
  totalsQuery,
  typeCountsQuery,
} from './ReportStats';
import { render, screen } from '@testing-library/react';
import { transformEncounter } from '../../../shared/transform';

const OPTIONS = {
  mentalHealthInterventions: new Set(['ACT']),
  otherCategoryNames: {},
  socialWorkerName: (username: string) => username,
};

function encounter(id: string, overrides: Record<string, unknown>) {
  return encounterRow(
    transformEncounter({
      _id: id,
      username: 'alice',
      encounterDate: '2026-11-18',
      encounterType: 'patient',
      timeSpent: '30',
      ...overrides,
    }),
    OPTIONS,
  );
}

it('totals encounters, interventions, time and patients', async () => {
  const db = await encounterDatabase([
    encounter('1', { mrn: '1001', timeSpent: '30', act: true, documentation: true }),
    encounter('2', { mrn: '1001', timeSpent: '60', documentation: true }),
    encounter('3', { mrn: '', timeSpent: '15', careCoordination: true }),
    encounter('4', { encounterType: 'other', timeSpent: '120' }),
  ]);

  expect(db.query(totalsQuery([]).toString())).toEqual([
    {
      encounters: 4,
      // only encounters with an MRN count toward per-patient averages
      patientEncounters: 2,
      patientMinutes: 90,
      patients: 1,
      interventionTechniques: 1,
      interventions: 4,
      minutes: 225,
      encounterDays: 1,
      transplantPatients: 0,
      lepPatients: 0,
    },
  ]);
});

it('counts the days that had at least one encounter', async () => {
  const db = await encounterDatabase([
    encounter('1', { encounterDate: '2026-11-16' }),
    encounter('2', { encounterDate: '2026-11-16' }),
    encounter('3', { encounterDate: '2026-11-18' }),
  ]);

  expect(db.query(totalsQuery([]).toString())[0].encounterDays).toBe(2);
});

it('counts transplant and LEP patients once each', async () => {
  const db = await encounterDatabase([
    encounter('1', { mrn: '1001', transplant: true, limitedEnglishProficiency: true }),
    encounter('2', { mrn: '1001', transplant: true, limitedEnglishProficiency: true }),
    encounter('3', { mrn: '1002', transplant: true, limitedEnglishProficiency: false }),
    encounter('4', { mrn: '1003', transplant: false, limitedEnglishProficiency: true }),
  ]);

  const [totals] = db.query(totalsQuery([]).toString());
  expect([totals.transplantPatients, totals.lepPatients]).toEqual([2, 2]);
});

it('counts encounters by type', async () => {
  const db = await encounterDatabase([
    encounter('1', {}),
    encounter('2', {}),
    encounter('3', { encounterType: 'staff' }),
  ]);

  expect(db.query(`${typeCountsQuery([])} ORDER BY type`)).toEqual([
    { type: 'Patient', encounters: 2 },
    { type: 'Staff', encounters: 1 },
  ]);
});

it('writes a type too small for a whole percent as less than one', () => {
  expect([formatShare(94, 100), formatShare(3, 1000), formatShare(0, 0)]).toEqual([
    '94%',
    '<1%',
    '0%',
  ]);
});

it('gives numbers under 100 a decimal and larger ones none', () => {
  expect([12.34, 99.94, 99.96, 100.4, 1234.5, 57].map(formatTotal)).toEqual([
    '12.3',
    '99.9',
    '100',
    '100',
    '1,235',
    // a count has no decimal to show
    '57',
  ]);
});

it('shows total hours of 100 or more in whole hours', () => {
  render(
    <ReportStats
      patients={false}
      totals={{
        encounters: 3,
        patientEncounters: 0,
        patientMinutes: 0,
        patients: 0,
        interventionTechniques: 0,
        interventions: 0,
        // 760.3 hours
        minutes: 45618,
        encounterDays: 2,
        transplantPatients: 0,
        lepPatients: 0,
      }}
    />,
  );

  expect(screen.getByText('Total hours').previousSibling).toHaveTextContent(/^760$/);
});
