import { type RawEncounter, transformEncounter } from '../../../shared/transform';
import { sameDayRepeats } from './repeat-encounters';

function encounter(overrides: Partial<RawEncounter>) {
  return transformEncounter({
    _id: String(Math.random()),
    username: 'lindce2',
    dateOfBirth: '1960-05-04',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    timeSpent: '30',
    patientName: 'Example, Pat',
    providenceMrn: '60000000001',
    ...overrides,
  });
}

it('finds a social worker logging one patient three or more times in a day', () => {
  const repeats = sameDayRepeats([
    encounter({}),
    encounter({}),
    encounter({ timeSpent: '15' }),
    // twice is not enough
    encounter({ encounterDate: '2026-11-19' }),
    encounter({ encounterDate: '2026-11-19' }),
  ]);

  expect(repeats).toEqual([
    {
      socialWorker: 'Caryn Stewart',
      encounterDate: '2026-11-18',
      patientName: 'Example, Pat',
      providenceMrn: '60000000001',
      encounters: 3,
      minutes: 75,
    },
  ]);
});

it("counts one person's usernames together, and leaves out other people's encounters", () => {
  const repeats = sameDayRepeats([
    encounter({ username: 'khaxtt1' }),
    encounter({ username: 'Trang.Magahiz' }),
    encounter({ username: 'Trang.Magahiz' }),
    encounter({ username: 'lindce2' }),
    encounter({ username: 'birdre1' }),
  ]);

  expect(repeats.map((repeat) => [repeat.socialWorker, repeat.encounters])).toEqual([
    ['Trang Magahiz', 3],
  ]);
});

it('ignores encounters that are not with a patient, and lists the newest days first', () => {
  const three = (date: string, providenceMrn: string) =>
    [1, 2, 3].map(() => encounter({ encounterDate: date, providenceMrn }));

  const repeats = sameDayRepeats([
    ...three('2026-01-05', '60000000002'),
    ...three('2026-06-05', '60000000003'),
    encounter({ encounterType: 'community' }),
    encounter({ encounterType: 'community' }),
    encounter({ encounterType: 'community' }),
  ]);

  expect(repeats.map((repeat) => repeat.encounterDate)).toEqual(['2026-06-05', '2026-01-05']);
});
