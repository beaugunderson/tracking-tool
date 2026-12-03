import { act, fireEvent, render, screen } from '@testing-library/react';
import { AnnualGoalReport } from './AnnualGoalReport';
import { projectEncounter } from '../../../shared/report-fields';
import { transformEncounter } from '../../../shared/transform';
import { vi } from 'vitest';

const YEAR = new Date().getFullYear();

function encounter(username: string, encounterDate: string, score: string) {
  // only the fields the main process sends to reports
  return projectEncounter(
    transformEncounter({
      _id: `${username}-${encounterDate}`,
      username,
      encounterDate,
      encounterType: 'patient',
      timeSpent: '30',
      otherAssessment: true,
      phq: true,
      phqScore: score,
      suicidehomicide: true,
    }),
  );
}

const rowText = (name: string) =>
  Array.from(screen.getByText(name).closest('tr')!.cells).map((cell) => cell.textContent);

it('opens on the current year and switches to another', async () => {
  vi.mocked(window.trackingTool.reportTransform).mockResolvedValue({
    version: 'test',
    json: JSON.stringify([
      encounter('lindce2', `${YEAR}-01-15`, 'n/a'),
      encounter('birdre1', `${YEAR - 1}-02-15`, '10'),
    ]),
  });

  await act(async () => {
    render(<AnnualGoalReport />);
  });

  const zeros = (count: number) => Array.from({ length: count }, () => '0');

  expect(rowText('Caryn Stewart')).toEqual(['Caryn Stewart', '1', ...zeros(11), '1', '1']);
  expect(screen.queryByText('Rebekah Wyse')).not.toBeInTheDocument();

  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: String(YEAR - 1) }));
  });

  expect(rowText('Rebekah Wyse')).toEqual(['Rebekah Wyse', '0', '1', ...zeros(10), '1', '0']);
  expect(rowText('All social workers')).toEqual([
    'All social workers',
    '0',
    '1',
    ...zeros(10),
    '1',
    '0',
  ]);
  expect(screen.queryByText('Caryn Stewart')).not.toBeInTheDocument();
});
