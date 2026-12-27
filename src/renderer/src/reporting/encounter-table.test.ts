import {
  ALL_ENCOUNTERS,
  type BaseRow,
  chartView,
  currentProviderView,
  ENCOUNTER_COLUMNS,
  encounterRow,
  type EncounterRowOptions,
  type EncounterSelection,
  EVERYONE_ELSE,
  patientView,
  type ProviderColumn,
} from './encounter-table';
import { encounterDatabase, startDatabase } from './duckdb-node';

beforeAll(startDatabase);
import { MENTAL_HEALTH_INTERVENTION_NAMES } from '../patient-interventions';
import { omit } from 'lodash';
import { OTHER_ENCOUNTER_OPTIONS } from '../forms/OtherEncounterForm';
import { type RawEncounter, transformEncounter } from '../../../shared/transform';

const ROUNDING = OTHER_ENCOUNTER_OPTIONS[0];

const OPTIONS: EncounterRowOptions = {
  mentalHealthInterventions: new Set(MENTAL_HEALTH_INTERVENTION_NAMES),
  otherCategoryNames: { [ROUNDING.fieldName]: ROUNDING.name },
  socialWorkerName: (username) => username.toUpperCase(),
};

function patient(overrides: Partial<RawEncounter> = {}): RawEncounter {
  return {
    _id: 'p',
    username: 'alice',
    encounterDate: '2026-11-18', // a Wednesday
    encounterType: 'patient',
    timeSpent: '45',
    dateOfBirth: '1950-01-01',
    mrn: '1001',
    clinic: 'Medical Oncology',
    location: 'First Hill',
    md: ['Dr. A'],
    diagnosisType: 'Malignant',
    diagnosisStage: 'Early',
    transplant: false,
    limitedEnglishProficiency: true,
    act: true,
    documentation: true,
    careCoordination: true,
    phq: true,
    phqScore: '22',
    ...overrides,
  };
}

function other(overrides: Partial<RawEncounter> = {}): RawEncounter {
  return {
    _id: 'o',
    username: 'bob',
    encounterDate: '2026-11-21', // a Saturday
    encounterType: 'other',
    timeSpent: '120',
    location: 'First Hill',
    activity: ROUNDING.fieldName,
    ...overrides,
  };
}

function row(raw: RawEncounter, options: Partial<EncounterRowOptions> = {}) {
  return encounterRow(transformEncounter(raw), { ...OPTIONS, ...options });
}

it('fills patient columns for a patient encounter', () => {
  const result = row(patient());

  expect(result).toMatchObject({
    encounter_date: '2026-11-18',
    month: '2026-11',
    weekday: 3,
    interventions_bucket: 4,
    time_bucket: 40,
    minutes: 45,
    mrn: '1001',
    encounter_type: 'Patient',
    social_worker: 'ALICE',
    clinic: 'Medical Oncology',
    doctor: 'Dr. A',
    age_bucket: '>= 65 years',
    diagnosis_type: 'Malignant',
    stage: 'Early',
    transplant: 'Non-transplant patient',
    english_proficiency: 'LEP',
    other_category: null,
    tests: ['PHQ'],
    intervention_techniques: ['ACT'],
    intervention_technique_count: 1,
  });
  expect(result.phq).not.toBeNull();
  expect(result.interventions).toEqual(
    expect.arrayContaining(['Documentation', 'Care Coordination', 'Intervention techniques']),
  );
});

it('leaves patient-only columns NULL for an Other encounter', () => {
  expect(row(other())).toMatchObject({
    weekday: null,
    interventions_bucket: null,
    time_bucket: 90,
    mrn: null,
    doctor: null,
    age_bucket: null,
    diagnosis_type: null,
    stage: null,
    transplant: null,
    english_proficiency: null,
    gad: null,
    moca: null,
    phq: null,
    other_category: ROUNDING.name,
    tests: [],
    interventions: [],
  });
});

it('counts every intervention, and none for encounter types without them', () => {
  expect(row(patient()).intervention_count).toBe(4);
  expect(row(other()).intervention_count).toBe(0);
});

