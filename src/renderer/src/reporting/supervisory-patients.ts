import { EXCLUDE_STRING_VALUE, type TransformedEncounter } from '../../../shared/transform';
import { format } from 'date-fns';
import { groupBy, maxBy, orderBy, sumBy, uniq } from 'lodash';
import { parseDate } from '../../../shared/date-utils';
import { usernameToName } from '../../../shared/usernames';

export interface SupervisoryPatient {
  key: string;
  patientName: string;
  providenceMrn: string;
  /** 'yyyy-MM-dd' */
  lastEncounterDate: string;
  encounters: number;
  minutes: number;
  /** Everyone who saw the patient, most recently first. */
  socialWorkers: string[];
  /** The latest psychosocial completion date, 'yyyy-MM-dd', or '' when none was recorded. */
  psychosocialCompletedDate: string;
}

const isPatientEncounter = (encounter: TransformedEncounter) =>
  encounter.encounterType === 'patient';

const socialWorkerName = (encounter: TransformedEncounter) =>
  usernameToName(encounter.username ?? '');

const withoutExcluded = (mrn?: string) => (!mrn || mrn === EXCLUDE_STRING_VALUE ? '' : mrn);

/** The patient's MRN, or their name and date of birth when they have none. */
function patientKey(encounter: TransformedEncounter) {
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

/** The latest psychosocial completion date among `encounters`, as 'yyyy-MM-dd', or ''. */
function psychosocialCompletedDate(encounters: TransformedEncounter[]) {
  const dates = encounters
    .filter((encounter) => encounter.psychosocialCompleted === true)
    .map((encounter) => parseDate(String(encounter.psychosocialCompletedDate ?? '')))
    .filter((date): date is Date => date !== null)
    .map((date) => format(date, 'yyyy-MM-dd'));

  return dates.sort().at(-1) ?? '';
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

    const latest = maxBy(counted, 'encounterDate')!;
    const newestFirst = orderBy(all, 'encounterDate', 'desc');

    return [
      {
        key,
        patientName: latest.patientName ?? '',
        providenceMrn: withoutExcluded(latest.providenceMrn),
        lastEncounterDate: latest.encounterDate,
        encounters: counted.length,
        minutes: sumBy(counted, 'parsedTimeSpent'),
        socialWorkers: uniq(newestFirst.map(socialWorkerName)),
        psychosocialCompletedDate: psychosocialCompletedDate(all),
      },
    ];
  });

  return orderBy(patients, ['lastEncounterDate', 'patientName'], ['desc', 'asc']);
}
