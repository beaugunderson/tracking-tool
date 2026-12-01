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
