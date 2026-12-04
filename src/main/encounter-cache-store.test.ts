import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Cipher, encryptedEncounterCacheStore } from './encounter-cache-store';

const MARKER = 'enc:';

/** Base64 behind a marker, so plain text never appears in what it writes. */
function testCipher(available = true): Cipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText) =>
      Buffer.from(`${MARKER}${Buffer.from(plainText).toString('base64')}`),
    decryptString: (encrypted) => {
      const text = encrypted.toString();
      if (!text.startsWith(MARKER)) throw new Error('not ours');
      return Buffer.from(text.slice(MARKER.length), 'base64').toString();
    },
  };
}

const ENTRY = {
  file: '/share/alice/encounters.json',
  mtimeMs: 1000,
  size: 42,
  json: JSON.stringify([{ _id: 'e1', encounterType: 'patient', mrn: '1000001' }]),
};

let directory: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-store-test-'));
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

const storedFiles = () => fs.readdirSync(directory);
const storedBytes = () =>
  Buffer.concat(storedFiles().map((name) => fs.readFileSync(path.join(directory, name))));

it('reads back what it wrote, encrypted on disk', async () => {
  const store = encryptedEncounterCacheStore(directory, testCipher());
  await store.write(ENTRY);

  expect(await store.read(ENTRY.file)).toEqual(ENTRY);
  expect(storedBytes().includes('1000001')).toBe(false);
});

it('writes nothing when encryption is unavailable', async () => {
  const store = encryptedEncounterCacheStore(directory, testCipher(false));
  await store.write(ENTRY);

  expect(storedFiles()).toEqual([]);
  expect(await store.read(ENTRY.file)).toBeUndefined();
});

it('deletes an entry it cannot decrypt', async () => {
  await encryptedEncounterCacheStore(directory, testCipher()).write(ENTRY);
  const [name] = storedFiles();
  fs.writeFileSync(path.join(directory, name), 'written by someone else');

  expect(
    await encryptedEncounterCacheStore(directory, testCipher()).read(ENTRY.file),
  ).toBeUndefined();
  expect(storedFiles()).toEqual([]);
});

it('reads an entry with no header line as missing', async () => {
  const store = encryptedEncounterCacheStore(directory, testCipher());
  await store.write(ENTRY);
  const [name] = storedFiles();
  const { json, ...header } = ENTRY;
  fs.writeFileSync(
    path.join(directory, name),
    testCipher().encryptString(JSON.stringify({ ...header, encounters: JSON.parse(json) })),
  );

  expect(await store.read(ENTRY.file)).toBeUndefined();
});

it('prunes entries for encounter files that are gone', async () => {
  const store = encryptedEncounterCacheStore(directory, testCipher());
  await store.write(ENTRY);
  await store.write({ ...ENTRY, file: '/share/bob/encounters.json' });

  await store.prune([ENTRY.file]);

  expect(storedFiles()).toHaveLength(1);
  expect(await store.read(ENTRY.file)).toEqual(ENTRY);
});
