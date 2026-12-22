import { EXCLUDE_STRING_VALUE, type TransformedEncounter } from '../../../shared/transform';
import { groupBy, orderBy, sumBy } from 'lodash';
import { patientKey } from './supervisory-patients';
import { usernameToName } from '../../../shared/usernames';

/** How many encounters with one patient in one day are worth a look. */
export const REPEAT_THRESHOLD = 3;

export interface SameDayRepeat {
  socialWorker: string;
  /** 'yyyy-MM-dd' */
  encounterDate: string;
  patientName: string;
  providenceMrn: string;
  encounters: number;
  minutes: number;
}

/**
 * Each time one social worker logged the same patient REPEAT_THRESHOLD or more times in one day,
 * newest first; one person's usernames count together.
 */
export function sameDayRepeats(encounters: TransformedEncounter[]): SameDayRepeat[] {
  const patientEncounters = encounters.filter(
    (encounter) => encounter.encounterType === 'patient',
  );
  const groups = groupBy(patientEncounters, (encounter) =>
    JSON.stringify([
      usernameToName(encounter.username ?? ''),
      encounter.encounterDate,
      patientKey(encounter),
    ]),
  );

  const repeats = Object.values(groups)
    .filter((group) => group.length >= REPEAT_THRESHOLD)
    .map((group): SameDayRepeat => {
      const [first] = group;
      const providenceMrn = first.providenceMrn ?? '';

      return {
        socialWorker: usernameToName(first.username ?? ''),
        encounterDate: first.encounterDate,
        patientName: first.patientName ?? '',
        providenceMrn: providenceMrn === EXCLUDE_STRING_VALUE ? '' : providenceMrn,
        encounters: group.length,
        minutes: sumBy(group, 'parsedTimeSpent'),
      };
    });

  return orderBy(repeats, ['encounterDate', 'socialWorker'], ['desc', 'asc']);
}
