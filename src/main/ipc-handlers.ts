import DataStore from '@seald-io/nedb';
import ElectronStore from 'electron-store';
import fs from 'node:fs';
import log from 'electron-log';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron';

import * as reportingService from './reporting-service';
import { describeOtherLocations } from '../shared/location-diagnostics';
import { type EncounterSearch, searchCriteria } from './encounter-search';
import { encryptedEncounterCacheStore } from './encounter-cache-store';
import { readSessions, writeSession } from './session-files';
import { REPORT_FIELDS } from '../shared/report-fields';
import { type ReportRowOptions } from './reporting-service';
import { type Session, SESSION_HEARTBEAT_MS } from '../shared/session';

log.info(`Tracking Tool v${app.getVersion()} starting`);

const store = new ElectronStore();
log.info(`Config: ${store.path}`);

/** Report loads' encrypted cache of parsed encounter files, kept across restarts. */
const reportCacheStore = () =>
  encryptedEncounterCacheStore(path.join(app.getPath('userData'), 'report-cache'), safeStorage);

let encountersDb: DataStore | null = null;
let fixesDb: DataStore | null = null;

// --- Sessions: who has the app open, and which version ---

let session: Session | null = null;

function recordSession(changes: Partial<Session> = {}) {
  if (!session) return;

  session = { ...session, lastSeenAt: new Date().toISOString(), ...changes };
  try {
    writeSession(store.get('root-path') as string, session);
  } catch (err) {
    log.error(`session: write failed (${(err as Error).name})`);
  }
}

/** Starts recording this copy of the app, once the shared drive's location is known. */
function startSession() {
  if (session) return;

  const now = new Date().toISOString();
  session = {
    username: os.userInfo().username.toLowerCase(),
    computer: os.hostname(),
    version: app.getVersion(),
    startedAt: now,
    lastSeenAt: now,
    closedAt: null,
  };
  recordSession();

  const heartbeat = setInterval(() => recordSession(), SESSION_HEARTBEAT_MS);
  app.on('will-quit', () => {
    clearInterval(heartbeat);
    recordSession({ closedAt: new Date().toISOString() });
  });
}

ipcMain.handle('sessions:getAll', () => readSessions(store.get('root-path') as string));

// --- App info ---

ipcMain.handle('app:getVersion', () => app.getVersion());
ipcMain.handle('app:getAppPath', () => app.getAppPath());
ipcMain.handle('app:getOsName', () => `${os.type()} ${os.release()}`);
ipcMain.handle('app:getStorePath', () => store.path);

// --- Config ---

ipcMain.handle('config:get', (_event, key: string) => store.get(key));
ipcMain.handle('config:set', (_event, key: string, value: unknown) => store.set(key, value));

// --- Filesystem ---

ipcMain.handle('fs:exists', (_event, filePath: string) => fs.existsSync(filePath));
ipcMain.handle('fs:mkdir', (_event, dirPath: string) => fs.mkdirSync(dirPath));
ipcMain.handle('fs:copyFile', (_event, src: string, dest: string) => fs.copyFileSync(src, dest));

// --- Path ---

ipcMain.handle('path:join', (_event, ...segments: string[]) => path.join(...segments));

// --- Dialog ---

ipcMain.handle('dialog:showOpen', async (event, options: Electron.OpenDialogOptions) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return dialog.showOpenDialog(win!, options);
});

// --- Clipboard ---

ipcMain.handle('clipboard:write', (_event, text: string) => clipboard.writeText(text));

// --- Database ---

ipcMain.handle('db:open', async (_event, username: string) => {
  const rootPath = store.get('root-path') as string;
  const filename = path.join(rootPath, username, 'encounters.json');

  log.debug(`db:open: opening "${filename}"`);

  encountersDb = await reportingService.openDataStore(filename);
  await reportingService.applyMigrations(encountersDb);

  log.debug('db:open: migrations complete');
  startSession();
});

ipcMain.handle('db:search', async (_event, params: EncounterSearch) => {
  if (!encountersDb) throw new Error('Database not opened');

  return new Promise((resolve, reject) => {
    encountersDb!.find(searchCriteria(params)).exec((err: Error | null, docs: unknown[]) => {
      if (err) reject(err);
      else resolve(docs);
    });
  });
});

ipcMain.handle('db:findAll', async () => {
  if (!encountersDb) throw new Error('Database not opened');

  return new Promise((resolve, reject) => {
    encountersDb!.find({}, (err: Error | null, docs: unknown[]) => {
      if (err) reject(err);
      else resolve(docs);
    });
  });
});

ipcMain.handle('db:insert', async (_event, doc: object) => {
  if (!encountersDb) throw new Error('Database not opened');

  return new Promise((resolve, reject) => {
    encountersDb!.insert(doc, (err: Error | null, newDoc: unknown) => {
      if (err) reject(err);
      else resolve(newDoc);
    });
  });
});

ipcMain.handle('db:update', async (_event, query: object, doc: object) => {
  if (!encountersDb) throw new Error('Database not opened');

  return new Promise((resolve, reject) => {
    encountersDb!.update(query, doc, {}, (err: Error | null, numberOfUpdated: number) => {
      if (err) reject(err);
      else resolve(numberOfUpdated);
    });
  });
});

ipcMain.handle('db:remove', async (_event, query: object) => {
  if (!encountersDb) throw new Error('Database not opened');

  return new Promise((resolve, reject) => {
    encountersDb!.remove(query, {}, (err: Error | null, numberOfRemoved: number) => {
      if (err) reject(err);
      else resolve(numberOfRemoved);
    });
  });
});