it('takes the primary, secondary and tertiary providers in the order they were listed', () => {
  const providers = (encounter: RawEncounter) => {
    const result = row(encounter);
    return [result.doctor, result.doctor_secondary, result.doctor_tertiary];
  };

  expect(providers(patient({ md: ['A', 'B', 'C', 'D'] }))).toEqual(['A', 'B', 'C']);
  expect(providers(patient({ md: ['A'] }))).toEqual(['A', null, null]);
  expect(providers(other())).toEqual([null, null, null]);
});

it("current provider views leave out inactive providers in that view's position", async () => {
  // Agena is inactive, Alassas is current
  const db = await encounterDatabase([
    row(patient({ _id: '1', md: ['Agena, Joanna', 'Alassas, Mohamed'] })),
    row(patient({ _id: '2', md: ['Alassas, Mohamed', 'Agena, Joanna'] })),
  ]);
  const providers = (column: ProviderColumn) =>
    db.query(`SELECT ${column} AS doctor FROM ${currentProviderView(column)}`);

  expect(providers('doctor')).toEqual([{ doctor: 'Alassas, Mohamed' }]);
  expect(providers('doctor_secondary')).toEqual([{ doctor: 'Alassas, Mohamed' }]);
  expect(providers('doctor_tertiary')).toEqual([]);
});

it('uses NULL for a missing MRN instead of a placeholder', () => {
  expect(row(patient({ mrn: '', providenceMrn: '' })).mrn).toBeNull();
  expect(row(patient({ mrn: '', providenceMrn: '6001' })).mrn).toBe('6001');
});

it('marks documentation-only encounters', () => {
  expect(
    row(patient({ act: false, careCoordination: false, phq: false })).documentation_only,
  ).toBe(true);
  expect(row(patient()).documentation_only).toBe(false);
});

describe('selecting encounters', () => {
  const select = async (rows: BaseRow[], selection: Partial<EncounterSelection>, sql: string) =>
    (await encounterDatabase(rows, { ...ALL_ENCOUNTERS, ...selection })).query(sql);

  it('keeps encounters inside the date range, inclusive', async () => {
    const rows = ['2026-10-31', '2026-11-01', '2026-11-30', '2026-12-01'].map((date, i) =>
      row(patient({ _id: String(i), encounterDate: date })),
    );

    expect(
      await select(
        rows,
        { dateFrom: '2026-11-01', dateTo: '2026-11-30' },
        "SELECT strftime(encounter_date, '%Y-%m-%d') AS date FROM encounters ORDER BY 1",
      ),
    ).toEqual([{ date: '2026-11-01' }, { date: '2026-11-30' }]);
  });

  it("keeps only one social worker's encounters", async () => {
    const rows = [row(patient({ username: 'alice' })), row(other({ username: 'bob' }))];

    expect(
      await select(rows, { onlySocialWorker: 'ALICE' }, 'SELECT social_worker FROM encounters'),
    ).toEqual([{ social_worker: 'ALICE' }]);
  });

  it('groups everyone but the individual as "Everyone else"', async () => {
    const rows = [row(patient({ username: 'alice' })), row(other({ username: 'bob' }))];

    expect(
      await select(
        rows,
        { individualSocialWorker: 'ALICE' },
        'SELECT social_worker FROM encounters ORDER BY 1',
      ),
    ).toEqual([{ social_worker: 'ALICE' }, { social_worker: EVERYONE_ELSE }]);
  });

  it("keeps the individual's encounters under another username of theirs", async () => {
    // alice and bob are one person
    const sameName = { socialWorkerName: () => 'Alice Bob' };
    const rows = [row(patient({ username: 'alice' }), sameName), row(other(), sameName)];

    expect(
      await select(
        rows,
        { individualSocialWorker: 'Alice Bob' },
        'SELECT DISTINCT social_worker FROM encounters',
      ),
    ).toEqual([{ social_worker: 'Alice Bob' }]);
  });

  it('drops Documentation and Care Coordination from the interventions when asked', async () => {
    expect(
      await select(
        [row(patient())],
        { hideDocumentationAndCareCoordination: true },
        'SELECT interventions, intervention_count FROM encounters',
      ),
    ).toEqual([{ interventions: ['PHQ', 'Intervention techniques'], intervention_count: 4 }]);
  });

  it('drops documentation-only encounters and Documentation from the rest, recounting', async () => {
    const rows = [
      row(patient({ _id: '1', act: false, careCoordination: false, phq: false })),
      row(patient({ _id: '2', act: false, phq: false })),
    ];

    expect(
      await select(
        rows,
        { filterDocumentationTasks: true },
        'SELECT interventions, intervention_count, interventions_bucket FROM encounters',
      ),
    ).toEqual([
      { interventions: ['Care Coordination'], intervention_count: 1, interventions_bucket: 1 },
    ]);
  });

  it('keeps only the listed encounter types', async () => {
    const rows = [row(patient()), row(other())];

    expect(
      await select(rows, { encounterTypes: ['Other'] }, 'SELECT encounter_type FROM encounters'),
    ).toEqual([{ encounter_type: 'Other' }]);
  });

  it('keeps every encounter as it was without a selection', async () => {
    const rows = [row(patient()), row(other())];

    expect(await select(rows, {}, 'SELECT count(*) AS n FROM encounters')).toEqual([{ n: 2 }]);
  });
});

