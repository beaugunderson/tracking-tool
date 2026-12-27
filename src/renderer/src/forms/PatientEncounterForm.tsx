import './form.css';
import Debug from 'debug';
import Mousetrap from 'mousetrap';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ageInYears, formatDatabase, formatDisplay, parseDate } from '../../../shared/date-utils';
import { chain, isEmpty, isNaN, maxBy, pick } from 'lodash';
import {
  Checkbox,
  Confirm,
  Divider,
  Dropdown,
  Form,
  Grid,
  Header,
  Input,
  Ref,
} from 'semantic-ui-react';
import { DIAGNOSES, STAGES } from '../options';
import { DOCTORS, isInactive } from '../doctors';
import {
  EncounterClinicField,
  EncounterDateField,
  EncounterLocationField,
  EncounterTimeSpentField,
  LEGACY_NUMBER_OF_TASKS,
  SubmitButtons,
  today,
} from '../shared-fields';
import { EncounterFormProps, Intervention } from '../types';
import { FIRST_TRACKING_DATE, OLDEST_POSSIBLE_AGE } from '../constants';
import {
  formatDistanceToNowStrict,
  isAfter,
  isBefore,
  startOfDay,
  subDays,
  subYears,
} from 'date-fns';
import { FormikErrors, useFormik } from 'formik';
import { InfoButton } from '../InfoButton';
import {
  initialInterventionValues,
  InitialInterventionValues,
  interventionGroups,
  interventionOptions,
} from '../patient-interventions';
import { InterventionField, ScoredInterventionField } from '../components/InterventionField';
import { isMultipleOfFive, TIME_SPENT_MULTIPLE_ERROR } from '../../../shared/time-spent';

const debug = Debug('tracking-tool:patient-encounter-form');

const DOCTOR_OPTIONS = DOCTORS.map((doctor) => pick(doctor, ['text', 'value']));

export type PatientEncounter = InitialInterventionValues & {
  _id?: string;
  username?: string;

  clinic: string;
  dateOfBirth: string;
  // Present on historical encounters only; never shown or edited
  diagnosisFreeText?: string;
  diagnosisStage: string;
  diagnosisType: string;
  encounterDate: string;
  encounterType: 'community' | 'patient' | 'other' | 'staff';
  limitedEnglishProficiency: boolean;
  location: string;
  md: string[];
  mrn: string;
  numberOfTasks: string;
  patientName: string;
  providenceMrn: string;
  psychosocialCompleted: boolean;
  psychosocialCompletedDate: string;
  timeSpent: string;
  transplant: boolean;
};

export const INITIAL_VALUES = (): PatientEncounter => ({
  clinic: '',
  dateOfBirth: '',
  diagnosisStage: '',
  diagnosisType: '',
  encounterDate: today(),
  encounterType: 'patient',
  limitedEnglishProficiency: false,
  location: '',
  md: [],
  mrn: '',
  numberOfTasks: LEGACY_NUMBER_OF_TASKS,
  patientName: '',
  providenceMrn: '',
  psychosocialCompleted: false,
  psychosocialCompletedDate: '',
  timeSpent: '',
  transplant: false,

  ...initialInterventionValues,
});

const NUMERIC_FIELDS = ['timeSpent'];

const REQUIRED_FIELDS = [
  'clinic',
  'dateOfBirth',
  'diagnosisType',
  'encounterDate',
  'location',
  'md',
  'patientName',
];

const SCORED_FIELDS = ['phq', 'gad', 'moca'];

