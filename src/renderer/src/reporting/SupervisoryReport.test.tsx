import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { projectEncounter } from '../../../shared/report-fields';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';
import { SupervisoryReport } from './SupervisoryReport';
import { vi } from 'vitest';

function encounter(username: string, n: number, overrides: Partial<RawEncounter> = {}) {
  return transformEncounter({
    _id: `${username}-${n}-${String(overrides.encounterDate)}`,
    username,
    dateOfBirth: '1960-05-04',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    patientName: `Patient ${String(n).padStart(3, '0')}`,
    providenceMrn: `600${String(n).padStart(8, '0')}`,
    timeSpent: '75',
    ...overrides,
  });
}

async function renderReport(encounters: ReturnType<typeof encounter>[]) {
  // only the fields the main process sends to reports
  vi.mocked(window.trackingTool.reportTransform).mockResolvedValue({
    version: 'test',
    json: JSON.stringify(encounters.map(projectEncounter)),
  });

  await act(async () => {
    render(<SupervisoryReport />);
  });
}

const bodyRows = () => within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row');

it('filters the patients by social worker', async () => {
  await renderReport([encounter('lindce2', 1), encounter('birdre1', 1), encounter('birdre1', 2)]);

  expect(bodyRows()).toHaveLength(2);
  expect(bodyRows()[0]).toHaveTextContent('2h 30m');

  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: 'Caryn Stewart' }));
  });

  expect(bodyRows()).toHaveLength(1);
  expect(bodyRows()[0]).toHaveTextContent('Patient 001');
  expect(bodyRows()[0]).toHaveTextContent('1h 15m');
});

it('sorts by encounters or total time when their headers are clicked', async () => {
  const visit = (n: number, encounterDate: string, timeSpent: string) =>
    encounter('lindce2', n, { encounterDate, timeSpent });
  await renderReport([
    visit(1, '2026-11-01', '10'),
    visit(1, '2026-11-02', '10'),
    visit(2, '2026-11-03', '90'),
    visit(3, '2026-10-01', '20'),
    visit(3, '2026-10-02', '20'),
    visit(3, '2026-10-03', '20'),
  ]);
  const names = () => bodyRows().map((row) => (row as HTMLTableRowElement).cells[1].textContent);

  expect(names()).toEqual(['Patient 002', 'Patient 001', 'Patient 003']);

  fireEvent.click(screen.getByText('Encounters'));
  expect(names()).toEqual(['Patient 003', 'Patient 001', 'Patient 002']);

  fireEvent.click(screen.getByText('Encounters'));
  expect(names()).toEqual(['Patient 002', 'Patient 001', 'Patient 003']);

  fireEvent.click(screen.getByText('Total Time'));
  expect(names()).toEqual(['Patient 002', 'Patient 003', 'Patient 001']);

  fireEvent.click(screen.getByText('Last Encounter'));
  expect(names()).toEqual(['Patient 002', 'Patient 001', 'Patient 003']);
});

it('shows who saw each patient and when their psychosocial was completed', async () => {
  await renderReport([
    encounter('lindce2', 1, {
      psychosocialCompleted: true,
      psychosocialCompletedDate: '11/02/2026',
    }),
    encounter('birdre1', 1, { encounterDate: '2026-11-19' }),
  ]);

  expect(bodyRows()[0]).toHaveTextContent('Rebekah Wyse, Caryn Stewart');
  expect(bodyRows()[0]).toHaveTextContent('11/02/2026');
});

it('lists the latest entered of a day first, and every psychosocial date', async () => {
  await renderReport([
    encounter('lindce2', 1, { createdAt: { $$date: Date.UTC(2026, 10, 18, 9) } }),
    encounter('lindce2', 2, {
      createdAt: { $$date: Date.UTC(2026, 10, 18, 14) },
      psychosocialCompleted: true,
      psychosocialCompletedDate: '2026-11-18',
    }),
    encounter('lindce2', 2, {
      encounterDate: '2026-03-02',
      psychosocialCompleted: true,
      psychosocialCompletedDate: '2026-03-02',
    }),
  ]);

  expect(bodyRows()[0]).toHaveTextContent('Patient 002');
  expect(bodyRows()[0]).toHaveTextContent('11/18/2026, 03/02/2026');
  expect(bodyRows()[1]).toHaveTextContent('Patient 001');
});

it('shows 100 patients at a time', async () => {
  await renderReport(Array.from({ length: 150 }, (_, n) => encounter('lindce2', n)));

  expect(bodyRows()).toHaveLength(100);

  await act(async () => {
    fireEvent.click(screen.getByText('Show more'));
  });

  expect(bodyRows()).toHaveLength(150);
  expect(screen.queryByText('Show more')).not.toBeInTheDocument();
});
