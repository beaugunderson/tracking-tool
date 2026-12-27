/** One person's copy of the app on one computer, as last recorded in `<root>/sessions/`. */
export interface Session {
  username: string;
  computer: string;
  version: string;
  /** Times are ISO 8601. */
  startedAt: string;
  /** Rewritten every SESSION_HEARTBEAT_MS while the app is open. */
  lastSeenAt: string;
  /** When the app was closed; null while it's open, or when it ended without closing. */
  closedAt: string | null;
}

export const SESSION_HEARTBEAT_MS = 5 * 60 * 1000;

/**
 * Whether the app is open now. One that crashed, or whose computer slept or lost the shared
 * drive, never records closing, so it counts as open only until it misses a few heartbeats.
 */
export function isOpen(session: Session, now: Date): boolean {
  return (
    session.closedAt === null &&
    now.getTime() - new Date(session.lastSeenAt).getTime() < 3 * SESSION_HEARTBEAT_MS
  );
}
