import { isWithinInterval, parse } from 'date-fns';
import { usernameToName } from '../usernames';
import type { TransformedEncounter } from '../../../shared/transform';

export interface ReportEncounterOptions {
  /** 'yyyy-MM-dd'; both must be set to filter by date. */
  dateFrom: string;
  dateTo: string;
  /** Drops documentation-only encounters, and Documentation from the rest. */
  filterDocumentationTasks: boolean;
  /** Keeps only this user's encounters, under any of their usernames. */
  onlyUsername?: string;
  /** Keeps only these social workers' encounters, by name since one person can have two usernames. */
  onlySocialWorkers?: string[];
  /** Keeps only encounters of these types. */
  encounterTypes?: string[];
}

/** The encounters a report shows, given the controls above its charts. */
export function reportEncounters(
  encounters: TransformedEncounter[],
  {
    dateFrom,
    dateTo,
    filterDocumentationTasks,
    onlyUsername,
    onlySocialWorkers,
    encounterTypes,
  }: ReportEncounterOptions,
): TransformedEncounter[] {
  let result = encounters;

  if (dateFrom && dateTo) {
    const start = parse(dateFrom, 'yyyy-MM-dd', new Date());
    const end = parse(dateTo, 'yyyy-MM-dd', new Date());
    result = result.filter((encounter) =>
      isWithinInterval(encounter.parsedEncounterDate, { start, end }),
    );
  }

  if (onlyUsername !== undefined) {
    const name = usernameToName(onlyUsername);
    result = result.filter((encounter) => usernameToName(encounter.username ?? '') === name);
  }

  if (onlySocialWorkers !== undefined) {
    result = result.filter((encounter) =>
      onlySocialWorkers.includes(usernameToName(encounter.username ?? '')),
    );
  }

  if (encounterTypes !== undefined) {
    result = result.filter((encounter) => encounterTypes.includes(encounter.encounterType));
  }

  if (filterDocumentationTasks) {
    result = result
      .filter((encounter) => !encounter.documentationOnly)
      .map((encounter) => {
        const interventions = encounter.interventions.filter(
          (intervention) => intervention !== 'Documentation',
        );

        return { ...encounter, interventions, numberOfInterventions: interventions.length };
      });
  }

  return result;
}
