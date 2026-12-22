import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CrisisReport } from './CrisisReport';
import { projectEncounter, reportedInterventions } from '../../../shared/report-fields';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';
import { vi } from 'vitest';

function encounter(n: number, overrides: Partial<RawEncounter> = {}) {
  return transformEncounter({
    _id: `e${n}`,
    username: 'lindce2',
    encounterDate: `2026-01-${String((n % 28) + 1).padStart(2, '0')}`,
    encounterType: 'patient',
    timeSpent: '30',
    suicidehomicide: true,
    ...overrides,
  });
}

async function renderReport(encounters: ReturnType<typeof encounter>[]) {
  // the main process applies the report's selection
  vi.mocked(window.trackingTool.reportTransform).mockImplementation(async (options) => ({
    version: 'test',
    json: JSON.stringify(
      encounters
        .filter(
          (each) => !options.reportedInterventionsOnly || reportedInterventions(each).length > 0,
        )
        .map(projectEncounter),
    ),
  }));

  await act(async () => {
    render(<CrisisReport />);
  });
}

const bodyRows = () => within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row');

it('lists only encounters with a reported intervention, newest first', async () => {
  await renderReport([
    encounter(1, { encounterDate: '2026-01-05' }),
    encounter(2, { encounterDate: '2026-03-05', suicidehomicide: false, food: true }),
    encounter(3, { encounterDate: '2026-02-05', suicidehomicide: false, adultProtection: true }),
  ]);

  expect(bodyRows()).toHaveLength(2);
  expect(bodyRows()[0]).toHaveTextContent('02/05/2026');
  expect(bodyRows()[0]).toHaveTextContent('APS');
  expect(bodyRows()[1]).toHaveTextContent('Suicide/homicide');
});

it('shows 100 encounters at a time', async () => {
  await renderReport(Array.from({ length: 150 }, (_, n) => encounter(n)));

  expect(bodyRows()).toHaveLength(100);
  expect(screen.getByText('Showing 100 of 150 encounters')).toBeInTheDocument();

  await act(async () => {
    fireEvent.click(screen.getByText('Show more'));
  });

  expect(bodyRows()).toHaveLength(150);
  expect(screen.queryByText('Show more')).not.toBeInTheDocument();
});

it('shows the Providence MRN and no other MRN column', async () => {
  await renderReport([encounter(1, { mrn: '1001234567', providenceMrn: '60012345678' })]);

  const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
  expect(headers).toContain('Providence MRN');
  expect(headers).not.toContain('MRN');
  expect(bodyRows()[0]).toHaveTextContent('60012345678');
  expect(bodyRows()[0]).not.toHaveTextContent('1001234567');
});
