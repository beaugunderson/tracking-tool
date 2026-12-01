import { EXCLUDE_STRING_VALUE, type TransformedEncounter } from '../../../shared/transform';
import { groupBy, maxBy, orderBy, sumBy, uniq } from 'lodash';
import { usernameToName } from '../usernames';

export interface SupervisoryPatient {
  key: string;
  patientName: string;
  providenceMrn: string;
  mrn: string;
  /** 'yyyy-MM-dd' */
  lastEncounterDate: string;
  encounters: number;
  minutes: number;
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

/**
 * Each patient's totals, most recently seen first. With `socialWorker`, both the patients and
 * their totals come from that social worker's encounters alone.
 */
export function supervisoryPatients(
  encounters: TransformedEncounter[],
  socialWorker?: string,
): SupervisoryPatient[] {
  const counted = encounters.filter(
    (encounter) =>
      isPatientEncounter(encounter) &&
      (!socialWorker || socialWorkerName(encounter) === socialWorker),
  );

  const patients = Object.entries(groupBy(counted, patientKey)).map(
    ([key, patientEncounters]): SupervisoryPatient => {
      const latest = maxBy(patientEncounters, 'encounterDate')!;

      return {
        key,
        patientName: latest.patientName ?? '',
        providenceMrn: withoutExcluded(latest.providenceMrn),
        mrn: withoutExcluded(latest.mrn),
        lastEncounterDate: latest.encounterDate,
        encounters: patientEncounters.length,
        minutes: sumBy(patientEncounters, 'parsedTimeSpent'),
      };
    },
  );

  return orderBy(patients, ['lastEncounterDate', 'patientName'], ['desc', 'asc']);
}
