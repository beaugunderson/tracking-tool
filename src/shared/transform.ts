/**
 * Pure data transformation logic for encounters. No Node, Electron, or React dependencies.
 * Can run in both main process and renderer.
 */
import {
  ageInCalendarYears,
  CalendarDate,
  calendarDate,
  formatDisplay,
  parseDate,
} from './date-utils';
import { hasReportedIntervention } from './report-fields';
import { INTERVENTION_FIELDS } from './intervention-fields';
import { isNaN, isNumber } from 'lodash';
import { parse } from 'date-fns';

const DATE_FORMAT_DATABASE = 'yyyy-MM-dd';

/** Raw encounter record from NeDB. Patient-only fields are optional. */
export interface RawEncounter {
  _id?: string;
  username?: string;
  encounterDate: string;
  encounterType: 'patient' | 'community' | 'staff' | 'other';
  timeSpent: string;
  /** Not entered or reported; forms write '0' so older app versions can still edit the encounter. */
  numberOfTasks?: string;
  location?: string;
  clinic?: string;
  // Patient-specific
  dateOfBirth?: string;
  patientName?: string;
  mrn?: string;
  providenceMrn?: string;
  md?: string[];
  documentation?: boolean;
  diagnosisFreeText?: string;
  diagnosisStage?: string;
  diagnosisType?: string;
  limitedEnglishProficiency?: boolean;
  transplant?: boolean;
  // Scored assessments (patient)
  gad?: boolean;
  gadScore?: string;
  moca?: boolean;
  mocaScore?: string;
  phq?: boolean;
  phqScore?: string;
  // Other encounter
  activity?: string;
  // Intervention boolean fields (dynamic)
  [key: string]: unknown;
}

export interface TransformedEncounter extends RawEncounter {
  ageBucket?: AgeBucket | null;
  formattedDateOfBirth?: string;
  parsedDateOfBirth?: Date;
  parsedEncounterDate: Date;
  formattedEncounterType: string;
  doctorPrimary: string;
  interventions: string[];
  numberOfInterventions: number;
  /** Documentation is the only intervention and no tests were given. */
  documentationOnly: boolean;
  parsedTimeSpent: number;
  gadScoreLabel?: string;
  mocaScoreLabel?: string;
  phqScoreLabel?: string;
  providenceOrSwedishMrn: string;
  tests: string[];
  timeSpentHours: number;
  uniqueId: string;
}

export interface ReportProgress {
  phase: string;
  current: number;
  total: number;
}

export type AgeBucket = '<= 39 years' | '40 to 64 years' | '>= 65 years';

export const EXCLUDE_NUMBER_VALUE = -666;
export const EXCLUDE_STRING_VALUE = '__EXCLUDE__';

const RE_SCORE = /\d+|n\/a/i;

export function bucketAge(age?: number): AgeBucket | null {
  if (isNaN(age) || !isNumber(age)) {
    return null;
  }

  if (age <= 39) {
    return '<= 39 years';
  }

  if (age <= 64) {
    return '40 to 64 years';
  }

  return '>= 65 years';
}

export const SCORE_DECLINED = 'Declined';
export const SCORE_SEVERE = 'Severe';
export const SCORE_MODERATE = 'Moderate';
export const SCORE_MODERATELY_SEVERE = 'Moderately severe';
export const SCORE_MILD_MINIMAL_OR_NONE = 'Mild, minimal, or none';

export const SCORE_NORMAL = 'Normal';
export const SCORE_MAY_INDICATE_COGNITIVE_IMPAIRMENT = 'May indicate cognitive impairment';

export function scoreGad(scoreString: string) {
  if (scoreString.toLowerCase() === 'n/a') {
    return SCORE_DECLINED;
  }

  const score = parseInt(scoreString, 10);

  if (score >= 15) {
    return SCORE_SEVERE;
  }

  if (score >= 10) {
    return SCORE_MODERATE;
  }

  return SCORE_MILD_MINIMAL_OR_NONE;
}

export function scoreMoca(scoreString: string) {
  if (scoreString.toLowerCase() === 'n/a') {
    return SCORE_DECLINED;
  }

  const score = parseInt(scoreString, 10);

  if (score >= 26) {
    return SCORE_NORMAL;
  }

  return SCORE_MAY_INDICATE_COGNITIVE_IMPAIRMENT;
}

