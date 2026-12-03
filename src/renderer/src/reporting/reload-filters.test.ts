import { clausePoint, MosaicClient, Selection } from '@uwdata/mosaic-core';
import { count, Query } from '@uwdata/vgplot';
import { encounterCoordinator, startDatabase } from './duckdb-node';

beforeAll(startDatabase);
import { encounterRow } from './encounter-table';
import { transformEncounter } from '../../../shared/transform';

const OPTIONS = {
  mentalHealthInterventions: new Set<string>(),
  otherCategoryNames: {},
  socialWorkerName: (username: string) => username,
};

function rows(usernames: string[]) {
  return usernames.map((username, i) =>
    encounterRow(
      transformEncounter({
        _id: `${username}${i}`,
        username,
        encounterDate: '2026-11-18',
        encounterType: 'patient',
        timeSpent: '30',
      }),
      OPTIONS,
    ),
  );
}

/** Encounters per weekday, like the weekday chart, filtered by the other charts. */
class WeekdayCounts extends MosaicClient {
  counts: Record<string, number> = {};

  query(filter: unknown) {
    return Query.from('encounters_weekday')
      .select({ weekday: 'weekday', encounters: count() })
      .groupby('weekday')
      .where(filter as never);
  }

  queryResult(data: Iterable<{ weekday: number; encounters: number }>) {
    this.counts = Object.fromEntries(
      Array.from(data, (row) => [row.weekday, Number(row.encounters)]),
    );
    return this;
  }
}

it('filters a reloaded table by its own rows, not the pre-aggregates of the last one', async () => {
  const { coordinator, load } = await encounterCoordinator();
  // the social worker chart, which publishes clicks
  const socialWorkerChart = {};

  async function filterBy(socialWorker: string) {
    const selection = Selection.crossfilter();
    const weekdays = new WeekdayCounts(selection);
    coordinator.connect(weekdays);
    await vi.waitFor(() => expect(Object.keys(weekdays.counts)).not.toHaveLength(0));
    const unfiltered = weekdays.counts;

    selection.update(clausePoint('social_worker', socialWorker, { source: socialWorkerChart }));
    await vi.waitFor(() => expect(weekdays.counts).not.toBe(unfiltered));

    coordinator.disconnect(weekdays);
    return weekdays.counts;
  }

  // the individual view: everyone but the user is "Everyone else"
  await load(rows(['Everyone else', 'Everyone else', 'beau']));
  expect(await filterBy('Everyone else')).toEqual({ 3: 2 });

  // the same charts over everyone's encounters
  await load(rows(['caryn', 'caryn', 'caryn', 'beau']));
  expect(await filterBy('caryn')).toEqual({ 3: 3 });
});
