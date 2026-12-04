import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMigrations,
  applyMigrationsInMemory,
  encounterDataVersion,
  forgetCachedEncounters,
  normalizeGlobPattern,
  openDataStore,
  reportRows,
  settleCacheWrites,
  transformJson,
  usernameFromEncounterPath,
} from './reporting-service';
import { type EncounterCacheStore, type StoredEncounterFile } from './encounter-cache-store';
import { tableFromIPC } from 'apache-arrow';
import { type TransformedEncounter } from '../shared/transform';

const transform = async (options: Parameters<typeof transformJson>[0]) =>
  JSON.parse(await transformJson(options)) as TransformedEncounter[];

describe('transform fixes', () => {
  let rootPath: string;

  beforeEach(() => {
    rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'fixes-test-'));
    fs.mkdirSync(path.join(rootPath, 'alice'));
    fs.mkdirSync(path.join(rootPath, 'fixes'));
    fs.writeFileSync(
      path.join(rootPath, 'alice', 'encounters.json'),
      `${JSON.stringify({
        _id: 'e1',
        encounterType: 'patient',
        encounterDate: '2026-11-18',
        dateOfBirth: '1960-01-01',
        mrn: '1000001',
      })}\n`,
    );
  });

  afterEach(() => {
    fs.rmSync(rootPath, { recursive: true, force: true });
  });

  function writeFixes(lines: object[]) {
    fs.writeFileSync(
      path.join(rootPath, 'fixes', 'fixes.json'),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  }

  async function fixedMrn() {
    const [encounter] = await transform({ rootPath, mapMrns: false });
    return encounter.mrn;
  }

  it("keeps every user's encounters in file order across the workers", async () => {
    const usernames = Array.from({ length: 12 }, (_, i) => `user${String(i).padStart(2, '0')}`);
    for (const [i, username] of usernames.entries()) {
      fs.mkdirSync(path.join(rootPath, username));
      fs.writeFileSync(
        path.join(rootPath, username, 'encounters.json'),
        [1, 2]
          .map((n) =>
            JSON.stringify({
              _id: `${username}x${n}`,
              encounterType: 'other',
              encounterDate: `2026-01-${String(i + 1).padStart(2, '0')}`,
            }),
          )
          .join('\n'),
      );
    }

    const ids = (await transform({ rootPath, mapMrns: false })).map((encounter) => encounter._id);
    const expected = [
      'e1',
      ...usernames.flatMap((username) => [`${username}x1`, `${username}x2`]),
    ];

    expect(ids).toEqual(expected);
  });

  it('maps MRNs across users, whichever workers hold them', async () => {
    fs.mkdirSync(path.join(rootPath, 'bob'));
    fs.writeFileSync(
      path.join(rootPath, 'bob', 'encounters.json'),
      `${JSON.stringify({
        _id: 'b1',
        encounterType: 'patient',
        encounterDate: '2026-11-19',
        mrn: '1000001',
        providenceMrn: '60000001',
      })}\n`,
    );

    const alice = (await transform({ rootPath })).find((encounter) => encounter._id === 'e1');

    expect(alice?.providenceMrn).toBe('60000001');
  });

  it('changes the data version when an encounters file or the fixes file changes', async () => {
    writeFixes([]);
    const first = await encounterDataVersion(rootPath);
    expect(await encounterDataVersion(rootPath)).toBe(first);

    fs.appendFileSync(
      path.join(rootPath, 'alice', 'encounters.json'),
      `${JSON.stringify({ _id: 'e2', encounterType: 'other', encounterDate: '2026-11-19' })}\n`,
    );
    const second = await encounterDataVersion(rootPath);
    expect(second).not.toBe(first);

    writeFixes([{ _id: 'f1', uniqueId: 'alice-e1', mrn: '1000002' }]);
    expect(await encounterDataVersion(rootPath)).not.toBe(second);
  });

  it('changes the data version when a social worker is added', async () => {
    const first = await encounterDataVersion(rootPath);
    fs.mkdirSync(path.join(rootPath, 'bob'));
    fs.writeFileSync(path.join(rootPath, 'bob', 'encounters.json'), '');
    expect(await encounterDataVersion(rootPath)).not.toBe(first);
  });

  it('applies the newest fix for an encounter, whatever order the file holds them in', async () => {
    // reopening the fixes file rewrites it sorted by _id, which is random, not by date
    writeFixes([
      { _id: 'aaa', uniqueId: 'alice-e1', mrn: '1000003', createdAt: { $$date: 2000 } },
      { _id: 'zzz', uniqueId: 'alice-e1', mrn: '1000002', createdAt: { $$date: 1000 } },
    ]);

    expect(await fixedMrn()).toBe('1000003');
  });

  it('applies a fix to the encounter of a username with a dash in it', async () => {
    fs.renameSync(path.join(rootPath, 'alice'), path.join(rootPath, 'mary-ann'));
    writeFixes([
      { _id: 'f1', uniqueId: 'ann-e1', mrn: '1000004' },
      { _id: 'f2', uniqueId: 'mary-ann-e1', mrn: '1000002' },
    ]);

    expect(await fixedMrn()).toBe('1000002');
  });

  it('reuses an unchanged encounters file without reading it again', async () => {
    const file = path.join(rootPath, 'alice', 'encounters.json');
    // a whole second, which utimes can set exactly
    const mtime = new Date('2026-11-18T12:00:00Z');
    fs.utimesSync(file, mtime, mtime);
    expect(await fixedMrn()).toBe('1000001');

    // same size and modification time, different contents: only a cache hit returns the old MRN
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('1000001', '1000009'));
    fs.utimesSync(file, mtime, mtime);

    expect(await fixedMrn()).toBe('1000001');
  });

  it('reads an encounters file again once it changes', async () => {
    const file = path.join(rootPath, 'alice', 'encounters.json');
    expect(await fixedMrn()).toBe('1000001');

    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('1000001', '10000099'));

    expect(await fixedMrn()).toBe('10000099');
  });

  it('reuses an unchanged encounters file from the cache store after an app restart', async () => {
    const file = path.join(rootPath, 'alice', 'encounters.json');
    const mtime = new Date('2026-11-18T12:00:00Z');
    fs.utimesSync(file, mtime, mtime);

    const stored = new Map<string, StoredEncounterFile>();
    const cacheStore: EncounterCacheStore = {
      read: async (key) => stored.get(key),
      write: async (entry) => {
        stored.set(entry.file, entry);
      },
      prune: async () => {},
    };

    const cold = await transform({ rootPath, mapMrns: false, cacheStore });
    await settleCacheWrites();
    forgetCachedEncounters();
    // same size and modification time, different contents: only a store hit returns the old MRN
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('1000001', '1000009'));
    fs.utimesSync(file, mtime, mtime);

    expect(await transform({ rootPath, mapMrns: false, cacheStore })).toEqual(cold);
  });

  it('keeps fixes out of the cached encounters', async () => {
    writeFixes([{ _id: 'aaa', uniqueId: 'alice-e1', mrn: '1000002', createdAt: { $$date: 1 } }]);
    expect(await fixedMrn()).toBe('1000002');

    writeFixes([]);

    expect(await fixedMrn()).toBe('1000001');
  });

  it('stops applying a deleted fix, falling back to the one before it', async () => {
    writeFixes([
      { _id: 'aaa', uniqueId: 'alice-e1', mrn: '1000002', createdAt: { $$date: 1000 } },
      { _id: 'zzz', uniqueId: 'alice-e1', mrn: '1000003', createdAt: { $$date: 2000 } },
      { _id: 'zzz', $$deleted: true },
    ]);

    expect(await fixedMrn()).toBe('1000002');
  });

  it("encodes the report's rows as Arrow, with fixes applied and names looked up", async () => {
    fs.appendFileSync(
      path.join(rootPath, 'alice', 'encounters.json'),
      [
        { _id: 'e2', encounterType: 'other', encounterDate: '2026-11-19', activity: 'rounding' },
        { _id: 'e3', encounterType: 'staff', encounterDate: '2026-11-20', act: true },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );
    writeFixes([{ _id: 'f1', uniqueId: 'alice-e1', mrn: '1000002' }]);

    const chunks = await reportRows({
      rootPath,
      rowOptions: { mentalHealthInterventions: ['ACT'], otherCategoryNames: {} },
    });
    const rows = chunks.flatMap((chunk) => tableFromIPC(chunk).toArray());

    expect(rows.map((row) => [row.encounter_type, row.mrn, row.social_worker])).toEqual([
      ['Patient', '1000002', 'alice'],
      ['Other', null, 'alice'],
      ['Staff', null, 'alice'],
    ]);
  });
});