const docToOption = (doc: PatientEncounter) => {
  const _today = startOfDay(new Date());
  const yesterday = subDays(_today, 1);

  const parsedEncDate = parseDate(doc.encounterDate);
  let relativeTime: string;

  if (parsedEncDate && formatDatabase(parsedEncDate) === formatDatabase(_today)) {
    relativeTime = 'today';
  } else if (parsedEncDate && formatDatabase(parsedEncDate) === formatDatabase(yesterday)) {
    relativeTime = 'yesterday';
  } else if (parsedEncDate) {
    relativeTime = formatDistanceToNowStrict(parsedEncDate, { addSuffix: true });
  } else {
    relativeTime = '';
  }

  const dateOfBirth = parseDate(doc.dateOfBirth);
  const formattedDateOfBirth = dateOfBirth ? formatDisplay(dateOfBirth) : '';

  return {
    // displayed in the search results as a row
    content: (
      <>
        <strong>{doc.patientName}</strong>{' '}
        <span className="date-of-birth">{formattedDateOfBirth}</span>{' '}
        <span className="relative-time">{relativeTime}</span>
      </>
    ),

    // the doc itself, so we can auto-fill
    'data-encounter': doc,

    // store the patient name separately for easy access in the onChange handler
    'data-patient-name': doc.patientName,

    // specify a key since Semantic uses the value otherwise and it may not be unique
    key:
      doc._id ||
      `${doc.patientName}-${doc.mrn || 'none'}-${doc.providenceMrn || 'none'}-${doc.dateOfBirth}`,

    // the text that's searched by the Dropdown as we type; we add DOB so we can add patients with
    // duplicate names; this is also what's displayed in the Dropdown on change
    text: (
      <>
        {doc.patientName} <input type="hidden" value={doc.dateOfBirth} />
      </>
    ),

    // note: the value is handled by indexValues and becomes the array index of the option
  };
};

const STAGE_LABEL_CONTENT = (
  <>
    Select <strong>Unknown</strong> if cancer has not yet been staged, then change your selection
    on the next encounter after staging is complete. Select <strong>Early</strong> if cancer is
    Stage 0-2. Select <strong>Advanced</strong> if cancer is Stage 3-4, has metastases, is
    described as locally advanced or end-stage, or if the cancer remains of unknown primary after
    staging is complete
  </>
);

const STAGE_LABEL = (
  <label>
    Initial Stage <InfoButton content={STAGE_LABEL_CONTENT} />
  </label>
);

const MD_LABEL = (
  <label>
    Provider{' '}
    <InfoButton
      content="Input multiple providers as appropriate. The first provider listed should be the primary provider associated with that day's encounter, which will most often be the medical oncologist. If responding to a radiation distress screen or seeing a patient in Palliative Care, list the radiation oncologist or palliative care provider as primary, and list the medical oncologist (if there is one) as secondary. Be sure to update the provider as needed for subsequent visits. &ldquo;Unassigned&rdquo; is an option that should be selected only on rare occasions&mdash;consider whether a radiation oncologist or &ldquo;Community&rdquo; encounter are more appropriate"
      wide="very"
    />
  </label>
);

const LIMITED_ENGLISH_PROFICIENCY_LABEL = (
  <label>
    Limited-English proficiency (LEP){' '}
    <InfoButton content="Mark this for patients with limited-English proficiency that require use of an interpreter" />
  </label>
);

const TRANSPLANT_LABEL = (
  <label>
    Transplant patient{' '}
    <InfoButton content="Mark this for patients who have been referred to the BMT coordinator for consideration of transplant or CAR-T" />
  </label>
);

function indexValues<T extends Record<string, unknown>>(values: T[]) {
  return values.map((value, i) => ({ ...value, value: `${i}` }));
}

type PatientEncounterFormProps = {
  encounter?: PatientEncounter;
  username: string;
} & EncounterFormProps;

type PatientOption = Record<string, unknown> & {
  value: string;
};

/** A whole MRN, as validation requires it. */
const MRN_PATTERNS = {
  providenceMrn: /^600\d{8}$/,
  mrn: /^100\d{7}$/,
};

function formatDateOfBirth(doc: PatientEncounter) {
  const parsed = parseDate(doc.dateOfBirth);
  return parsed ? formatDisplay(parsed) : doc.dateOfBirth;
}

const RE_NUMERIC = /^\d+$/;
const isNumeric = (string: string) => RE_NUMERIC.test(string);

