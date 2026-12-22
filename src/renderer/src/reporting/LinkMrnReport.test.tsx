import { act, fireEvent, render, screen } from '@testing-library/react';
import { constructPendingMatchGroups, fixesInEffect, LinkMrnReport } from './LinkMrnReport';
import { projectEncounter } from '../../../shared/report-fields';
import { transformEncounter } from '../../../shared/transform';
import { vi } from 'vitest';

/** The input of a Semantic checkbox or radio, which takes the clicks its label doesn't. */
const checkboxInput = (label: string) =>
  screen.getByText(label).closest('.checkbox')!.querySelector('input')!;

it("names each fix's patient in the Show Fixes view, hidden when results are obfuscated", async () => {
  const encounter = transformEncounter({
    _id: 'e1',
    username: 'alice',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    timeSpent: '30',
    patientName: 'Example, Pat',
    providenceMrn: '60000000001',
  });
  vi.mocked(window.trackingTool.reportTransform).mockResolvedValue({
    version: 'test',
    json: JSON.stringify([projectEncounter(encounter)]),
  });
  vi.mocked(window.trackingTool.fixesGetAll).mockResolvedValue([
    { _id: 'f1', uniqueId: 'alice-e1', createdAt: new Date(2026, 10, 19), providenceMrn: '6001' },
    { _id: 'f2', uniqueId: 'bob-gone', createdAt: new Date(2026, 10, 20), providenceMrn: '6002' },
  ]);

  await act(async () => {
    render(<LinkMrnReport />);
  });
  await act(async () => {
    fireEvent.click(checkboxInput('Show Fixes'));
  });

  const rowFor = (mrn: string) => screen.getByText(mrn).closest('tr')!;
  expect(screen.getByText('Patient Name')).toBeInTheDocument();
  expect(rowFor('6001')).toHaveTextContent('Example, Pat');

  await act(async () => {
    fireEvent.click(checkboxInput('Obfuscate results'));
  });

  expect(screen.queryByText('Example, Pat')).not.toBeInTheDocument();
});

it("shows the encounter's date of birth for a fix that records none", async () => {
  const encounter = transformEncounter({
    _id: 'e1',
    username: 'alice',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    timeSpent: '30',
    patientName: 'Example, Pat',
    dateOfBirth: '1960-05-04',
    providenceMrn: '60000000001',
  });
  vi.mocked(window.trackingTool.reportTransform).mockResolvedValue({
    version: 'test',
    json: JSON.stringify([projectEncounter(encounter)]),
  });
  vi.mocked(window.trackingTool.fixesGetAll).mockResolvedValue([
    // fixes made before fixes recorded dates of birth
    { _id: 'f1', uniqueId: 'alice-e1', createdAt: new Date(2019, 10, 19), providenceMrn: '6001' },
    {
      _id: 'f2',
      uniqueId: 'alice-e1',
      createdAt: new Date(2026, 10, 20),
      providenceMrn: '6002',
      dateOfBirth: '1960-06-07',
    },
  ]);

  await act(async () => {
    render(<LinkMrnReport />);
  });
  await act(async () => {
    fireEvent.click(checkboxInput('Show Fixes'));
  });

  const rowFor = (mrn: string) => screen.getByText(mrn).closest('tr')!;
  expect(rowFor('6001')).toHaveTextContent('05/04/1960');
  expect(rowFor('6002')).toHaveTextContent('06/07/1960');
});

it("marks each encounter's newest fix as the one in effect", () => {
  const fixes = [
    { _id: 'aaa', uniqueId: 'alice-e1', createdAt: new Date(2000) },
    { _id: 'zzz', uniqueId: 'alice-e1', createdAt: new Date(1000) },
    { _id: 'mmm', uniqueId: 'alice-e2', createdAt: new Date(1000) },
  ];

  expect(fixesInEffect(fixes)).toEqual(new Set(['aaa', 'mmm']));
});
import { EXCLUDE_STRING_VALUE, type TransformedEncounter } from '../../../shared/transform';