export function scorePhq(scoreString: string) {
  if (scoreString.toLowerCase() === 'n/a') {
    return SCORE_DECLINED;
  }

  const score = parseInt(scoreString, 10);

  if (score >= 20) {
    return SCORE_SEVERE;
  }

  if (score >= 15) {
    return SCORE_MODERATELY_SEVERE;
  }

  if (score >= 10) {
    return SCORE_MODERATE;
  }

  return SCORE_MILD_MINIMAL_OR_NONE;
}

const TYPES_WITH_INTERVENTIONS = new Set(['patient', 'community']);
const INTERVENTION_POSITIONS = new Map(
  INTERVENTION_FIELDS.map((intervention, position) => [intervention.fieldName, position]),
);
const VALID_ENCOUNTER_TYPES = new Set(['community', 'patient', 'other', 'staff']);

export type MrnMapping = { [mrn: string]: string } | undefined;

/**
 * Parsed dates by their source string, shared across one batch of encounters: a report has a
 * few thousand distinct encounter dates and one date of birth per patient, and date-fns parsing
 * is most of the cost of a transform. Holds timestamps, so every encounter gets its own Date.
 */
export interface DateMemo {
  encounterDates: Map<string, { time: number; calendar: CalendarDate }>;
  datesOfBirth: Map<
    string | undefined,
    { time: number; calendar: CalendarDate; formatted: string } | null
  >;
}

export const createDateMemo = (): DateMemo => ({
  encounterDates: new Map(),
  datesOfBirth: new Map(),
});

function encounterDateEntry(encounterDate: string, memo: DateMemo) {
  let entry = memo.encounterDates.get(encounterDate);
  if (entry === undefined) {
    const parsed = parse(encounterDate, DATE_FORMAT_DATABASE, new Date());
    entry = { time: parsed.getTime(), calendar: calendarDate(parsed) };
    memo.encounterDates.set(encounterDate, entry);
  }
  return entry;
}

function dateOfBirthEntry(dateOfBirth: string | undefined, memo: DateMemo) {
  let entry = memo.datesOfBirth.get(dateOfBirth);
  if (entry === undefined) {
    const parsed = parseDate(dateOfBirth);
    entry = parsed
      ? {
          time: parsed.getTime(),
          calendar: calendarDate(parsed),
          formatted: formatDisplay(parsed),
        }
      : null;
    memo.datesOfBirth.set(dateOfBirth, entry);
  }
  return entry;
}

