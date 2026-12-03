import { transform } from './load-encounters';

const reportTransform = () => vi.mocked(window.trackingTool.reportTransform);

beforeEach(() => {
  reportTransform().mockClear();
});

const encounter = (_id: string, encounterType: string) => ({
  _id,
  encounterType,
  encounterDate: '2026-11-18',
  parsedEncounterDate: '2026-11-18T08:00:00.000Z',
});

function serve(version: string, encounters: object[]) {
  reportTransform().mockImplementation(async (options) =>
    options.knownVersion === version
      ? { version }
      : {
          version,
          json: JSON.stringify(
            encounters.filter(
              (each) =>
                !options.encounterTypes ||
                options.encounterTypes.includes((each as { encounterType: string }).encounterType),
            ),
          ),
        },
  );
}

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

  expect(ids(await transform(true, true, undefined, ['other']))).toEqual(['2']);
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
  await transform(true, true, undefined, ['other']);

  expect(ids(await transform(true, true, undefined, ['patient']))).toEqual(['1']);
  expect(ids(await transform(true, true, undefined, ['other']))).toEqual(['2']);
});

it('hands out encounters that cannot be changed, since every report shares them', async () => {
  serve('v1', [encounter('1', 'patient')]);

  const loaded = await transform();

  expect(Object.isFrozen(loaded)).toBe(true);
  expect(Object.isFrozen(loaded[0])).toBe(true);
});
