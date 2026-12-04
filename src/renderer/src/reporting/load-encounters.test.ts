import { transform } from './load-encounters';

const reportTransform = () => vi.mocked(window.trackingTool.reportTransform);

beforeEach(() => {
  reportTransform().mockClear();
});

const encounter = (_id: string, encounterType: string, fields: object = {}) => ({
  _id,
  encounterType,
  encounterDate: '2026-11-18',
  parsedEncounterDate: '2026-11-18T08:00:00.000Z',
  ...fields,
});

type Served = { encounterType: string; suicidehomicide?: boolean };

function serve(version: string, encounters: object[]) {
  reportTransform().mockImplementation(async (options) =>
    options.knownVersion === version
      ? { version }
      : {
          version,
          json: JSON.stringify(
            (encounters as Served[]).filter(
              (each) =>
                (!options.encounterTypes || options.encounterTypes.includes(each.encounterType)) &&
                (!options.reportedInterventionsOnly ||
                  (each.encounterType === 'patient' && each.suicidehomicide)),
            ),
          ),
        },
  );
}

const flagged = [
  encounter('1', 'patient', { suicidehomicide: true }),
  encounter('2', 'patient'),
  encounter('3', 'other'),
];

it('asks for only the encounters with a reported intervention', async () => {
  serve('v1', flagged);

  expect(ids(await transform(true, true, undefined, { reportedInterventionsOnly: true }))).toEqual(
    ['1'],
  );
  expect(reportTransform().mock.calls[0][0]).toMatchObject({ reportedInterventionsOnly: true });
});

it('serves the encounters with a reported intervention from a load of every encounter', async () => {
  serve('v1', flagged);
  await transform();

  expect(ids(await transform(true, true, undefined, { reportedInterventionsOnly: true }))).toEqual(
    ['1'],
  );
  expect(reportTransform().mock.calls[1][0]).toMatchObject({ knownVersion: 'v1' });
});

it('never serves every encounter from a load of only those with a reported intervention', async () => {
  serve('v1', flagged);
  await transform(true, true, undefined, { reportedInterventionsOnly: true });

  expect(ids(await transform())).toEqual(['1', '2', '3']);
  expect(reportTransform().mock.calls[1][0].knownVersion).toBeUndefined();
});

const ids = (encounters: { _id?: string }[]) => encounters.map((each) => each._id);

it('parses dates back into Date objects', async () => {
  serve('v1', [encounter('1', 'patient')]);

  const [loaded] = await transform();

  expect(loaded.parsedEncounterDate).toEqual(new Date('2026-11-18T08:00:00.000Z'));
});

it('reuses what it loaded while the data version is unchanged', async () => {
  serve('v1', [encounter('1', 'patient'), encounter('2', 'other')]);

  const first = await transform();
  const second = await transform();

  expect(ids(second)).toEqual(['1', '2']);
  expect(second[0]).toBe(first[0]);
  expect(reportTransform().mock.calls[1][0]).toMatchObject({ knownVersion: 'v1' });
});

it('loads again once the data version changes', async () => {
  serve('v1', [encounter('1', 'patient')]);
  await transform();

  serve('v2', [encounter('1', 'patient'), encounter('2', 'patient')]);

  expect(ids(await transform())).toEqual(['1', '2']);
});

it('serves a request for some encounter types from a load of every type', async () => {
  serve('v1', [encounter('1', 'patient'), encounter('2', 'other')]);
  await transform();

  expect(ids(await transform(true, true, undefined, { encounterTypes: ['other'] }))).toEqual([
    '2',
  ]);
  expect(reportTransform().mock.calls[1][0]).toMatchObject({ knownVersion: 'v1' });
});

it('keeps loads with different MRN options apart', async () => {
  serve('v1', [encounter('1', 'patient')]);
  await transform(true);
  await transform(false);

  expect(reportTransform().mock.calls[1][0].knownVersion).toBeUndefined();
});

it('keeps loads of different encounter types apart', async () => {
  serve('v1', [encounter('1', 'patient'), encounter('2', 'other')]);
  await transform(true, true, undefined, { encounterTypes: ['other'] });

  expect(ids(await transform(true, true, undefined, { encounterTypes: ['patient'] }))).toEqual([
    '1',
  ]);
  expect(ids(await transform(true, true, undefined, { encounterTypes: ['other'] }))).toEqual([
    '2',
  ]);
});

it('hands out encounters that cannot be changed, since every report shares them', async () => {
  serve('v1', [encounter('1', 'patient')]);

  const loaded = await transform();

  expect(Object.isFrozen(loaded)).toBe(true);
  expect(Object.isFrozen(loaded[0])).toBe(true);
});