describe('constructPendingMatches', () => {
  it('should find different MRNs for the same patient', () => {
    const encounters = [
      {
        uniqueId: '1',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-1',
        providenceMrn: 'providence-1',
        patientName: 'J.R. Bob Dobbs',
      },

      {
        uniqueId: '2',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-1',
        providenceMrn: 'providence-1',
        patientName: 'Bob Dobbs',
      },

      {
        uniqueId: '3',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-1a',
        providenceMrn: 'providence-1',
        patientName: 'Bob Dobbs',
      },

      {
        uniqueId: '4',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-2',
        providenceMrn: 'providence-2',
        patientName: 'Jane J Doe',
      },

      {
        uniqueId: '5',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-2',
        providenceMrn: 'providence-2',
        patientName: 'Jane Doe',
      },

      {
        uniqueId: '6',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-2',
        providenceMrn: 'providence-2',
        patientName: 'Jane Doe',
      },

      {
        uniqueId: '7',
        formattedDateOfBirth: '01/01/2008',
        mrn: EXCLUDE_STRING_VALUE,
        providenceMrn: 'providence-3',
        patientName: 'Grumpy Bits',
      },

      {
        uniqueId: '8',
        formattedDateOfBirth: '01/01/2004',
        mrn: EXCLUDE_STRING_VALUE,
        providenceMrn: 'providence-4',
        patientName: 'Jon Jon',
      },

      {
        uniqueId: '9',
        formattedDateOfBirth: '01/01/2003',
        mrn: 'swedish-3',
        providenceMrn: EXCLUDE_STRING_VALUE,
        patientName: 'Jon Bits',
      },

      {
        uniqueId: '10',
        formattedDateOfBirth: '01/01/2000',
        mrn: 'swedish-4',
        providenceMrn: EXCLUDE_STRING_VALUE,
        patientName: 'Jim Grasslawn',
      },

      {
        uniqueId: '11',
        formattedDateOfBirth: '01/01/1998',
        mrn: 'swedish-5',
        providenceMrn: EXCLUDE_STRING_VALUE,
        patientName: 'Buck Challenger',
      },

      {
        uniqueId: '12',
        formattedDateOfBirth: '01/01/1998',
        mrn: 'swedish-5',
        providenceMrn: 'providence-5',
        patientName: 'Buck Challenger',
      },

      {
        uniqueId: '13',
        formattedDateOfBirth: '01/01/1998',
        mrn: EXCLUDE_STRING_VALUE,
        providenceMrn: 'providence-5',
        patientName: 'Buck Challenger',
      },
    ] as TransformedEncounter[];

    const pendingMatches = constructPendingMatchGroups(encounters);

    expect(pendingMatches).toEqual([
      {
        canonicalDateOfBirth: '01/01/2001',
        canonicalProvidenceMrn: 'providence-1',
        canonicalSwedishMrn: 'swedish-1',
        encounters: [
          {
            uniqueId: '2',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1',
            providenceMrn: 'providence-1',
            patientName: 'Bob Dobbs',
          },
          {
            uniqueId: '3',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1a',
            providenceMrn: 'providence-1',
            patientName: 'Bob Dobbs',
          },
        ],
        id: '2-3',
        type: 'same-patient-different-mrns',
      },
      {
        canonicalDateOfBirth: '01/01/2001',
        canonicalProvidenceMrn: 'providence-1',
        canonicalSwedishMrn: 'swedish-1',
        encounters: [
          {
            uniqueId: '1',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1',
            providenceMrn: 'providence-1',
            patientName: 'J.R. Bob Dobbs',
          },
          {
            uniqueId: '2',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1',
            providenceMrn: 'providence-1',
            patientName: 'Bob Dobbs',
          },
        ],
        id: '1-2',
        type: 'same-swedish-mrn-different-patients',
      },
      {
        canonicalDateOfBirth: '01/01/2001',
        canonicalProvidenceMrn: 'providence-1',
        canonicalSwedishMrn: 'swedish-1',
        encounters: [
          {
            uniqueId: '1',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1',
            providenceMrn: 'providence-1',
            patientName: 'J.R. Bob Dobbs',
          },
          {
            uniqueId: '2',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1',
            providenceMrn: 'providence-1',
            patientName: 'Bob Dobbs',
          },
          {
            uniqueId: '3',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1a',
            providenceMrn: 'providence-1',
            patientName: 'Bob Dobbs',
          },
        ],
        id: '1-2-3',
        type: 'same-providence-mrn-different-patients',
      },
    ]);
  });

  it('should find different patients for the same MRN', () => {
    const encounters = [
      // same `mrn`
      {
        uniqueId: '1',
        formattedDateOfBirth: '01/01/2001',
        mrn: 'swedish-1',
        providenceMrn: 'providence-1',
        patientName: 'Tobasco Jones',
      },

      {
        uniqueId: '2',
        formattedDateOfBirth: '01/01/1982',
        mrn: 'swedish-1',
        providenceMrn: 'providence-2',
        patientName: 'Reginald Glockenspiel',
      },

      // same `providenceMrn`
      {
        uniqueId: '3',
        formattedDateOfBirth: '01/01/1950',
        mrn: 'swedish-3',
        providenceMrn: 'providence-3',
        patientName: 'Optimus Prime',
      },

      {
        uniqueId: '4',
        formattedDateOfBirth: '01/01/1960',
        mrn: 'swedish-4',
        providenceMrn: 'providence-3',
        patientName: 'Jamberry Goose Egg',
      },

      // same `providenceMrn`, missing swedish `mrn`
      {
        uniqueId: '9',
        formattedDateOfBirth: '01/01/1930',
        providenceMrn: 'providence-8',
        patientName: 'George Jetson',
      },

      {
        uniqueId: '10',
        formattedDateOfBirth: '01/01/1940',
        providenceMrn: 'providence-8',
        patientName: 'Gibraltar Ham Rock',
      },

      // same `mrn` and `providenceMrn`
      {
        uniqueId: '5',
        formattedDateOfBirth: '01/01/1975',
        mrn: 'swedish-5',
        providenceMrn: 'providence-5',
        patientName: 'Joseph Joseph',
      },

      {
        uniqueId: '6',
        formattedDateOfBirth: '01/01/1985',
        mrn: 'swedish-5',
        providenceMrn: 'providence-5',
        patientName: 'Adam Aardvark',
      },

      // non-conflicting patients
      {
        uniqueId: '7',
        formattedDateOfBirth: '01/01/2000',
        mrn: 'swedish-6',
        providenceMrn: 'providence-6',
        patientName: 'Corduroy Jeans',
      },

      {
        uniqueId: '8',
        formattedDateOfBirth: '01/01/1960',
        mrn: 'swedish-7',
        providenceMrn: 'providence-7',
        patientName: 'Swimmy Fish',
      },
    ] as TransformedEncounter[];

    const pendingMatches = constructPendingMatchGroups(encounters);

    expect(pendingMatches).toEqual([
      // same `mrn`
      {
        canonicalDateOfBirth: '01/01/2001',
        canonicalProvidenceMrn: 'providence-1',
        canonicalSwedishMrn: 'swedish-1',
        encounters: [
          {
            uniqueId: '1',
            formattedDateOfBirth: '01/01/2001',
            mrn: 'swedish-1',
            providenceMrn: 'providence-1',
            patientName: 'Tobasco Jones',
          },

          {
            uniqueId: '2',
            formattedDateOfBirth: '01/01/1982',
            mrn: 'swedish-1',
            providenceMrn: 'providence-2',
            patientName: 'Reginald Glockenspiel',
          },
        ],
        id: '1-2',
        type: 'same-swedish-mrn-different-patients',
      },

      // same `mrn` and `providenceMrn`
      {
        canonicalDateOfBirth: '01/01/1975',
        canonicalProvidenceMrn: 'providence-5',
        canonicalSwedishMrn: 'swedish-5',
        encounters: [
          {
            uniqueId: '5',
            formattedDateOfBirth: '01/01/1975',
            mrn: 'swedish-5',
            providenceMrn: 'providence-5',
            patientName: 'Joseph Joseph',
          },

          {
            uniqueId: '6',
            formattedDateOfBirth: '01/01/1985',
            mrn: 'swedish-5',
            providenceMrn: 'providence-5',
            patientName: 'Adam Aardvark',
          },
        ],
        id: '5-6',
        type: 'same-providence-mrn-different-patients',
      },

      // same `providenceMrn`
      {
        canonicalDateOfBirth: '01/01/1950',
        canonicalProvidenceMrn: 'providence-3',
        canonicalSwedishMrn: 'swedish-3',
        encounters: [
          {
            uniqueId: '3',
            formattedDateOfBirth: '01/01/1950',
            mrn: 'swedish-3',
            providenceMrn: 'providence-3',
            patientName: 'Optimus Prime',
          },

          {
            uniqueId: '4',
            formattedDateOfBirth: '01/01/1960',
            mrn: 'swedish-4',
            providenceMrn: 'providence-3',
            patientName: 'Jamberry Goose Egg',
          },
        ],
        id: '3-4',
        type: 'same-providence-mrn-different-patients',
      },

      // same `providenceMrn`, missing swedish `mrn`
      {
        canonicalDateOfBirth: '01/01/1930',
        canonicalProvidenceMrn: 'providence-8',
        canonicalSwedishMrn: null,
        encounters: [
          {
            uniqueId: '9',
            formattedDateOfBirth: '01/01/1930',
            providenceMrn: 'providence-8',
            patientName: 'George Jetson',
          },

          {
            uniqueId: '10',
            formattedDateOfBirth: '01/01/1940',
            providenceMrn: 'providence-8',
            patientName: 'Gibraltar Ham Rock',
          },
        ],
        id: '9-10',
        type: 'same-providence-mrn-different-patients',
      },
    ]);
  });

  it('handles a patient with many encounters without comparing every pair of them', () => {
    // comparing each pair of these 50,000 takes far longer than a test is allowed
    const encounters = Array.from({ length: 50000 }, (_, i) => ({
      uniqueId: String(i),
      formattedDateOfBirth: '01/01/1950',
      mrn: 'swedish-1',
      providenceMrn: 'providence-1',
      patientName: 'Lovelace, Ada',
    })) as TransformedEncounter[];

    expect(constructPendingMatchGroups(encounters)).toEqual([]);
  });

  it('does not treat a missing MRN as an MRN that patients share', () => {
    // the transform writes EXCLUDE_STRING_VALUE where an encounter has no MRN of a kind
    const encounters = [
      {
        uniqueId: '1',
        formattedDateOfBirth: '01/01/1950',
        mrn: EXCLUDE_STRING_VALUE,
        providenceMrn: 'providence-1',
        patientName: 'Ada Lovelace',
      },
      {
        uniqueId: '2',
        formattedDateOfBirth: '02/02/1960',
        mrn: EXCLUDE_STRING_VALUE,
        providenceMrn: 'providence-1',
        patientName: 'Grace Hopper',
      },
      {
        uniqueId: '3',
        formattedDateOfBirth: '03/03/1970',
        mrn: 'swedish-3',
        providenceMrn: EXCLUDE_STRING_VALUE,
        patientName: 'Alan Turing',
      },
      {
        uniqueId: '4',
        formattedDateOfBirth: '04/04/1980',
        mrn: 'swedish-4',
        providenceMrn: EXCLUDE_STRING_VALUE,
        patientName: 'Edsger Dijkstra',
      },
    ] as TransformedEncounter[];

    const pendingMatches = constructPendingMatchGroups(encounters);

    expect(pendingMatches.map((group) => [group.id, group.type])).toEqual([
      ['1-2', 'same-providence-mrn-different-patients'],
    ]);
  });
});
