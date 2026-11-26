import { isWithinInterval, parse } from 'date-fns';
import type { TransformedEncounter } from '../../../shared/transform';

export interface ReportEncounterOptions {
  /** 'yyyy-MM-dd'; both must be set to filter by date. */
  dateFrom: string;
  dateTo: string;
  /** Drops documentation-only encounters, and Documentation from the rest. */
  filterDocumentationTasks: boolean;
  /** Keeps only this user's encounters. */
  onlyUsername?: string;
  /** Keeps only encounters of this type. */
  encounterType?: TransformedEncounter['encounterType'];
}

/** The encounters a report shows, given the controls above its charts. */
export function reportEncounters(
  encounters: TransformedEncounter[],
  {
    dateFrom,
    dateTo,
    filterDocumentationTasks,
    onlyUsername,
    encounterType,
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
    const username = onlyUsername.toLowerCase();
    result = result.filter((encounter) => encounter.username?.toLowerCase() === username);
  }

  if (encounterType !== undefined) {
    result = result.filter((encounter) => encounter.encounterType === encounterType);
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
