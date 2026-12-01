import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { SupervisoryReport } from './SupervisoryReport';
import { transformEncounter } from '../../../shared/transform';
import { vi } from 'vitest';

function encounter(username: string, n: number) {
  return transformEncounter({
    _id: `${username}-${n}`,
    username,
    dateOfBirth: '1960-05-04',
    encounterDate: '2026-11-18',
    encounterType: 'patient',
    patientName: `Patient ${String(n).padStart(3, '0')}`,
    providenceMrn: `600${String(n).padStart(8, '0')}`,
    timeSpent: '75',
  });
}

async function renderReport(encounters: ReturnType<typeof encounter>[]) {
  vi.mocked(window.trackingTool.reportTransform).mockResolvedValue(JSON.stringify(encounters));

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

it('shows 100 patients at a time', async () => {
  await renderReport(Array.from({ length: 150 }, (_, n) => encounter('lindce2', n)));

  expect(bodyRows()).toHaveLength(100);

  await act(async () => {
    fireEvent.click(screen.getByText('Show more'));
  });

  expect(bodyRows()).toHaveLength(150);
  expect(screen.queryByText('Show more')).not.toBeInTheDocument();
});
