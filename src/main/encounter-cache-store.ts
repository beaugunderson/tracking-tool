import crypto from 'node:crypto';
import fs from 'node:fs';
import log from 'electron-log';
import path from 'node:path';

/** One encounters.json's parsed, migrated encounters, valid while its mtime and size match. */
export interface StoredEncounterFile {
  file: string;
  mtimeMs: number;
  size: number;
  /** The encounters as JSON, which the encounter workers parse. */
  json: string;
}

/** Where the encounter workers' parsed files are kept between app starts. */
export interface EncounterCacheStore {
  read(file: string): Promise<StoredEncounterFile | undefined>;
  write(entry: StoredEncounterFile): Promise<void>;
  /** Removes entries for encounter files that no longer exist. */
  prune(keep: string[]): Promise<void>;
}

/** Electron's safeStorage, or a stand-in for tests. */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Keeps each entry encrypted with the OS's per-user key (DPAPI on Windows, the keychain on
 * macOS), since entries hold every social worker's patient encounters. Without encryption it
 * stores nothing, and an entry that won't decrypt (another user's, or corrupt) is deleted.
 *
 * An entry is a JSON header line (file, mtimeMs, size), then the encounters' JSON, so reading one
 * checks it without parsing the encounters.
 */
export function encryptedEncounterCacheStore(
  directory: string,
  cipher: Cipher,
): EncounterCacheStore {
  const entryPath = (file: string) =>
    path.join(directory, `${crypto.createHash('sha256').update(file).digest('hex')}.bin`);

  return {
    async read(file) {
      const entry = entryPath(file);

      if (!cipher.isEncryptionAvailable() || !fs.existsSync(entry)) {
        return undefined;
      }

      try {
        const text = cipher.decryptString(await fs.promises.readFile(entry));
        const newline = text.indexOf('\n');
        if (newline === -1) {
          return undefined;
        }
        const header = JSON.parse(text.slice(0, newline)) as Omit<StoredEncounterFile, 'json'>;
        return header.file === file ? { ...header, json: text.slice(newline + 1) } : undefined;
      } catch (err) {
        log.warn(`encounter cache: discarding unreadable entry (${(err as Error).name})`);
        await fs.promises.rm(entry, { force: true });
        return undefined;
      }
    },

    async write({ json, ...header }) {
      if (!cipher.isEncryptionAvailable()) {
        return;
      }

      await fs.promises.mkdir(directory, { recursive: true });
      const entry = entryPath(header.file);
      const partial = `${entry}.partial`;
      await fs.promises.writeFile(
        partial,
        cipher.encryptString(`${JSON.stringify(header)}\n${json}`),
      );
      await fs.promises.rename(partial, entry);
    },

    async prune(keep) {
      if (!fs.existsSync(directory)) {
        return;
      }

      const kept = new Set(keep.map((file) => path.basename(entryPath(file))));

      for (const name of await fs.promises.readdir(directory)) {
        if (!kept.has(name)) {
          await fs.promises.rm(path.join(directory, name), { force: true });
        }
      }
    },
  };
}