export function transformEncounter(
  encounter: RawEncounter,
  providenceMapping: MrnMapping = undefined,
  swedishMapping: MrnMapping = undefined,
  dateMemo: DateMemo = createDateMemo(),
  /** The encounter's own fields to keep (the computed ones are always set); all when omitted. */
  rawFields?: ReadonlySet<string>,
): TransformedEncounter {
  let ageBucket: AgeBucket | undefined;
  let parsedDateOfBirth: Date | undefined;
  let formattedDateOfBirth: string | undefined;

  const encounterDate = encounterDateEntry(encounter.encounterDate, dateMemo);
  const parsedEncounterDate = new Date(encounterDate.time);

  if (encounter.encounterType === 'patient') {
    const dateOfBirth = dateOfBirthEntry(encounter.dateOfBirth, dateMemo);
    if (dateOfBirth) {
      parsedDateOfBirth = new Date(dateOfBirth.time);
      formattedDateOfBirth = dateOfBirth.formatted;
    }
    ageBucket = dateOfBirth
      ? bucketAge(ageInCalendarYears(encounterDate.calendar, dateOfBirth.calendar))
      : null;
  }

  const tests = [];

  if (encounter.gad) {
    tests.push('GAD');
  }

  if (encounter.moca) {
    tests.push('MoCA');
  }

  if (encounter.phq) {
    tests.push('PHQ');
  }

  if (encounter.otherAssessment) {
    tests.push('Other Assessment');
  }

  let gadScoreLabel: string | undefined;
  let mocaScoreLabel: string | undefined;
  let phqScoreLabel: string | undefined;

  if (encounter.gad && RE_SCORE.test(encounter.gadScore)) {
    gadScoreLabel = scoreGad(encounter.gadScore);
  }

  if (encounter.moca && RE_SCORE.test(encounter.mocaScore)) {
    mocaScoreLabel = scoreMoca(encounter.mocaScore);
  }

  if (encounter.phq && RE_SCORE.test(encounter.phqScore)) {
    phqScoreLabel = scorePhq(encounter.phqScore);
  }

  let { providenceMrn } = encounter;
  let swedishMrn = encounter.mrn;

  if (
    swedishMapping &&
    swedishMrn &&
    !providenceMrn &&
    swedishMapping[swedishMrn] &&
    swedishMapping[swedishMrn] !== EXCLUDE_STRING_VALUE
  ) {
    providenceMrn = swedishMapping[swedishMrn];
  }

  if (
    providenceMapping &&
    providenceMrn &&
    !swedishMrn &&
    providenceMapping[providenceMrn] &&
    providenceMapping[providenceMrn] !== EXCLUDE_STRING_VALUE
  ) {
    swedishMrn = providenceMapping[providenceMrn];
  }

  let interventions: string[] = [];

  if (TYPES_WITH_INTERVENTIONS.has(encounter.encounterType)) {
    // An encounter holds a few dozen fields, so walking them is faster than looking up every
    // intervention on it; positions keep INTERVENTION_FIELDS' order
    const positions: number[] = [];
    for (const key of Object.keys(encounter)) {
      const position = INTERVENTION_POSITIONS.get(key);
      if (position !== undefined && encounter[key]) {
        positions.push(position);
      }
    }
    interventions = positions.sort((a, b) => a - b).map((i) => INTERVENTION_FIELDS[i].name);
  }

  // A copy, so the caller's encounter (NeDB's, or a cached one) keeps its own mrn and
  // providenceMrn; with rawFields, only those of the encounter's own fields
  let result: TransformedEncounter;
  if (rawFields) {
    result = {} as TransformedEncounter;
    for (const key of Object.keys(encounter)) {
      if (rawFields.has(key)) result[key] = encounter[key];
    }
  } else {
    result = { ...encounter } as unknown as TransformedEncounter;
  }
  result.ageBucket = ageBucket;
  result.formattedDateOfBirth = formattedDateOfBirth;
  result.parsedDateOfBirth = parsedDateOfBirth;
  result.parsedEncounterDate = parsedEncounterDate;
  result.formattedEncounterType =
    encounter.encounterType[0].toUpperCase() + encounter.encounterType.slice(1);
  result.tests = tests;
  result.doctorPrimary = (encounter.md && encounter.md[0]) || EXCLUDE_STRING_VALUE;
  result.interventions = interventions;
  result.mrn = swedishMrn || EXCLUDE_STRING_VALUE;
  result.providenceMrn = providenceMrn || EXCLUDE_STRING_VALUE;
  result.providenceOrSwedishMrn = providenceMrn || swedishMrn || EXCLUDE_STRING_VALUE;
  result.documentationOnly =
    interventions.length === 1 && interventions[0] === 'Documentation' && tests.length === 0;
  result.phqScoreLabel = phqScoreLabel;
  result.gadScoreLabel = gadScoreLabel;
  result.mocaScoreLabel = mocaScoreLabel;
  result.numberOfInterventions = TYPES_WITH_INTERVENTIONS.has(encounter.encounterType)
    ? interventions.length
    : EXCLUDE_NUMBER_VALUE;
  result.parsedTimeSpent = parseInt(encounter.timeSpent, 10) || 0;
  result.timeSpentHours = result.parsedTimeSpent / 60;
  result.uniqueId = `${encounter.username}-${encounter._id}`;
  return result;
}

