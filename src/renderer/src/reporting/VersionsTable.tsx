import { format } from 'date-fns';
import { isOpen, type Session } from '../../../shared/session';
import { orderBy } from 'lodash';
import { Table } from 'semantic-ui-react';
import { useEffect, useState } from 'react';
import { usernameToName } from '../../../shared/usernames';

const formatTime = (time: string) => format(new Date(time), 'MM/dd/yyyy h:mm a');

/** Who has the app open and which version each person last ran, open ones first. */
export function VersionsTable() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentVersion, setCurrentVersion] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    Promise.all([window.trackingTool.sessionsGetAll(), window.trackingTool.getAppVersion()])
      .then(([all, version]) => {
        setSessions(all);
        setCurrentVersion(version);
      })
      .catch(() => setFailed(true));
  }, []);

  const now = new Date();
  const ordered = orderBy(sessions, [(each) => isOpen(each, now), 'lastSeenAt'], ['desc', 'desc']);

  return (
    <>
      <h2>Versions in use</h2>

      {failed && <p>The list of versions couldn&apos;t be read from the shared drive.</p>}

      <p>
        The version each person last opened, on each computer. Highlighted versions differ from
        yours ({currentVersion}). People on 9.3.0 or earlier aren&apos;t listed.
      </p>

      <Table className="versions" compact>
        <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Name</Table.HeaderCell>
            <Table.HeaderCell>Version</Table.HeaderCell>
            <Table.HeaderCell>Status</Table.HeaderCell>
            <Table.HeaderCell>Opened</Table.HeaderCell>
            <Table.HeaderCell>Computer</Table.HeaderCell>
          </Table.Row>
        </Table.Header>

        <Table.Body>
          {ordered.map((session) => (
            <Table.Row key={`${session.username}@${session.computer}`}>
              <Table.Cell>{usernameToName(session.username)}</Table.Cell>
              <Table.Cell warning={session.version !== currentVersion}>
                {session.version}
              </Table.Cell>
              <Table.Cell>
                {isOpen(session, now)
                  ? 'Open now'
                  : `Last used ${formatTime(session.closedAt ?? session.lastSeenAt)}`}
              </Table.Cell>
              <Table.Cell>{formatTime(session.startedAt)}</Table.Cell>
              <Table.Cell>{session.computer}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </>
  );
}
