import { describeOtherLocations } from './location-diagnostics';
import type { RawEncounter } from './transform';

const KNOWN = ['Ballard', 'Edmonds'];

function other(overrides: Partial<RawEncounter> & { createdAt?: unknown }): RawEncounter {
  return {
    _id: 'x',
    username: 'carynstewart',
    encounterType: 'other',
    encounterDate: '2021-01-15',
    timeSpent: '30',
    activity: 'project',
    ...overrides,
  } as RawEncounter;
}

const describe_ = (encounters: RawEncounter[]) =>
  describeOtherLocations({
    encounters,
    knownLocations: KNOWN,
    appVersion: '9.1.0',
    generatedAt: new Date(2026, 11, 2),
  });

it('counts Other encounters by location, telling missing from empty', () => {
  const noLocation = other({});
  delete noLocation.location;
  const text = describe_([
    noLocation,
    other({ location: '' }),
    other({ location: 'Ballard' }),
    other({ location: 'Ballard' }),
    { ...other({ location: 'Edmonds' }), encounterType: 'patient' },
  ]);

  expect(text).toContain('App version: 9.1.0');
  expect(text).toContain('Encounters: 5 (Other: 4)');
  expect(text).toMatch(
    /Other encounters by location:\n {2}\(missing field\): 1\n {2}\(empty\): 1\n {2}Ballard: 2\n/,
  );
});

it('describes the Other encounters that have a location by who, what and when', () => {
  const text = describe_([
    other({ location: 'Ballard', createdAt: { $$date: Date.UTC(2021, 0, 20, 12) } }),
    other({
      location: 'Edmonds',
      username: 'lindce2',
      activity: 'presentation',
      encounterDate: '2021-02-03',
      createdAt: new Date(Date.UTC(2021, 1, 4, 12)),
      clinic: 'Hematology',
    }),
    other({ location: '' }),
  ]);

  expect(text).toContain('Other encounters with a location: 2');
  expect(text).toMatch(/by social worker:\n {4}carynstewart: 1\n {4}lindce2: 1\n/);
  expect(text).toMatch(/by activity:\n {4}presentation: 1\n {4}project: 1\n/);
  expect(text).toMatch(/by encounter month:\n {4}2021-01: 1\n {4}2021-02: 1\n/);
  expect(text).toMatch(/by month created:\n {4}2021-01: 1\n {4}2021-02: 1\n/);
  expect(text).toMatch(/ {4}clinic: 1\n/);
  expect(text).toMatch(/ {4}location: 2\n/);
});

it('never writes text it does not recognize, only its length', () => {
  const text = describe_([
    other({
      location: 'Smith, John 1/2/1950',
      activity: 'called Mrs. Smith',
      encounterDate: 'January 5th',
      'Jane Doe': true,
    } as Partial<RawEncounter>),
  ]);

  expect(text).not.toMatch(/Smith|John|1950|Jane|Doe|January/);
  expect(text).toContain('(other text, 20 characters): 1');
  expect(text).toContain('(other text, 17 characters): 1');
  expect(text).toContain('(unrecognized): 1');
});