describe('normalizeGlobPattern', () => {
  it('converts Windows backslashes to forward slashes', () => {
    expect(normalizeGlobPattern('S:\\tracking\\*\\encounters.json')).toBe(
      'S:/tracking/*/encounters.json',
    );
  });

  it('handles UNC paths', () => {
    expect(normalizeGlobPattern('\\\\server\\share\\*\\encounters.json')).toBe(
      '//server/share/*/encounters.json',
    );
  });

  it('preserves forward slashes (Unix/macOS)', () => {
    expect(normalizeGlobPattern('/Users/beau/tracking/*/encounters.json')).toBe(
      '/Users/beau/tracking/*/encounters.json',
    );
  });

  it('handles mixed separators', () => {
    expect(normalizeGlobPattern('C:\\Users/beau\\tracking/*/encounters.json')).toBe(
      'C:/Users/beau/tracking/*/encounters.json',
    );
  });

  it('handles deep Windows paths like the actual network drive', () => {
    const input =
      'S:\\PublicWorkGroups\\Social Workers\\Staff\\Tracking tool and Instructions\\2019\\*\\encounters.json';
    const expected =
      'S:/PublicWorkGroups/Social Workers/Staff/Tracking tool and Instructions/2019/*/encounters.json';
    expect(normalizeGlobPattern(input)).toBe(expected);
  });

  it('handles G: drive path', () => {
    const input =
      'G:\\SCI\\PublicWorkGroups\\Social Workers\\Staff\\Tracking tool and Instructions\\2019\\*\\encounters.json';
    expect(normalizeGlobPattern(input)).toMatch(/^G:\/SCI\/.*\/\*\/encounters\.json$/);
  });

  it('handles empty string', () => {
    expect(normalizeGlobPattern('')).toBe('');
  });

  it('handles path with no backslashes', () => {
    expect(normalizeGlobPattern('just/forward/slashes')).toBe('just/forward/slashes');
  });

  it('produces a valid glob pattern from a Windows path.join result', () => {
    // Simulate what path.join produces on Windows
    const windowsJoinResult = 'S:\\tracking-tool\\*\\encounters.json';
    const pattern = normalizeGlobPattern(windowsJoinResult);
    expect(pattern).toBe('S:/tracking-tool/*/encounters.json');
    expect(pattern).toContain('*'); // wildcard is preserved
    expect(pattern).not.toContain('\\'); // no backslashes remain
  });
});

