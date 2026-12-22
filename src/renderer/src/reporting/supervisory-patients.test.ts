import { type RawEncounter, transformEncounter } from '../../../shared/transform';
import { socialWorkerNames, supervisoryPatients } from './supervisory-patients';

const PAT = { patientName: 'Example, Pat', providenceMrn: '60000000001' };
const SAM = { patientName: 'Sample, Sam', providenceMrn: '60000000002' };

function encounter(overrides: Partial<RawEncounter>) {
  return transformEncounter({
    _id: String(Math.random()),
    username: 'lindce2',
    dateOfBirth: '1960-05-04',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    timeSpent: '30',
    ...PAT,
    ...overrides,
  });
}

it('totals each patient, most recent first, and names them as their latest encounter does', () => {
  const patients = supervisoryPatients([
    encounter({ encounterDate: '2026-11-18', timeSpent: '45', patientName: 'Example, Patricia' }),
    encounter({ encounterDate: '2019-01-02', timeSpent: '30' }),
    encounter({ ...SAM, encounterDate: '2026-11-20', timeSpent: '10' }),
  ]);

  expect(
    patients.map(({ patientName, lastEncounterDate, encounters, minutes }) => ({
      patientName,
      lastEncounterDate,
      encounters,
      minutes,
    })),
  ).toEqual([
    {
      patientName: 'Sample, Sam',
      lastEncounterDate: '2026-11-20',
      encounters: 1,
      minutes: 10,
    },
    {
      patientName: 'Example, Patricia',
      lastEncounterDate: '2026-11-18',
      encounters: 2,
      minutes: 75,
    },
  ]);
});

it("counts only the chosen social worker's encounters, under any of their usernames", () => {
  const encounters = [
    encounter({ username: 'khaxtt1', encounterDate: '2020-01-01' }),
    encounter({ username: 'trang.magahiz', encounterDate: '2026-01-01' }),
    encounter({ username: 'lindce2', encounterDate: '2026-11-01' }),
    encounter({ ...SAM, username: 'lindce2' }),
  ];

  expect(supervisoryPatients(encounters, 'Trang Magahiz')).toMatchObject([
    {
      patientName: 'Example, Pat',
      lastEncounterDate: '2026-01-01',
      encounters: 2,
      minutes: 60,
    },
  ]);
  expect(supervisoryPatients(encounters)).toMatchObject([
    { patientName: 'Sample, Sam', encounters: 1 },
    { patientName: 'Example, Pat', encounters: 3 },
  ]);
});

it('lists everyone who saw the patient, most recent first, even when filtered to one of them', () => {
  const encounters = [
    encounter({ username: 'birdre1', encounterDate: '2026-01-01' }),
    encounter({ username: 'lindce2', encounterDate: '2026-03-01' }),
    encounter({ username: 'khaxtt1', encounterDate: '2026-02-01' }),
    encounter({ username: 'carynstewart', encounterDate: '2025-12-01' }),
  ];
  const expected = ['Caryn Stewart', 'Trang Magahiz', 'Rebekah Wyse'];

  expect(supervisoryPatients(encounters)[0].socialWorkers).toEqual(expected);
  expect(supervisoryPatients(encounters, 'Rebekah Wyse')[0].socialWorkers).toEqual(expected);
});

it("gives every psychosocial completion date from any of the patient's encounters, newest first", () => {
  const encounters = [
    encounter({ psychosocialCompleted: true, psychosocialCompletedDate: '3/4/2025' }),
    encounter({ psychosocialCompleted: true, psychosocialCompletedDate: '01/02/2026' }),
    // the same date, carried forward to a later encounter
    encounter({ psychosocialCompleted: true, psychosocialCompletedDate: '2026-01-02' }),
    encounter({ username: 'birdre1', psychosocialCompleted: false }),
    encounter({ ...SAM }),
  ];

  expect(
    supervisoryPatients(encounters, 'Rebekah Wyse').map((patient) => [
      patient.patientName,
      patient.psychosocialCompletedDates,
    ]),
  ).toEqual([['Example, Pat', ['2026-01-02', '2025-03-04']]]);
  expect(
    supervisoryPatients(encounters).map((patient) => patient.psychosocialCompletedDates),
  ).toEqual(expect.arrayContaining([[], ['2026-01-02', '2025-03-04']]));
});

it('orders patients last seen on the same day by when those encounters were entered', () => {
  const day = (hour: number) => ({ $$date: Date.UTC(2026, 10, 18, hour) });
  const patients = supervisoryPatients([
    encounter({ patientName: 'Able, Ann', providenceMrn: '60000000003', createdAt: day(9) }),
    encounter({ patientName: 'Cole, Cy', providenceMrn: '60000000004', createdAt: day(15) }),
    encounter({ patientName: 'Bell, Bo', providenceMrn: '60000000005', createdAt: day(11) }),
    // no entry time: after those that have one, by name
    encounter({ patientName: 'Dale, Di', providenceMrn: '60000000006' }),
    encounter({ patientName: 'Abbot, Al', providenceMrn: '60000000007' }),
  ]);

  expect(patients.map((patient) => patient.patientName)).toEqual([
    'Cole, Cy',
    'Bell, Bo',
    'Able, Ann',
    'Abbot, Al',
    'Dale, Di',
  ]);
});

it('counts only patient encounters', () => {
  expect(
    supervisoryPatients([
      encounter({ encounterType: 'community' }),
      encounter({ encounterType: 'staff' }),
      encounter({ encounterType: 'other' }),
    ]),
  ).toEqual([]);
});

it('keeps patients without an MRN apart by name and date of birth', () => {
  const noMrn = { mrn: '', providenceMrn: '' };
  const patients = supervisoryPatients([
    encounter({ ...noMrn, patientName: 'Example, Pat' }),
    encounter({ ...noMrn, patientName: 'example, pat ' }),
    encounter({ ...noMrn, patientName: 'Example, Pat', dateOfBirth: '1971-01-01' }),
    encounter({ ...noMrn, patientName: 'Sample, Sam' }),
  ]);

  expect(patients.map((patient) => patient.encounters).sort()).toEqual([1, 1, 2]);
});

it('lists each social worker with patient encounters once, by name', () => {
  expect(
    socialWorkerNames([
      encounter({ username: 'trang.magahiz' }),
      encounter({ username: 'khaxtt1' }),
      encounter({ username: 'lindce2' }),
      encounter({ username: 'birdre1', encounterType: 'staff' }),
    ]),
  ).toEqual(['Caryn Stewart', 'Trang Magahiz']);
});
