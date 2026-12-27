import type { Encounter } from './types';
import type { Fix } from '../../shared/fix';
import type { Session } from '../../shared/session';

interface TrackingToolAPI {
  // Sync constants
  readonly username: string;
  readonly platform: string;
  readonly pathSep: string;

  // App info
  getAppVersion(): Promise<string>;
  getAppPath(): Promise<string>;
  getOsName(): Promise<string>;
  getStorePath(): Promise<string>;

  // Config
  configGet(key: string): Promise<unknown>;
  configSet(key: string, value: unknown): Promise<void>;

  // Filesystem
  fsExists(filePath: string): Promise<boolean>;
  fsMkdir(dirPath: string): Promise<void>;
  fsCopyFile(src: string, dest: string): Promise<void>;

  // Dialog
  showOpenDialog(options: {
    buttonLabel?: string;
    defaultPath?: string;
    properties?: string[];
  }): Promise<{ canceled: boolean; filePaths: string[] }>;

  // Clipboard
  writeClipboard(text: string): Promise<void>;

  // Database
  dbOpen(username: string): Promise<void>;
  dbSearch(params: {
    encounterType?: string;
    patientNamePattern?: string;
    providerPattern?: string;
    encounterDate?: string;
    providenceMrn?: string;
    mrn?: string;
  }): Promise<Encounter[]>;
  dbFindAll(): Promise<Encounter[]>;
  dbInsert(doc: Encounter): Promise<Encounter>;
  dbUpdate(query: { _id: string }, doc: Encounter): Promise<number>;
  dbRemove(query: { _id: string }): Promise<number>;

  // Fixes
  fixesOpen(): Promise<void>;
  fixesInsert(doc: Fix): Promise<Fix>;
  fixesGetAll(): Promise<Fix[]>;
  /** Deletes one fix by its _id; returns how many were removed. */
  fixesRemove(id: string): Promise<number>;

  // Sessions
  /** Each person's last recorded use of the app, on each computer. */
  sessionsGetAll(): Promise<Session[]>;

  // Reporting
  /** `json` is left out when the data's version equals `knownVersion`. */
  reportTransform(options: {
    mapMrns?: boolean;
    fixMrns?: boolean;
    encounterTypes?: string[];
    /** Only the encounters the Intervention Report lists. */
    reportedInterventionsOnly?: boolean;
    knownVersion?: string;
  }): Promise<{ version: string; json?: string }>;
  /**
   * The interactive and Other reports' rows as Arrow IPC streams, one from each encounter worker
   * and together a table; `bytes` is left out when the data's version equals `knownVersion`.
   */
  reportRows(options: {
    rowOptions: {
      mentalHealthInterventions: string[];
      otherCategoryNames: Record<string, string>;
    };
    knownVersion?: string;
  }): Promise<{ version: string; bytes?: Uint8Array[] }>;
  /** Asks where to save, then writes; resolves to the file's path, or null when canceled. */
  saveOtherLocationDiagnostics(knownLocations: string[]): Promise<string | null>;
  onReportProgress(
    callback: (progress: { phase: string; current: number; total: number }) => void,
  ): () => void;

  // Find in page
  findInPage(text: string, options?: { forward?: boolean; findNext?: boolean }): Promise<void>;
  stopFindInPage(): Promise<void>;
  onFindResult(
    callback: (result: { activeMatchOrdinal: number; matches: number }) => void,
  ): () => void;
  onFindRequested(callback: () => void): () => void;

  // Logging (fire-and-forget)
  logDebug(...args: unknown[]): void;
  logError(...args: unknown[]): void;

  // Shell
  openExternal(url: string): Promise<void>;
  openLogFile(): Promise<string>;
}

declare global {
  interface Window {
    trackingTool: TrackingToolAPI;
  }
}

export {};
