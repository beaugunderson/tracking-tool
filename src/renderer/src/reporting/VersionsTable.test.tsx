import { act, render, screen } from '@testing-library/react';
import { VersionsTable } from './VersionsTable';
import { vi } from 'vitest';

it('lists who has the app open first, then who used it last, with their versions', async () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const session = {
    computer: 'PC',
    startedAt: minutesAgo(600),
    lastSeenAt: minutesAgo(1),
    closedAt: null,
  };

  vi.mocked(window.trackingTool.getAppVersion).mockResolvedValue('9.5.0');
  vi.mocked(window.trackingTool.sessionsGetAll).mockResolvedValue([
    { ...session, username: 'birdre1', version: '9.4.0', closedAt: minutesAgo(1) },
    { ...session, username: 'lindce2', version: '9.5.0', lastSeenAt: minutesAgo(3) },
  ]);

  await act(async () => {
    render(<VersionsTable />);
  });

  const rows = screen.getAllByRole('row').slice(1);
  expect(rows[0]).toHaveTextContent('Caryn Stewart9.5.0Open now');
  expect(rows[1]).toHaveTextContent('Rebekah Wyse9.4.0Last used');
  // behind the reader's version
  expect(screen.getByText('9.4.0')).toHaveClass('warning');
  expect(screen.getByText('9.5.0')).not.toHaveClass('warning');
});