it('counts each patient once, leaving out encounters without an MRN', async () => {
  const db = await encounterDatabase([
    row(patient({ _id: '1', mrn: '1001' })),
    row(patient({ _id: '2', mrn: '1001' })),
    row(patient({ _id: '3', mrn: '' })),
    row(patient({ _id: '4', mrn: '' })),
    row(other()),
  ]);

  expect(
    db.query(
      'SELECT age_bucket, count(DISTINCT mrn) AS patients FROM encounters ' +
        'WHERE age_bucket IS NOT NULL GROUP BY age_bucket',
    ),
  ).toEqual([{ age_bucket: '>= 65 years', patients: 1 }]);
});

describe('psychosocial completion', () => {
  const psychosocial = async (rows: BaseRow[], selection: Partial<EncounterSelection> = {}) =>
    (await encounterDatabase(rows, { ...ALL_ENCOUNTERS, ...selection })).query(
      'SELECT mrn, encounter_date::VARCHAR AS date, psychosocial, psychosocial_days ' +
        'FROM encounters ORDER BY mrn, encounter_date',
    );

  it("gives each patient's encounters the patient's status, from all of their encounters", async () => {
    const rows = [
      // completed on a later encounter, so the earlier one counts as completed too
      row(patient({ _id: '1', mrn: '1001', encounterDate: '2026-10-01' })),
      row(
        patient({
          _id: '2',
          mrn: '1001',
          encounterDate: '2026-11-01',
          psychosocialCompleted: true,
          psychosocialCompletedDate: '2026-10-20',
        }),
      ),
      row(patient({ _id: '3', mrn: '1002', psychosocialCompleted: false })),
      // saved before the field existed: neither
      row(patient({ _id: '4', mrn: '1003' })),
      row(other()),
    ];

    expect(await psychosocial(rows, { dateFrom: '2026-10-01', dateTo: '2026-10-31' })).toEqual([
      { mrn: '1001', date: '2026-10-01', psychosocial: 'Completed', psychosocial_days: null },
    ]);
    expect((await psychosocial(rows)).map((each) => each.psychosocial)).toEqual([
      'Completed',
      'Completed',
      'Not completed',
      null,
      null,
    ]);
  });

  it('buckets the days from first encounter to completion for patients first seen since 2027', async () => {
    const completed = (mrn: string, first: string, done: string) => [
      row(patient({ _id: `${mrn}a`, mrn, encounterDate: first })),
      row(
        patient({
          _id: `${mrn}b`,
          mrn,
          encounterDate: '2027-06-01',
          psychosocialCompleted: true,
          psychosocialCompletedDate: done,
        }),
      ),
    ];

    const rows = [
      ...completed('1001', '2027-01-04', '2027-01-04'),
      ...completed('1002', '2027-01-04', '2027-01-11'),
      ...completed('1003', '2027-01-04', '2027-01-12'),
      ...completed('1004', '2027-01-04', '2027-05-01'),
      ...completed('1005', '2027-01-04', '2026-12-01'),
      // first seen before 2027
      ...completed('1006', '2026-12-31', '2027-01-04'),
    ];

    const days = (await psychosocial(rows)).filter((each) => each.date === '2027-06-01');

    expect(days.map((each) => [each.mrn, each.psychosocial_days])).toEqual([
      ['1001', 'Same day'],
      ['1002', '1-7 days'],
      ['1003', '8-14 days'],
      ['1004', 'Over 90 days'],
      ['1005', 'Before first encounter'],
      ['1006', null],
    ]);
  });

  it('buckets by the psychosocial closest to the first encounter, not the earliest or a later one', async () => {
    const withDates = (mrn: string, dates: string[]) => [
      row(patient({ _id: mrn, mrn, encounterDate: '2027-03-01' })),
      ...dates.map((date, i) =>
        row(
          patient({
            _id: `${mrn}-${i}`,
            mrn,
            encounterDate: '2027-09-01',
            psychosocialCompleted: true,
            psychosocialCompletedDate: date,
          }),
        ),
      ),
    ];

    const days = await psychosocial([
      // one long before, one five days after
      ...withDates('1001', ['2026-06-01', '2027-03-06']),
      // repeated later
      ...withDates('1002', ['2027-08-01', '2027-03-11']),
      // as close on both sides: the one after
      ...withDates('1003', ['2027-02-26', '2027-03-04']),
    ]);

    expect(
      days
        .filter((each) => each.date === '2027-03-01')
        .map((each) => [each.mrn, each.psychosocial_days]),
    ).toEqual([
      ['1001', '1-7 days'],
      ['1002', '8-14 days'],
      ['1003', '1-7 days'],
    ]);
  });
});

