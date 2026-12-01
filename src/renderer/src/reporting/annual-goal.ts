import { groupBy, range, sum, sumBy, uniq } from 'lodash';
import { SCORE_DECLINED, type TransformedEncounter } from '../../../shared/transform';
import { usernameToName } from '../usernames';

/** The interventions that count toward the goal. */
const GOAL_INTERVENTIONS = ['PHQ', 'GAD', 'Suicide/Homicide', 'Other Assessment'];

const GOAL_ENCOUNTER_TYPES = ['patient', 'community'];

export interface GoalCounts {
  /** Assessments completed in each month, January first. */
  months: number[];
  total: number;
  /** PHQs and GADs the patient declined, which are not in `months` or `total`. */
  declined: number;
}

export interface GoalRow extends GoalCounts {
  socialWorker: string;
}

const yearOf = (encounter: TransformedEncounter) => Number(encounter.encounterDate.slice(0, 4));

const monthOf = (encounter: TransformedEncounter) => Number(encounter.encounterDate.slice(5, 7));

function declinedAssessments(encounter: TransformedEncounter) {
  return [encounter.phqScoreLabel, encounter.gadScoreLabel].filter(
    (label) => label === SCORE_DECLINED,
  ).length;
}

function completedAssessments(encounter: TransformedEncounter) {
  const checked = encounter.interventions.filter((intervention) =>
    GOAL_INTERVENTIONS.includes(intervention),
  ).length;

  return checked - declinedAssessments(encounter);
}

/** The years to choose from, newest first. */
export function goalYears(encounters: TransformedEncounter[], currentYear: number): number[] {
  const years = encounters
    .filter((encounter) => GOAL_ENCOUNTER_TYPES.includes(encounter.encounterType))
    .map(yearOf);

  return uniq([currentYear, ...years]).sort((a, b) => b - a);
}

/**
 * Assessments each social worker did on patient encounters in `year`. Everyone with a patient or
 * community encounter that year has a row, including those with no assessments.
 */
export function annualGoal(
  encounters: TransformedEncounter[],
  year: number,
): { rows: GoalRow[]; totals: GoalCounts } {
  const inYear = encounters.filter(
    (encounter) =>
      GOAL_ENCOUNTER_TYPES.includes(encounter.encounterType) && yearOf(encounter) === year,
  );

  const bySocialWorker = groupBy(inYear, (encounter) => usernameToName(encounter.username ?? ''));

  const rows = Object.entries(bySocialWorker)
    .map(([socialWorker, theirs]): GoalRow => {
      const patient = theirs.filter((encounter) => encounter.encounterType === 'patient');
      const months = range(1, 13).map((month) =>
        sumBy(
          patient.filter((encounter) => monthOf(encounter) === month),
          completedAssessments,
        ),
      );

      return {
        socialWorker,
        months,
        total: sum(months),
        declined: sumBy(patient, declinedAssessments),
      };
    })
    .sort((a, b) => a.socialWorker.localeCompare(b.socialWorker));

  return {
    rows,
    totals: {
      months: range(12).map((i) => sumBy(rows, (row) => row.months[i])),
      total: sumBy(rows, 'total'),
      declined: sumBy(rows, 'declined'),
    },
  };
}
