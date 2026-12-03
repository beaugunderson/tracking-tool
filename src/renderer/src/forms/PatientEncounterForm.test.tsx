import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { addDays } from 'date-fns';
import { formatDatabase } from '../../../shared/date-utils';
import { INITIAL_VALUES, PatientEncounter, PatientEncounterForm } from './PatientEncounterForm';
import { omit } from 'lodash';
import { vi } from 'vitest';

function savedEncounter(overrides: Partial<PatientEncounter> = {}): PatientEncounter {
  return {
    ...INITIAL_VALUES(),
    _id: 'saved',
    clinic: 'Medical Oncology',
    dateOfBirth: '1960-05-04',
    diagnosisType: 'Benign',
    encounterDate: '2026-11-18',
    location: 'Ballard',
    md: ['Alassas, Mohamed'],
    patientName: 'Example, Pat',
    providenceMrn: '60000000000',
    timeSpent: '30',
    ...overrides,
  };
}

async function renderForm(encounter?: PatientEncounter) {
  const onComplete = vi.fn();

  await act(async () => {
    render(
      <PatientEncounterForm
        encounter={encounter}
        onCancel={vi.fn()}
        onComplete={onComplete}
        username="testuser"
      />,
    );
  });

  return onComplete;
}

/** An encounter saved before the psychosocial fields existed. */
const olderEncounter = () =>
  omit(savedEncounter(), [
    'psychosocialCompleted',
    'psychosocialCompletedDate',
  ]) as PatientEncounter;

const checkbox = () => document.querySelector<HTMLInputElement>('#input-psychosocial-completed')!;
const dateInput = () =>
  document.querySelector<HTMLInputElement>('#input-psychosocial-completed-date');

async function toggle() {
  await act(async () => {
    fireEvent.click(checkbox());
  });
}

async function enterDate(value: string) {
  await act(async () => {
    fireEvent.change(dateInput()!, { target: { value } });
  });
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByText('Save Encounter'));
  });
}

const savedValues = () => vi.mocked(window.trackingTool.dbUpdate).mock.calls[0][1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(window.trackingTool.dbUpdate).mockResolvedValue(1);
  vi.mocked(window.trackingTool.dbSearch).mockResolvedValue([]);
});

it('requires a date once psychosocial completed is checked', async () => {
  const onComplete = await renderForm(savedEncounter());

  expect(dateInput()).toBeNull();

  await toggle();
  expect(dateInput()).toHaveValue('');

  await save();
  await waitFor(() => expect(dateInput()!.closest('.field')).toHaveClass('error'));
  expect(window.trackingTool.dbUpdate).not.toHaveBeenCalled();

  await enterDate('2017-03-02');
  await save();

  await waitFor(() => expect(onComplete).toHaveBeenCalledWith());
  expect(savedValues()).toMatchObject({
    psychosocialCompleted: true,
    psychosocialCompletedDate: '2017-03-02',
  });
});

it('rejects a psychosocial date in the future', async () => {
  await renderForm(savedEncounter());

  await toggle();
  await enterDate(formatDatabase(addDays(new Date(), 1)));
  await save();

  await waitFor(() => expect(dateInput()!.closest('.field')).toHaveClass('error'));
  expect(window.trackingTool.dbUpdate).not.toHaveBeenCalled();
});

it('clears the psychosocial date when unchecked', async () => {
  const onComplete = await renderForm(
    savedEncounter({ psychosocialCompleted: true, psychosocialCompletedDate: '2026-10-01' }),
  );

  expect(dateInput()).toHaveValue('2026-10-01');

  await toggle();
  expect(dateInput()).toBeNull();

  await save();

  await waitFor(() => expect(onComplete).toHaveBeenCalledWith());
  expect(savedValues()).toMatchObject({
    psychosocialCompleted: false,
    psychosocialCompletedDate: '',
  });
});

it('saves an encounter that has no psychosocial fields', async () => {
  const onComplete = await renderForm(olderEncounter());

  expect(checkbox()).not.toBeChecked();

  await save();

  await waitFor(() => expect(onComplete).toHaveBeenCalledWith());
});

async function choosePatient(...encounters: PatientEncounter[]) {
  vi.mocked(window.trackingTool.dbSearch).mockResolvedValue(encounters);
  await renderForm();

  const search = document.querySelector<HTMLInputElement>('input.search')!;

  await act(async () => {
    fireEvent.change(search, { target: { value: 'Example' } });
  });

  const option = await screen.findByText('Example, Pat', { selector: '[role="option"] strong' });

  await act(async () => {
    fireEvent.click(option);
  });
}

it("carries the psychosocial date forward from the patient's most recent encounter", async () => {
  await choosePatient(
    savedEncounter({
      _id: 'newer',
      encounterDate: '2026-11-18',
      psychosocialCompleted: true,
      psychosocialCompletedDate: '2026-11-10',
    }),
    savedEncounter({
      _id: 'older',
      encounterDate: '2026-01-05',
      psychosocialCompleted: true,
      psychosocialCompletedDate: '2025-12-01',
    }),
  );

  await waitFor(() => expect(checkbox()).toBeChecked());
  expect(dateInput()).toHaveValue('2026-11-10');

  await enterDate('2026-11-20');
  expect(dateInput()).toHaveValue('2026-11-20');
});

it('starts unchecked for a patient whose encounters have no psychosocial fields', async () => {
  await choosePatient(olderEncounter());

  await waitFor(() => expect(checkbox()).toBeEnabled());
  expect(checkbox()).not.toBeChecked();
  expect(dateInput()).toBeNull();
});

const interventionInput = (fieldName: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${fieldName}"]`);

it('offers Behavioral Agreement and Safety Planning in place of Behavioral, Safety Plan', async () => {
  await renderForm();

  expect(interventionInput('behavioralAgreement')).not.toBeNull();
  expect(interventionInput('safetyPlanning')).not.toBeNull();
  expect(interventionInput('behavioralSafetyPlan')).toBeNull();
});

it('still shows Behavioral, Safety Plan on an entry saved with it', async () => {
  await renderForm(savedEncounter({ behavioralSafetyPlan: true }));

  expect(interventionInput('behavioralSafetyPlan')).toBeChecked();
  expect(screen.getByText('Behavioral, Safety Plan')).toBeInTheDocument();
});