function UnwrappedPatientEncounterForm({
  encounter,
  onCancel,
  onComplete,
  username,
}: PatientEncounterFormProps) {
  const patientNameRef = useRef<HTMLElement | null>(null);
  const dateOfBirthRef = useRef<HTMLElement | null>(null);

  const [activeInfoButton, setActiveInfoButton] = useState<string | null>(null);
  const [confirmingInactiveMd, setConfirmingInactiveMd] = useState(false);
  const [patientNameIndex, setPatientNameIndex] = useState('');
  const [loadingSearchOptions, setLoadingSearchOptions] = useState(false);
  const [patientOptions, setPatientOptions] = useState<PatientOption[]>([]);

  const formik = useFormik<PatientEncounter>({
    initialValues: encounter
      ? {
          ...encounter,
          dateOfBirth: (() => {
            const d = parseDate(encounter.dateOfBirth);
            return d ? formatDisplay(d) : encounter.dateOfBirth;
          })(),
        }
      : INITIAL_VALUES(),

    validate: (values) => {
      const errors: FormikErrors<PatientEncounter> = {};

      if (values.diagnosisType === 'Malignant') {
        if (!values.diagnosisStage) {
          errors.diagnosisStage = 'Diagnosis stage is required';
        }
      }

      SCORED_FIELDS.forEach((field) => {
        const scoredFieldName = `${field}Score`;

        if (
          values[field] &&
          !isNumeric(values[scoredFieldName]) &&
          values[scoredFieldName].toLowerCase() !== 'n/a'
        ) {
          errors[scoredFieldName] = 'Score is required';
        }
      });

      if (values.mrn && !MRN_PATTERNS.mrn.test(values.mrn)) {
        errors.mrn = 'If Swedish MRN is provided it must start with 100 followed by 7 digits';
      }

      if (!MRN_PATTERNS.providenceMrn.test(values.providenceMrn)) {
        errors.providenceMrn =
          'Providence MRN is required and must start with 600 followed by 8 digits';
      }

      NUMERIC_FIELDS.forEach((field) => {
        if (!isNumeric(values[field])) {
          errors[field] = 'Must be a valid number';
        }
      });

      REQUIRED_FIELDS.forEach((field) => {
        if (isEmpty(values[field])) {
          errors[field] = 'This field is required';
        }
      });

      const parsedEncounterDate = parseDate(values.encounterDate);

      if (!parsedEncounterDate) {
        errors.encounterDate = 'Must be a valid date';
      } else if (isAfter(parsedEncounterDate, new Date())) {
        errors.encounterDate = 'Must be today or before';
      } else if (isBefore(parsedEncounterDate, FIRST_TRACKING_DATE)) {
        errors.encounterDate = 'Must be on or newer than 12/01/2018';
      }

      if (values.psychosocialCompleted) {
        const parsedPsychosocialDate = parseDate(values.psychosocialCompletedDate);

        if (!parsedPsychosocialDate) {
          errors.psychosocialCompletedDate = 'Must be a valid date';
        } else if (isAfter(parsedPsychosocialDate, new Date())) {
          errors.psychosocialCompletedDate = 'Must be today or before';
        }
      }

      const parsedDateOfBirth = parseDate(values.dateOfBirth);

      if (!parsedDateOfBirth) {
        errors.dateOfBirth = 'Must be a valid date';
      } else if (isAfter(parsedDateOfBirth, new Date())) {
        errors.dateOfBirth = 'Must be in the past';
      } else if (
        values.encounterDate &&
        parsedEncounterDate &&
        isBefore(parsedDateOfBirth, subYears(parsedEncounterDate, OLDEST_POSSIBLE_AGE))
      ) {
        errors.dateOfBirth = 'Must be younger than 117 years old';
      }

      if (!errors.timeSpent && !isMultipleOfFive(values.timeSpent)) {
        errors.timeSpent = TIME_SPENT_MULTIPLE_ERROR;
      }

      return errors;
    },

    onSubmit: async (values, { setSubmitting }) => {
      try {
        if (encounter) {
          const numAffected = await window.trackingTool.dbUpdate({ _id: encounter._id }, values);
          if (numAffected !== 1) {
            return onComplete(new Error('Failed to update encounter'));
          }
          return onComplete();
        }

        const parsedDob = parseDate(values.dateOfBirth);
        await window.trackingTool.dbInsert({
          ...values,
          dateOfBirth: parsedDob ? formatDatabase(parsedDob) : values.dateOfBirth,
          patientName: values.patientName.trim(),
        });
        setSubmitting(false);
        onComplete();
      } catch (err) {
        onComplete(err as Error);
      }
    },
  });

  const {
    dirty,
    errors,
    isSubmitting,
    isValid,
    setFieldTouched,
    setFieldValue,
    setValues,
    submitForm,
    touched,
    validateForm,
    values,
  } = formik;

  const setSearchEncounterList = useCallback(async (searchQuery: string) => {
    setLoadingSearchOptions(true);

    const docs = (await window.trackingTool.dbSearch({
      encounterType: 'Patient',
      patientNamePattern: searchQuery || undefined,
    })) as PatientEncounter[];

    // get the most recent encounter for each patient matching the query,
    // sorted by patient name
    const options = chain(docs)
      .sortBy('encounterDate')
      .reverse()
      .uniqBy((doc) => doc.providenceMrn || doc.mrn)
      .sortBy('patientName')
      .map(docToOption)
      .value();

    setLoadingSearchOptions(false);
    setPatientOptions(indexValues(options));
  }, []);

  const setInitialEncounterList = useCallback(() => {
    // if we're editing an encounter then set the state to contain only the encounter's patient
    if (encounter) {
      setPatientOptions([
        {
          content: encounter.patientName,
          encounter: null,
          text: encounter.patientName,
          value: '0',
        },
      ]);
      setPatientNameIndex('0');
      return;
    }

    setSearchEncounterList('');
  }, [encounter, setSearchEncounterList]);

  const updatePatientIndexAndValue = useCallback(
    (index: string, enc: PatientEncounter, patientName: string) => {
      // this is faster than calling setFieldValue multiple times
      setValues({
        ...values,
        patientName,
        mrn: enc.mrn || '',
        providenceMrn: enc.providenceMrn || '',
        dateOfBirth: enc.dateOfBirth,
        clinic: enc.clinic,
        limitedEnglishProficiency: !!enc.limitedEnglishProficiency,
        location: enc.location,
        md: enc.md,
        diagnosisType: enc.diagnosisType,
        diagnosisStage: enc.diagnosisStage,
        psychosocialCompleted: !!enc.psychosocialCompleted,
        psychosocialCompletedDate: enc.psychosocialCompletedDate || '',
        transplant: !!enc.transplant,
      });

      // HACK: validateForm does run automatically after setValues but for some reason it doesn't
      // contain the newest values at that point, so this is a hack to run it again the next time
      // through the event loop... it does result in a brief flash of red on the Patient field.
      setTimeout(() => validateForm());

      setPatientNameIndex(index);
    },
    [setValues, values, validateForm],
  );

  const clearForm = useCallback(() => {
    setValues(INITIAL_VALUES());
    setPatientNameIndex('');
  }, [setValues]);

  useEffect(() => {
    Mousetrap.bind('ctrl+backspace', clearForm);

    if (!encounter && patientNameRef.current) {
      const input = patientNameRef.current.querySelector('input');

      if (input) {
        input.focus();
      }
    }

    if (dateOfBirthRef.current) {
      const input = dateOfBirthRef.current.querySelector('input');
      const body = document.querySelector('body');

      if (!input || !body) {
        return () => Mousetrap.unbind('ctrl+backspace');
      }

      // pasting into a date field requires a global handler as a workaround
      const pasteHandler = (e: ClipboardEvent) => {
        if (document.activeElement !== input) {
          return;
        }

        e.preventDefault();
        e.stopPropagation();

        const value = e.clipboardData && e.clipboardData.getData('text');

        if (!value) {
          return;
        }

        const date = parseDate(value);

        if (!date) {
          return;
        }

        setFieldValue('dateOfBirth', formatDisplay(date));
      };

      body.addEventListener('paste', pasteHandler);

      return () => {
        Mousetrap.unbind('ctrl+backspace');
        body.removeEventListener('paste', pasteHandler);
      };
    }

    return () => Mousetrap.unbind('ctrl+backspace');
    // Run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    debug('render %o', { values, patientNameIndex, activeInfoButton });
  });

  const handleBlur = useCallback(
    (e: React.FocusEvent, data?: { name: string }) =>
      setFieldTouched((data && data.name) || (e.target as HTMLInputElement).name, true),
    [setFieldTouched],
  );

  const handleChange = useCallback(
    (
      _e: React.SyntheticEvent,
      data: { name?: string; value?: string | string[] | boolean; checked?: boolean },
    ) => setFieldValue(data.name!, data.value !== undefined ? data.value : data.checked),
    [setFieldValue],
  );

  const handleChangeTrimmed = useCallback(
    (_e: React.SyntheticEvent, data: { name?: string; value?: string }) =>
      setFieldValue(data.name!, (data.value || '').trim()),
    [setFieldValue],
  );

  // a patient this user already tracked, whose MRN was just typed in for a new patient
  const [existingPatient, setExistingPatient] = useState<PatientEncounter | null>(null);
  const [declinedMrns] = useState(() => new Set<string>());

  const isNewPatient =
    !encounter &&
    Boolean(values.patientName) &&
    !patientOptions[Number(patientNameIndex)]?.['data-encounter'];

  const handleMrnChange = useCallback(
    async (e: React.SyntheticEvent, data: { name?: string; value?: string }) => {
      handleChangeTrimmed(e, data);

      const field = data.name as 'mrn' | 'providenceMrn';
      const value = (data.value || '').trim();

      if (!isNewPatient || !MRN_PATTERNS[field].test(value) || declinedMrns.has(value)) {
        return;
      }

      const docs = (await window.trackingTool.dbSearch({
        encounterType: 'Patient',
        [field]: value,
      })) as PatientEncounter[];
      const latest = maxBy(docs, 'encounterDate');

      if (latest) {
        setExistingPatient(latest);
      }
    },
    [handleChangeTrimmed, isNewPatient, declinedMrns],
  );

  const keepNewPatient = useCallback(() => {
    if (existingPatient) {
      declinedMrns.add(values.providenceMrn).add(values.mrn);
    }
    setExistingPatient(null);
  }, [existingPatient, declinedMrns, values.providenceMrn, values.mrn]);

  const switchToExistingPatient = useCallback(() => {
    if (!existingPatient) {
      return;
    }

    // the existing patient replaces the one just added
    setPatientOptions((options) =>
      indexValues([
        docToOption(existingPatient),
        ...options.filter((option) => option.value !== patientNameIndex),
      ]),
    );
    updatePatientIndexAndValue('0', existingPatient, existingPatient.patientName);
    setExistingPatient(null);
  }, [existingPatient, patientNameIndex, updatePatientIndexAndValue]);

  const handleLocationChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: string | string[] | boolean }) => {
      setFieldValue('location', data.value);
      setFieldValue('clinic', '');
    },
    [setFieldValue],
  );

  const handlePsychosocialCompletedChange = useCallback(
    (_e: React.SyntheticEvent, data: { checked?: boolean }) =>
      setValues({
        ...values,
        psychosocialCompleted: !!data.checked,
        psychosocialCompletedDate: '',
      }),
    [setValues, values],
  );

  const handlePatientAddition = useCallback(
    (_e: React.SyntheticEvent, { value }: { value: string }) => {
      setPatientOptions((prev) =>
        indexValues([
          {
            content: value,
            'data-encounter': null,
            'data-patient-name': value,
            text: value,
          },
          ...prev,
        ]),
      );

      updatePatientIndexAndValue('0', INITIAL_VALUES(), value);
    },
    [updatePatientIndexAndValue],
  );

  const handlePatientChange = useCallback(
    (
      _e: React.SyntheticEvent,
      { value, options }: { value: string; options: Array<Record<string, unknown>> },
    ) => {
      const selectedOption = options.find((option) => option.value === value);

      if (!selectedOption) {
        return updatePatientIndexAndValue('', INITIAL_VALUES(), '');
      }

      const enc = (selectedOption['data-encounter'] as PatientEncounter) || INITIAL_VALUES();
      const patientName = selectedOption['data-patient-name'] as string;

      updatePatientIndexAndValue(selectedOption.value as string, enc, patientName);
    },
    [updatePatientIndexAndValue],
  );

  // HACK: without creating a new options array here we end up with duplicate additionLabels
  const handlePatientNameSearch = useCallback(
    (options: Record<string, unknown>[]) => [...options],
    [],
  );

  const handlePatientSearchChange = useCallback(
    (_e: React.SyntheticEvent, { searchQuery }: { searchQuery: string }) => {
      if (searchQuery) {
        setSearchEncounterList(searchQuery);
      } else {
        setInitialEncounterList();
      }
    },
    [setSearchEncounterList, setInitialEncounterList],
  );

  const handleInterventionChange = useCallback(
    (_e: React.SyntheticEvent, data: { value: string } | undefined) => {
      if (!data) {
        return;
      }

      setFieldValue(data.value, true);
    },
    [setFieldValue],
  );

  const handleInterventionOnMouseEnter = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    setActiveInfoButton(
      ((e.target as HTMLDivElement).parentElement!.firstChild as HTMLInputElement).name,
    );
  }, []);

  const handleInterventionOnMouseLeave = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const { name } = (e.target as HTMLDivElement).parentElement!.firstChild as HTMLInputElement;
    setActiveInfoButton((prev) => (prev === name ? null : prev));
  }, []);

  const handleDateOfBirthRef = useCallback((ref: HTMLElement) => {
    dateOfBirthRef.current = ref;
  }, []);

  const handlePatientRef = useCallback((ref: HTMLElement) => {
    patientNameRef.current = ref;
  }, []);

  const cancelConfirmation = useCallback(() => setConfirmingInactiveMd(false), []);

  const submit = useCallback(() => {
    if (values.md.some(isInactive) && isValid) {
      setConfirmingInactiveMd(true);
    } else {
      submitForm();
    }
  }, [values.md, isValid, submitForm]);

  const columns = interventionGroups.map((column, i) => {
    return (
      <Grid.Column key={i}>
        {column.map((group, j) => {
          return (
            <Form.Group grouped key={`${i}-${j}`}>
              <label>{group.label}</label>

              {group.interventions
                .filter(
                  (intervention: Intervention) =>
                    !intervention.retired || formik.initialValues[intervention.fieldName],
                )
                .map((intervention: Intervention) => {
                  const disabled = intervention.editableBy
                    ? !intervention.editableBy.includes(username)
                    : false;

                  return intervention.scored ? (
                    <ScoredInterventionField
                      checked={values[intervention.fieldName]}
                      disabled={disabled}
                      fieldName={intervention.fieldName}
                      key={intervention.fieldName}
                      name={intervention.name}
                      onBlur={handleBlur}
                      onChange={handleChange}
                      scoreError={
                        !!(
                          touched[`${intervention.fieldName}Score`] &&
                          errors[`${intervention.fieldName}Score`]
                        )
                      }
                      scoreValue={values[`${intervention.fieldName}Score`]}
                    />
                  ) : (
                    <InterventionField
                      activeInfoButton={activeInfoButton}
                      checked={values[intervention.fieldName]}
                      description={intervention.description}
                      disabled={disabled}
                      fieldName={intervention.fieldName}
                      key={intervention.fieldName}
                      name={intervention.name}
                      onBlur={handleBlur}
                      onChange={handleChange}
                      onMouseEnter={handleInterventionOnMouseEnter}
                      onMouseLeave={handleInterventionOnMouseLeave}
                    />
                  );
                })}
            </Form.Group>
          );
        })}
      </Grid.Column>
    );
  });

  let dateOfBirthLabel = 'Date of Birth';

  if (values.dateOfBirth) {
    const encDate = parseDate(values.encounterDate);
    const dobDate = parseDate(values.dateOfBirth);

    if (encDate && dobDate) {
      const age = ageInYears(encDate, dobDate);

      if (!isNaN(age)) {
        dateOfBirthLabel = `Date of Birth (${age} years old)`;
      }
    }
  }

  return (
    <Form size="large">
      <Header>New Patient Encounter</Header>

      <EncounterDateField
        error={!!(touched.encounterDate && errors.encounterDate)}
        onBlur={handleBlur}
        onChange={handleChange}
        value={values.encounterDate}
      />

      <Form.Group widths="equal">
        {encounter ? (
          <Form.Field
            control={Input}
            id="input-patient-name"
            label="Patient Name"
            name="patientName"
            onBlur={handleBlur}
            onChange={handleChange}
            onClose={handleBlur}
            placeholder="Last, First Middle"
            value={values.patientName}
          />
        ) : (
          <Ref innerRef={handlePatientRef}>
            <Form.Field
              additionLabel="Add new patient "
              allowAdditions
              control={Dropdown}
              error={!!(touched.patientName && errors.patientName)}
              id="input-patient-name"
              label="Patient Name"
              loading={loadingSearchOptions}
              name="patientName"
              noResultsMessage="Last, First Middle"
              onAddItem={handlePatientAddition}
              onBlur={handleBlur}
              onChange={handlePatientChange}
              onClose={handleBlur}
              options={patientOptions}
              onSearchChange={handlePatientSearchChange}
              placeholder="Last, First Middle"
              search={handlePatientNameSearch}
              selectOnBlur={false}
              selection
              value={patientNameIndex}
            />
          </Ref>
        )}

        <Form.Field
          control={Input}
          disabled={!values.patientName}
          error={!!(touched.providenceMrn && errors.providenceMrn)}
          id="input-providence-mrn"
          label="Providence MRN"
          name="providenceMrn"
          onBlur={handleBlur}
          onChange={handleMrnChange}
          value={values.providenceMrn}
        />

        <Form.Field
          control={Input}
          disabled={!values.patientName}
          error={!!(touched.mrn && errors.mrn)}
          id="input-mrn"
          label="MRN"
          name="mrn"
          onBlur={handleBlur}
          onChange={handleMrnChange}
          value={values.mrn}
        />

        <Ref innerRef={handleDateOfBirthRef}>
          <Form.Field
            control={Input}
            disabled={!values.patientName}
            error={!!(touched.dateOfBirth && errors.dateOfBirth)}
            id="input-date-of-birth"
            label={dateOfBirthLabel}
            name="dateOfBirth"
            onBlur={handleBlur}
            onChange={handleChange}
            value={values.dateOfBirth}
          />
        </Ref>
      </Form.Group>

      <Form.Field
        control={Dropdown}
        disabled={!values.patientName}
        error={!!(touched.md && errors.md)}
        id="input-md"
        label={MD_LABEL}
        multiple
        name="md"
        onBlur={handleBlur}
        onChange={handleChange}
        onClose={handleBlur}
        options={DOCTOR_OPTIONS}
        search
        selection
        value={values.md}
      />

      <Form.Group widths="equal">
        <EncounterLocationField
          disabled={!values.patientName}
          error={!!(touched.location && errors.location)}
          onBlur={handleBlur}
          onChange={handleLocationChange}
          value={values.location}
        />

        <EncounterClinicField
          disabled={!values.patientName}
          error={!!(touched.clinic && errors.clinic)}
          location={values.location}
          onBlur={handleBlur}
          onChange={handleChange}
          value={values.clinic}
        />
      </Form.Group>

      <Form.Group widths="equal">
        <Form.Field
          control={Dropdown}
          disabled={!values.patientName}
          error={!!(touched.diagnosisType && errors.diagnosisType)}
          id="input-diagnosis-type"
          label="Diagnosis Type"
          name="diagnosisType"
          onBlur={handleBlur}
          onChange={handleChange}
          onClose={handleBlur}
          options={DIAGNOSES}
          search
          selection
          selectOnBlur={false}
          value={values.diagnosisType}
        />

        <Form.Field
          control={Dropdown}
          disabled={!values.patientName || values.diagnosisType !== 'Malignant'}
          error={!!(touched.diagnosisStage && errors.diagnosisStage)}
          id="input-diagnosis-stage"
          label={STAGE_LABEL}
          name="diagnosisStage"
          onBlur={handleBlur}
          onChange={handleChange}
          onClose={handleBlur}
          options={STAGES}
          search
          selection
          selectOnBlur={false}
          value={values.diagnosisType === 'Malignant' ? values.diagnosisStage : ''}
        />
      </Form.Group>

      <Form.Group className="patient-flags">
        <Form.Field
          control={Checkbox}
          disabled={!values.patientName}
          id="input-transplant"
          label={TRANSPLANT_LABEL}
          name="transplant"
          onBlur={handleBlur}
          onChange={handleChange}
          checked={values.transplant}
        />

        <Form.Field
          control={Checkbox}
          disabled={!values.patientName}
          id="input-limited-english-proficiency"
          label={LIMITED_ENGLISH_PROFICIENCY_LABEL}
          name="limitedEnglishProficiency"
          onBlur={handleBlur}
          onChange={handleChange}
          checked={values.limitedEnglishProficiency}
        />

        {/* red draws attention to an unchecked box; it doesn't stop the form from saving */}
        <Form.Field
          className={values.psychosocialCompleted ? undefined : 'needs-attention'}
          control={Checkbox}
          disabled={!values.patientName}
          id="input-psychosocial-completed"
          label="Psychosocial completed"
          name="psychosocialCompleted"
          onBlur={handleBlur}
          onChange={handlePsychosocialCompletedChange}
          checked={!!values.psychosocialCompleted}
        />

        {values.psychosocialCompleted && (
          <Form.Field
            aria-label="Psychosocial date"
            control={Input}
            disabled={!values.patientName}
            error={!!(touched.psychosocialCompletedDate && errors.psychosocialCompletedDate)}
            id="input-psychosocial-completed-date"
            name="psychosocialCompletedDate"
            size="mini"
            onBlur={handleBlur}
            onChange={handleChange}
            type="date"
            value={values.psychosocialCompletedDate}
          />
        )}
      </Form.Group>

      <Divider hidden />

      <Form.Field
        control={Dropdown}
        fluid
        onChange={handleInterventionChange}
        openOnFocus={false}
        options={interventionOptions}
        placeholder="Search for an intervention"
        search
        selection
        selectOnBlur={false}
        selectOnNavigation={false}
        upward
        value=""
      />

      <Divider hidden />

      <Grid columns={3} divided>
        <Grid.Row>{columns}</Grid.Row>
      </Grid>

      <Divider hidden />

      <Form.Group widths={2}>
        <EncounterTimeSpentField
          error={!!(touched.timeSpent && errors.timeSpent)}
          onBlur={handleBlur}
          onChange={handleChange}
          patient
          value={values.timeSpent}
        />
      </Form.Group>

      <Divider hidden />

      <Confirm
        cancelButton="Change"
        confirmButton="Continue"
        content="This provider has been marked as inactive. Do you want to continue or change providers?"
        onCancel={cancelConfirmation}
        onConfirm={submitForm}
        open={confirmingInactiveMd}
      />

      <Confirm
        cancelButton="Keep the new patient"
        confirmButton={`Switch to ${existingPatient?.patientName ?? ''}`}
        content={
          existingPatient && (
            <div className="content">
              You&apos;ve tracked <strong>{existingPatient.patientName}</strong>
              {existingPatient.dateOfBirth && (
                <> (born {formatDateOfBirth(existingPatient)})</>
              )}{' '}
              with this MRN before. Switch to that patient for this encounter?
            </div>
          )
        }
        onCancel={keepNewPatient}
        onConfirm={switchToExistingPatient}
        open={existingPatient !== null}
      />

      <SubmitButtons
        isClean={!dirty}
        isSubmitting={isSubmitting}
        onCancel={onCancel}
        submitForm={submit}
      />
    </Form>
  );
}

export const PatientEncounterForm = UnwrappedPatientEncounterForm;