it('selecting an Other category leaves no patient data in any column', async () => {
  const db = await encounterDatabase([row(patient()), row(patient({ _id: '2' })), row(other())]);

  const [counts] = db.query(
    `SELECT count(*) AS encounters, count(mrn) AS mrn, count(age_bucket) AS age,
       count(diagnosis_type) AS diagnosis, count(stage) AS stage, count(transplant) AS transplant,
       count(english_proficiency) AS lep, count(doctor) AS doctor, count(phq) AS phq,
       count(clinic) AS clinic, sum(len(tests))::INTEGER AS tests,
       sum(len(interventions))::INTEGER AS interventions
     FROM encounters WHERE other_category = '${ROUNDING.name}'`,
  );

  expect(counts).toEqual({
    encounters: 1,
    mrn: 0,
    age: 0,
    diagnosis: 0,
    stage: 0,
    transplant: 0,
    lep: 0,
    doctor: 0,
    phq: 0,
    clinic: 0,
    tests: 0,
    interventions: 0,
  });
});

it('chart views hold only the encounters with a value for that chart', async () => {
  const db = await encounterDatabase([
    row(patient({ _id: '1' })),
    row(patient({ _id: '2', clinic: '' })),
    row(other()),
  ]);

  expect(db.query(`SELECT clinic FROM ${chartView('clinic')}`)).toEqual([
    { clinic: 'Medical Oncology' },
  ]);
  expect(db.query(`SELECT count(*) AS n FROM ${chartView('tests')}`)).toEqual([{ n: 2 }]);
});

it('patient views drop the encounters without an MRN, so they form no zero-patient bars', async () => {
  const db = await encounterDatabase([
    row(patient({ _id: '1' })),
    row(patient({ _id: '2', mrn: '', providenceMrn: '' })),
    row(other()),
  ]);

  expect(db.query(`SELECT count(*) AS n FROM ${chartView('month')}`)).toEqual([{ n: 3 }]);
  expect(db.query(`SELECT count(*) AS n FROM ${patientView(chartView('month'))}`)).toEqual([
    { n: 1 },
  ]);
  const current = currentProviderView('doctor');
  expect(db.query(`SELECT count(*) AS n FROM ${patientView(current)}`)).toEqual(
    db.query(`SELECT count(*) AS n FROM ${current} WHERE mrn IS NOT NULL`),
  );
});