export function inferMrns(
  encounters: readonly Pick<RawEncounter, 'mrn' | 'providenceMrn'>[],
): [MrnMapping, MrnMapping] {
  const providenceMapping: MrnMapping = {};
  const swedishMapping: MrnMapping = {};

  // Single pass: build mappings and detect conflicts
  for (const encounter of encounters) {
    if (!encounter.mrn || !encounter.providenceMrn) {
      continue;
    }

    const currentProvidenceMapping = providenceMapping[encounter.providenceMrn];
    const currentSwedishMapping = swedishMapping[encounter.mrn];

    if (
      currentProvidenceMapping === EXCLUDE_STRING_VALUE ||
      currentSwedishMapping === EXCLUDE_STRING_VALUE
    ) {
      continue;
    }

    if (!currentProvidenceMapping && !currentSwedishMapping) {
      providenceMapping[encounter.providenceMrn] = encounter.mrn;
      swedishMapping[encounter.mrn] = encounter.providenceMrn;
    } else if (
      (currentProvidenceMapping && currentProvidenceMapping !== encounter.mrn) ||
      (currentSwedishMapping && currentSwedishMapping !== encounter.providenceMrn)
    ) {
      providenceMapping[encounter.providenceMrn] = EXCLUDE_STRING_VALUE;
      swedishMapping[encounter.mrn] = EXCLUDE_STRING_VALUE;
    }
  }

  // Propagate exclusions across the two maps
  for (const providence of Object.keys(providenceMapping)) {
    if (providenceMapping[providence] === EXCLUDE_STRING_VALUE) {
      continue;
    }

    if (swedishMapping[providenceMapping[providence]] === EXCLUDE_STRING_VALUE) {
      providenceMapping[providence] = EXCLUDE_STRING_VALUE;
    }
  }

  for (const swedish of Object.keys(swedishMapping)) {
    if (swedishMapping[swedish] === EXCLUDE_STRING_VALUE) {
      continue;
    }

    if (providenceMapping[swedishMapping[swedish]] === EXCLUDE_STRING_VALUE) {
      swedishMapping[swedish] = EXCLUDE_STRING_VALUE;
    }
  }

  return [providenceMapping, swedishMapping];
}

/**
 * Transforms the encounters a report asks for. MRN inference reads all the patient encounters it
 * is given either way.
 */
export function transformEncounters(
  encounters: RawEncounter[],
  mapMrns = true,
  log?: (message: string) => void,
  {
    dateMemo = createDateMemo(),
    encounterTypes,
    mrnMappings,
    rawFields,
    reportedInterventionsOnly = false,
  }: {
    /** Parsed dates to share with other batches; a fresh memo when omitted. */
    dateMemo?: DateMemo;
    /** Every type when omitted. */
    encounterTypes?: readonly string[];
    /** Providence and Swedish MRN mappings already inferred, used in place of inferring them. */
    mrnMappings?: readonly [MrnMapping, MrnMapping];
    /** The encounters' own fields to keep; all when omitted. */
    rawFields?: ReadonlySet<string>;
    /** Only the encounters the Intervention Report lists. */
    reportedInterventionsOnly?: boolean;
  } = {},
): TransformedEncounter[] {
  const t0 = performance.now();

  let providenceMapping: MrnMapping;
  let swedishMapping: MrnMapping;

  if (mrnMappings) {
    [providenceMapping, swedishMapping] = mrnMappings;
  } else if (mapMrns) {
    const patientEncounters = encounters.filter(
      (encounter) => encounter.encounterType === 'patient',
    );
    [providenceMapping, swedishMapping] = inferMrns(patientEncounters);
  }

  const t1 = performance.now();

  const types = encounterTypes ? new Set(encounterTypes) : VALID_ENCOUNTER_TYPES;
  const filtered = encounters.filter(
    (encounter) =>
      VALID_ENCOUNTER_TYPES.has(encounter.encounterType) &&
      types.has(encounter.encounterType) &&
      (!reportedInterventionsOnly ||
        hasReportedIntervention(encounter as unknown as TransformedEncounter)),
  );

  const t2 = performance.now();

  const result = filtered.map((encounter) =>
    transformEncounter(encounter, providenceMapping, swedishMapping, dateMemo, rawFields),
  );

  const t3 = performance.now();

  log?.(
    `transformEncounters: inferMrns=${Math.round(t1 - t0)}ms, filter=${Math.round(t2 - t1)}ms, map=${Math.round(t3 - t2)}ms, total=${Math.round(t3 - t0)}ms (${encounters.length} encounters)`,
  );

  return result;
}
