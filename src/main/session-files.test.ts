import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isOpen, type Session } from '../shared/session';
import { readSessions, writeSession } from './session-files';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-'));
});

const session = (overrides: Partial<Session> = {}): Session => ({
  username: 'lindce2',
  computer: 'SCI-PC-1',
  version: '9.4.0',
  startedAt: '2026-12-26T16:00:00.000Z',
  lastSeenAt: '2026-12-26T16:00:00.000Z',
  closedAt: null,
  ...overrides,
});

it('reads no sessions before any are recorded', async () => {
  expect(await readSessions(root)).toEqual([]);
});

it('keeps one session per person and computer, the latest', async () => {
  writeSession(root, session({ version: '9.3.0' }));
  writeSession(root, session());
  writeSession(root, session({ computer: 'Laptop / 2' }));
  writeSession(root, session({ username: 'birdre1' }));

  const sessions = await readSessions(root);
  expect(sessions.map(({ username, computer, version }) => [username, computer, version])).toEqual(
    expect.arrayContaining([
      ['lindce2', 'SCI-PC-1', '9.4.0'],
      ['lindce2', 'Laptop / 2', '9.4.0'],
      ['birdre1', 'SCI-PC-1', '9.4.0'],
    ]),
  );
  expect(sessions).toHaveLength(3);
});

it('leaves out damaged files', async () => {
  writeSession(root, session());
  fs.writeFileSync(path.join(root, 'sessions', 'half.json'), '{"username": "bi');

  expect(await readSessions(root)).toEqual([session()]);
});

it('counts an app as open until it closes or misses its heartbeats', () => {
  const soon = new Date('2026-12-26T16:06:00.000Z');

  expect(isOpen(session(), soon)).toBe(true);
  expect(isOpen(session({ closedAt: '2026-12-26T16:05:00.000Z' }), soon)).toBe(false);
  expect(isOpen(session(), new Date('2026-12-26T17:00:00.000Z'))).toBe(false);
});
