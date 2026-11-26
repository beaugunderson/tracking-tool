import crypto from 'node:crypto';
import fs from 'node:fs';
import log from 'electron-log';
import path from 'node:path';
import { type RawEncounter } from '../shared/transform';

/** One encounters.json's parsed, migrated encounters, valid while its mtime and size match. */
export interface CachedEncounterFile {
  file: string;
  mtimeMs: number;
  size: number;
  encounters: RawEncounter[];
}

/** Where transform keeps parsed encounter files between app starts. */
export interface EncounterCacheStore {
  read(file: string): Promise<CachedEncounterFile | undefined>;
  write(entry: CachedEncounterFile): Promise<void>;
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
        const cached = JSON.parse(
          cipher.decryptString(await fs.promises.readFile(entry)),
        ) as CachedEncounterFile;
        return cached.file === file ? cached : undefined;
      } catch (err) {
        log.warn(`encounter cache: discarding unreadable entry (${(err as Error).name})`);
        await fs.promises.rm(entry, { force: true });
        return undefined;
      }
    },

    async write(cached) {
      if (!cipher.isEncryptionAvailable()) {
        return;
      }

      await fs.promises.mkdir(directory, { recursive: true });
      const entry = entryPath(cached.file);
      const partial = `${entry}.partial`;
      await fs.promises.writeFile(partial, cipher.encryptString(JSON.stringify(cached)));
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
