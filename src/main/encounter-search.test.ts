import DataStore from '@seald-io/nedb';
import { type EncounterSearch, searchCriteria } from './encounter-search';

const ENCOUNTERS = [
  {
    _id: 'two-providers',
    encounterType: 'patient',
    encounterDate: '2026-11-18',
    patientName: 'Example, Pat',
    md: ['Alassas, Mohamed', 'Agena, Joanna'],
    providenceMrn: '60000000001',
    mrn: '1000000001',
  },
  {
    _id: 'one-provider',
    encounterType: 'patient',
    encounterDate: '2026-11-19',
    patientName: 'Sample, Sam',
    md: ['Agena, Joanna'],
    providenceMrn: '60000000002',
  },
  { _id: 'community', encounterType: 'community', encounterDate: '2026-11-18' },
  { _id: 'no-type', patientName: 'Example, Pat' },
];

async function search(params: EncounterSearch) {
  const db = new DataStore();
  await db.insertAsync(ENCOUNTERS);
  const docs = await db.findAsync(searchCriteria(params));

  return docs.map((doc) => doc._id).sort();
}

it('finds every encounter that has a type when nothing is searched for', async () => {
  expect(
    await search({ encounterType: 'All', patientNamePattern: '', providerPattern: '' }),
  ).toEqual(['community', 'one-provider', 'two-providers']);
});

it('finds encounters by the whole of either MRN', async () => {
  expect(await search({ providenceMrn: '60000000002' })).toEqual(['one-provider']);
  expect(await search({ mrn: '1000000001' })).toEqual(['two-providers']);
  expect(await search({ providenceMrn: '6000000000' })).toEqual([]);
});

it('finds encounters by part of any of their providers, ignoring case', async () => {
  expect(await search({ providerPattern: 'alass' })).toEqual(['two-providers']);
  expect(await search({ providerPattern: 'JOANNA' })).toEqual(['one-provider', 'two-providers']);
  expect(await search({ providerPattern: 'nobody' })).toEqual([]);
});

it('treats punctuation in a search as text', async () => {
  expect(await search({ providerPattern: '.*' })).toEqual([]);
  expect(await search({ patientNamePattern: '(' })).toEqual([]);
});

it('combines the provider with the other searches', async () => {
  expect(await search({ providerPattern: 'agena', patientNamePattern: 'sam' })).toEqual([
    'one-provider',
  ]);
  expect(await search({ providerPattern: 'agena', encounterDate: '2026-11-18' })).toEqual([
    'two-providers',
  ]);
  expect(await search({ encounterType: 'Community' })).toEqual(['community']);
});