describe('usernameFromEncounterPath', () => {
  // glob v13 always returns forward-slash paths, even on Windows.
  // These tests use forward slashes since that's what the function receives in practice.

  it('extracts username from forward-slash path', () => {
    expect(usernameFromEncounterPath('S:/tracking/beau/encounters.json')).toBe('beau');
  });

  it('extracts username from Unix path', () => {
    expect(usernameFromEncounterPath('/Users/beau/tracking/jsmith/encounters.json')).toBe(
      'jsmith',
    );
  });

  it('extracts username from deep network drive path', () => {
    expect(
      usernameFromEncounterPath(
        'S:/PublicWorkGroups/Social Workers/Staff/Tracking tool and Instructions/2019/lindce2/encounters.json',
      ),
    ).toBe('lindce2');
  });

  it('extracts username from G: drive path', () => {
    expect(
      usernameFromEncounterPath(
        'G:/SCI/PublicWorkGroups/Social Workers/Staff/Tracking tool and Instructions/2019/nejash1/encounters.json',
      ),
    ).toBe('nejash1');
  });

  it('handles temp directory path (copied files)', () => {
    expect(usernameFromEncounterPath('/tmp/reporting-abc123/valejd1/encounters.json')).toBe(
      'valejd1',
    );
  });

  it('extracts username from Windows temp path with forward slashes', () => {
    expect(
      usernameFromEncounterPath(
        'C:/Users/ADMIN/AppData/Local/Temp/reporting-xyz/nordje1/encounters.json',
      ),
    ).toBe('nordje1');
  });

  it('works with path.basename(path.dirname()) on native paths', () => {
    // On the current platform, path.join produces native separators.
    // usernameFromEncounterPath should handle them.
    const nativePath = path.join('/some', 'root', 'carynstewart', 'encounters.json');
    expect(usernameFromEncounterPath(nativePath)).toBe('carynstewart');
  });
});