// --- Fixes ---

ipcMain.handle('fixes:open', async () => {
  const rootPath = store.get('root-path') as string;
  const fixesDir = path.join(rootPath, 'fixes');
  const backupDir = path.join(fixesDir, 'backups');
  const fixesFile = path.join(fixesDir, 'fixes.json');

  if (!fs.existsSync(fixesDir)) fs.mkdirSync(fixesDir);
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir);
  if (fs.existsSync(fixesFile)) {
    fs.copyFileSync(fixesFile, path.join(backupDir, `${Date.now()}.json`));
  }

  const ds = new DataStore({
    autoload: true,
    compareStrings: (a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase()),
    filename: fixesFile,
    timestampData: true,
  });
  await ds.autoloadPromise;
  fixesDb = ds;
});

ipcMain.handle('fixes:insert', async (_event, doc: object) => {
  if (!fixesDb) throw new Error('Fixes database not opened');

  return new Promise((resolve, reject) => {
    fixesDb!.insert(doc, (err: Error | null, newDoc: unknown) => {
      if (err) reject(err);
      else resolve(newDoc);
    });
  });
});

ipcMain.handle('fixes:remove', async (_event, id: string) => {
  if (!fixesDb) throw new Error('Fixes database not opened');

  return fixesDb.removeAsync({ _id: id }, {});
});

ipcMain.handle('fixes:getAll', async () => {
  const rootPath = store.get('root-path') as string;
  const fixesFile = path.join(rootPath, 'fixes', 'fixes.json');

  if (!fs.existsSync(fixesFile)) return [];

  // Use fixesDb if already open, otherwise open a temporary instance
  if (fixesDb) {
    return new Promise((resolve, reject) => {
      fixesDb!
        .find({})
        .sort({ createdAt: 1 })
        .exec((err: Error | null, docs: unknown[]) => {
          if (err) reject(err);
          else resolve(docs);
        });
    });
  }

  return reportingService.getFixes(fixesFile);
});

// --- Reporting ---

ipcMain.handle(
  'reporting:transform',
  async (
    event,
    {
      knownVersion,
      ...options
    }: {
      mapMrns?: boolean;
      fixMrns?: boolean;
      encounterTypes?: string[];
      reportedInterventionsOnly?: boolean;
      knownVersion?: string;
    },
  ) => {
    const rootPath = store.get('root-path') as string;
    // Read before the load, so a file that changes during it makes the next load read again
    const version = await reportingService.encounterDataVersion(rootPath);
    if (version === knownVersion) {
      return { version };
    }

    // A JSON string crosses IPC much faster than a structured clone of the array
    const json = await reportingService.transformJson({
      ...options,
      rootPath,
      cacheStore: reportCacheStore(),
      // only the fields reports read cross to the renderer
      rawFields: REPORT_FIELDS,
      onProgress: (progress) => event.sender.send('reporting:progress', progress),
    });
    return { version, json };
  },
);

// The interactive and Other reports' rows as Arrow bytes, which cross IPC as one copy and load
// straight into the renderer's DuckDB
ipcMain.handle(
  'reporting:rows',
  async (
    event,
    { rowOptions, knownVersion }: { rowOptions: ReportRowOptions; knownVersion?: string },
  ) => {
    const rootPath = store.get('root-path') as string;
    // Read before the load, so a file that changes during it makes the next load read again
    const version = await reportingService.encounterDataVersion(rootPath);
    if (version === knownVersion) {
      return { version };
    }

    const bytes = await reportingService.reportRows({
      rootPath,
      rowOptions,
      cacheStore: reportCacheStore(),
      onProgress: (progress) => event.sender.send('reporting:progress', progress),
    });
    return { version, bytes };
  },
);

// Saves a summary of where Other encounters' locations come from, holding no patient
// information, for a site to email; returns the file's path, or null when canceled
ipcMain.handle('diagnostics:saveOtherLocations', async (event, knownLocations: string[]) => {
  const rootPath = store.get('root-path') as string;
  const encounters = await reportingService.encountersOfType({
    rootPath,
    encounterType: 'other',
    cacheStore: reportCacheStore(),
  });
  const text = describeOtherLocations({
    encounters,
    knownLocations,
    appVersion: app.getVersion(),
    generatedAt: new Date(),
  });

  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win!, {
    defaultPath: path.join(app.getPath('desktop'), 'tracking-tool-location-diagnostics.txt'),
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (canceled || !filePath) {
    return null;
  }

  await fs.promises.writeFile(filePath, text, 'utf-8');
  log.info(`diagnostics: saved Other location diagnostics to ${filePath}`);
  return filePath;
});

// --- Find in page ---

ipcMain.handle('find:findInPage', (event, text: string, options?: Electron.FindInPageOptions) => {
  if (text) {
    event.sender.findInPage(text, options || {});
  }
});

ipcMain.handle('find:stop', (event) => {
  event.sender.stopFindInPage('clearSelection');
});

// --- Logging ---

ipcMain.on('log:debug', (_event, ...args: unknown[]) => log.debug(...args));
ipcMain.on('log:error', (_event, ...args: unknown[]) => log.error(...args));

// --- Shell ---

ipcMain.handle('shell:openExternal', (_event, url: string) => shell.openExternal(url));
ipcMain.handle('shell:openLogFile', () => shell.openPath(log.transports.file.getFile().path));
