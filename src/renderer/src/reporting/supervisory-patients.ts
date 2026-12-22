import { EXCLUDE_STRING_VALUE, type TransformedEncounter } from '../../../shared/transform';
import { format } from 'date-fns';
import { groupBy, orderBy, sumBy, uniq } from 'lodash';
import { parseDate } from '../../../shared/date-utils';
import { usernameToName } from '../../../shared/usernames';

export interface SupervisoryPatient {
  key: string;
  patientName: string;
  providenceMrn: string;
  /** 'yyyy-MM-dd' */
  lastEncounterDate: string;
  /** When the last encounter was entered, in milliseconds; 0 when that wasn't recorded. */
  lastEncounterEntered: number;
  encounters: number;
  minutes: number;
  /** Everyone who saw the patient, most recently first. */
  socialWorkers: string[];
  /** Every distinct psychosocial completion date, 'yyyy-MM-dd', newest first. */
  psychosocialCompletedDates: string[];
}

/** Last seen first; among patients last seen the same day, the last entered first, then by name. */
export const LAST_ENCOUNTER_ORDER = ['lastEncounterDate', 'lastEncounterEntered', 'patientName'];

/** When an encounter was entered: NeDB's createdAt, as a Date, `{ $$date }` or milliseconds. */
function enteredAt(encounter: TransformedEncounter): number {
  const { createdAt } = encounter as { createdAt?: unknown };

  if (createdAt instanceof Date) {
    return createdAt.getTime();
  }

  if (createdAt && typeof createdAt === 'object' && '$$date' in createdAt) {
    return Number((createdAt as { $$date: unknown }).$$date) || 0;
  }

  if (typeof createdAt === 'number' || typeof createdAt === 'string') {
    return new Date(createdAt).getTime() || 0;
  }

  return 0;
}

const isPatientEncounter = (encounter: TransformedEncounter) =>
  encounter.encounterType === 'patient';

const socialWorkerName = (encounter: TransformedEncounter) =>
  usernameToName(encounter.username ?? '');

const withoutExcluded = (mrn?: string) => (!mrn || mrn === EXCLUDE_STRING_VALUE ? '' : mrn);

/** The patient's MRN, or their name and date of birth when they have none. */
export function patientKey(encounter: TransformedEncounter) {
  return (
    withoutExcluded(encounter.providenceOrSwedishMrn) ||
    `${(encounter.patientName ?? '').trim().toLowerCase()}|${encounter.formattedDateOfBirth ?? ''}`
  );
}

/** The names of everyone with patient encounters, one per person however many usernames they have. */
export function socialWorkerNames(encounters: TransformedEncounter[]): string[] {
  return uniq(encounters.filter(isPatientEncounter).map(socialWorkerName)).sort((a, b) =>
    a.localeCompare(b),
  );
}

/** The distinct psychosocial completion dates among `encounters`, as 'yyyy-MM-dd', newest first. */
function psychosocialCompletedDates(encounters: TransformedEncounter[]) {
  const dates = encounters
    .filter((encounter) => encounter.psychosocialCompleted === true)
    .map((encounter) => parseDate(String(encounter.psychosocialCompletedDate ?? '')))
    .filter((date): date is Date => date !== null)
    .map((date) => format(date, 'yyyy-MM-dd'));

  return uniq(dates).sort().reverse();
}

/**
 * Each patient's totals, most recently seen first. With `socialWorker`, both the patients and
 * their totals come from that social worker's encounters alone; the social workers and the
 * psychosocial completion date still come from all of the patient's encounters.
 */
export function supervisoryPatients(
  encounters: TransformedEncounter[],
  socialWorker?: string,
): SupervisoryPatient[] {
  const byPatient = groupBy(encounters.filter(isPatientEncounter), patientKey);

  const patients = Object.entries(byPatient).flatMap(([key, all]): SupervisoryPatient[] => {
    const counted = socialWorker
      ? all.filter((encounter) => socialWorkerName(encounter) === socialWorker)
      : all;

    if (counted.length === 0) {
      return [];
    }

    const latest = orderBy(counted, ['encounterDate', enteredAt], ['desc', 'desc'])[0];
    const newestFirst = orderBy(all, 'encounterDate', 'desc');

    return [
      {
        key,
        patientName: latest.patientName ?? '',
        providenceMrn: withoutExcluded(latest.providenceMrn),
        lastEncounterDate: latest.encounterDate,
        lastEncounterEntered: enteredAt(latest),
        encounters: counted.length,
        minutes: sumBy(counted, 'parsedTimeSpent'),
        socialWorkers: uniq(newestFirst.map(socialWorkerName)),
        psychosocialCompletedDates: psychosocialCompletedDates(all),
      },
    ];
  });

  return orderBy(patients, LAST_ENCOUNTER_ORDER, ['desc', 'desc', 'asc']);
}