describe('migration c1823bb1 (future DOB correction)', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-test-'));
    dbPath = path.join(tmpDir, 'encounters.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function insertDoc(doc: Record<string, unknown>): Promise<void> {
    const ds = await openDataStore(dbPath);
    return new Promise((resolve, reject) => {
      ds.insert(doc, (err) => (err ? reject(err) : resolve()));
    });
  }

  function findAll(ds: any): Promise<any[]> {
    return new Promise((resolve, reject) => {
      ds.find({ encounterType: 'patient' }, (err: Error | null, docs: any[]) =>
        err ? reject(err) : resolve(docs),
      );
    });
  }

  it('corrects a future DOB by subtracting 100 years', async () => {
    // Two-digit year "1/1/30" with current year 2026 → 2030 (future), so migration should fix
    // Use a definitely-future four-digit year to avoid two-digit year parsing ambiguity
    await insertDoc({
      encounterType: 'patient',
      dateOfBirth: '01/01/2090',
    });

    const ds = await openDataStore(dbPath);
    await applyMigrations(ds);

    const docs = await findAll(ds);
    expect(docs).toHaveLength(1);
    expect(docs[0].dateOfBirth).toBe('1990-01-01');
  });

  it('leaves a past DOB unchanged', async () => {
    await insertDoc({
      encounterType: 'patient',
      dateOfBirth: '03/25/1990',
    });

    const ds = await openDataStore(dbPath);
    await applyMigrations(ds);

    const docs = await findAll(ds);
    expect(docs).toHaveLength(1);
    expect(docs[0].dateOfBirth).toBe('03/25/1990');
  });

  it('leaves an invalid DOB unchanged', async () => {
    await insertDoc({
      encounterType: 'patient',
      dateOfBirth: 'not-a-date',
    });

    const ds = await openDataStore(dbPath);
    await applyMigrations(ds);

    const docs = await findAll(ds);
    expect(docs).toHaveLength(1);
    expect(docs[0].dateOfBirth).toBe('not-a-date');
  });
});

describe('migration 0b0ac661 (Goals of Care)', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-test-'));
    dbPath = path.join(tmpDir, 'encounters.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function insertDoc(doc: Record<string, unknown>): Promise<void> {
    const ds = await openDataStore(dbPath);
    return new Promise((resolve, reject) => {
      ds.insert(doc, (err) => (err ? reject(err) : resolve()));
    });
  }

  function findAll(ds: any): Promise<any[]> {
    return new Promise((resolve, reject) => {
      ds.find({ encounterType: 'patient' }, (err: Error | null, docs: any[]) =>
        err ? reject(err) : resolve(docs),
      );
    });
  }

  it('keeps goalsOfCare checked on an encounter without the legacy fields (in memory)', () => {
    const [result] = applyMigrationsInMemory([
      {
        encounterType: 'patient',
        encounterDate: '2024-05-01',
        timeSpent: '30',
        goalsOfCare: true,
      },
    ]);
    expect(result.goalsOfCare).toBe(true);
  });

  it('corrects every encounter that shares a future date of birth (in memory)', () => {
    const encounter = (dateOfBirth: string) => ({
      encounterType: 'patient' as const,
      encounterDate: '2024-05-01',
      timeSpent: '30',
      dateOfBirth,
    });
    const results = applyMigrationsInMemory([
      encounter('2095-03-04'),
      encounter('1950-01-02'),
      encounter('2095-03-04'),
    ]);
    expect(results.map((result) => result.dateOfBirth)).toEqual([
      '1995-03-04',
      '1950-01-02',
      '1995-03-04',
    ]);
  });

  it('derives goalsOfCare from the legacy fields (in memory)', () => {
    const [fromLegacy, none] = applyMigrationsInMemory([
      {
        encounterType: 'patient',
        encounterDate: '2018-12-01',
        timeSpent: '30',
        valuesAssessment: true,
      },
      { encounterType: 'patient', encounterDate: '2018-12-01', timeSpent: '30' },
    ]);
    expect(fromLegacy.goalsOfCare).toBe(true);
    expect(none.goalsOfCare).toBe(false);
  });

  it('keeps goalsOfCare checked on an encounter without the legacy fields (persistent)', async () => {
    await insertDoc({ encounterType: 'patient', goalsOfCare: true });

    const ds = await openDataStore(dbPath);
    await applyMigrations(ds);

    const docs = await findAll(ds);
    expect(docs).toHaveLength(1);
    expect(docs[0].goalsOfCare).toBe(true);
  });
});
