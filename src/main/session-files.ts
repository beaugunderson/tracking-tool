/**
 * Records who has the app open and which version, one small JSON file per person and computer in
 * `<root>/sessions/`. The files are information, not locks: nothing waits on them, each is written
 * only by the app it describes, and a failed write changes nothing for the person using the app.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Session } from '../shared/session';

const sessionsDirectory = (rootPath: string) => path.join(rootPath, 'sessions');

/** Records the session under its person and computer, replacing the last one from there. */
export function writeSession(rootPath: string, session: Session): void {
  const directory = sessionsDirectory(rootPath);
  const name = `${session.username}@${session.computer}`.replace(/[^\w.@-]/g, '_');

  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify(session), 'utf-8');
}

/** Every recorded session; a file caught mid-write or damaged is left out. */
export async function readSessions(rootPath: string): Promise<Session[]> {
  const directory = sessionsDirectory(rootPath);

  if (!fs.existsSync(directory)) {
    return [];
  }

  const names = (await fs.promises.readdir(directory)).filter((name) => name.endsWith('.json'));
  const sessions = await Promise.all(
    names.map(async (name) => {
      try {
        const text = await fs.promises.readFile(path.join(directory, name), 'utf-8');
        const session = JSON.parse(text) as Session;
        return session.username && session.lastSeenAt ? [session] : [];
      } catch {
        return [];
      }
    }),
  );

  return sessions.flat();
}
