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

it('marks psychosocial completed until it is checked, without stopping a save', async () => {
  const onComplete = await renderForm(savedEncounter());
  const field = () => checkbox().closest('.field');

  expect(field()).toHaveClass('needs-attention');
  await toggle();
  expect(field()).not.toHaveClass('needs-attention');
  await toggle();
  expect(field()).toHaveClass('needs-attention');

  await save();
  await waitFor(() => expect(onComplete).toHaveBeenCalledWith());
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

/** Adds a patient nobody has tracked, then types in `providenceMrn`. */
async function addPatientWithMrn(providenceMrn: string, existing: PatientEncounter[]) {
  await renderForm();

  const search = document.querySelector<HTMLInputElement>('input.search')!;
  await act(async () => {
    fireEvent.change(search, { target: { value: 'Newname, Ned' } });
  });
  await act(async () => {
    fireEvent.click(await screen.findByText('Newname, Ned', { selector: '[role="option"] b' }));
  });

  vi.mocked(window.trackingTool.dbSearch).mockResolvedValue(existing);
  await act(async () => {
    fireEvent.change(document.querySelector('#input-providence-mrn')!, {
      target: { value: providenceMrn },
    });
  });
}

const fieldValue = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!.value;

it('offers to switch a new patient to the one already tracked with the MRN typed in', async () => {
  await addPatientWithMrn('60000000000', [savedEncounter({ dateOfBirth: '1960-05-04' })]);

  expect(vi.mocked(window.trackingTool.dbSearch)).toHaveBeenLastCalledWith({
    encounterType: 'Patient',
    providenceMrn: '60000000000',
  });
  expect(screen.getByText(/with this MRN before/)).toHaveTextContent(
    "You've tracked Example, Pat (born 05/04/1960) with this MRN before.",
  );

  await act(async () => {
    fireEvent.click(screen.getByText('Switch to Example, Pat'));
  });

  expect(screen.queryByText(/with this MRN before/)).not.toBeInTheDocument();
  expect(document.querySelector('[role="combobox"] .divider.text')).toHaveTextContent(
    'Example, Pat',
  );
  expect(fieldValue('input-date-of-birth')).toBe('1960-05-04');
});

it('keeps the new patient when asked, and does not ask again for that MRN', async () => {
  await addPatientWithMrn('60000000000', [savedEncounter()]);

  await act(async () => {
    fireEvent.click(screen.getByText('Keep the new patient'));
  });

  expect(screen.queryByText(/with this MRN before/)).not.toBeInTheDocument();
  expect(fieldValue('input-providence-mrn')).toBe('60000000000');

  await act(async () => {
    fireEvent.change(document.querySelector('#input-providence-mrn')!, {
      target: { value: '6000000000' },
    });
  });
  await act(async () => {
    fireEvent.change(document.querySelector('#input-providence-mrn')!, {
      target: { value: '60000000000' },
    });
  });

  expect(screen.queryByText(/with this MRN before/)).not.toBeInTheDocument();
});

it('does not ask when the MRN belongs to nobody tracked', async () => {
  await addPatientWithMrn('60000000009', []);

  expect(screen.queryByText(/with this MRN before/)).not.toBeInTheDocument();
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