describe('list column queries', () => {
  const rows = () => [
    row(patient({ _id: '1', gad: true, gadScore: '3' })), // tests: GAD, PHQ
    row(patient({ _id: '2', phq: false, gad: true, gadScore: '3' })), // tests: GAD
    row(other()),
  ];

  it("vgplot's unnest source option splits a value across one bar per distinct list", async () => {
    // listRowChart exists because of this: GROUP BY "tests" binds to the list column, not
    // the UNNEST alias
    const db = await encounterDatabase(rows());

    expect(
      db.query(
        `SELECT UNNEST("tests") AS "tests", count(*) AS "x" FROM ${chartView('tests')} ` +
          'GROUP BY "tests" ORDER BY "tests", "x"',
      ),
    ).toEqual([
      { tests: 'GAD', x: 1 },
      { tests: 'GAD', x: 1 },
      { tests: 'PHQ', x: 1 },
    ]);
  });

  it('an unnest channel expression counts each value once per encounter', async () => {
    const db = await encounterDatabase(rows());

    expect(
      db.query(
        `SELECT unnest("tests") AS "y", count(*) AS "x" FROM ${chartView('tests')} ` +
          'GROUP BY "y" ORDER BY "y"',
      ),
    ).toEqual([
      { y: 'GAD', x: 2 },
      { y: 'PHQ', x: 1 },
    ]);
  });

  it('a list filter keeps the encounters whose list has any selected value', async () => {
    const db = await encounterDatabase(rows());

    expect(
      db.query("SELECT count(*) AS n FROM encounters WHERE list_has_any(tests, ['PHQ'])"),
    ).toEqual([{ n: 1 }]);
  });
});

it('loads rows into a table of the declared column types and values', async () => {
  const rows = [row(patient({ _id: '1' })), row(other({ _id: '2' }))];
  const db = await encounterDatabase(rows);

  expect(
    db.query(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_name = 'encounters' ORDER BY ordinal_position`,
    ),
  ).toEqual(
    Object.entries(ENCOUNTER_COLUMNS).map(([name, type]) => ({
      column_name: name,
      data_type: type,
    })),
  );

  const loaded = db.query(
    `SELECT * REPLACE (strftime(encounter_date, '%Y-%m-%d') AS encounter_date)
     FROM encounters ORDER BY encounter_date`,
  );
  // the base table's selection columns stay behind
  expect(loaded).toEqual(
    rows.map((each) => omit(each, ['documentation_only', 'psychosocial_date'])),
  );
});

it('loads multibyte text, early dates and NULLs between values', async () => {
  const rows = [
    row(
      patient({ _id: '1', username: 'josé', clinic: 'Café Clinic', encounterDate: '1969-07-20' }),
    ),
    row(patient({ _id: '2', username: '名前', clinic: '' })),
    row(patient({ _id: '3', username: 'josé', clinic: 'Café Clinic' })),
  ];
  const db = await encounterDatabase(rows);

  expect(
    db.query(
      `SELECT social_worker, clinic, strftime(encounter_date, '%Y-%m-%d') AS date
       FROM encounters ORDER BY encounter_date, social_worker`,
    ),
  ).toEqual([
    { social_worker: 'JOSÉ', clinic: 'Café Clinic', date: '1969-07-20' },
    { social_worker: 'JOSÉ', clinic: 'Café Clinic', date: '2026-11-18' },
    { social_worker: '名前', clinic: null, date: '2026-11-18' },
  ]);
});

it('loads no rows into empty tables', async () => {
  const db = await encounterDatabase([]);

  expect(db.query('SELECT count(*) AS n FROM encounters')).toEqual([{ n: 0 }]);
});
