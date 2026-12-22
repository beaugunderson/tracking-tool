import { groupBy, range, sum, sumBy, uniq } from 'lodash';
import { SCORE_DECLINED, type TransformedEncounter } from '../../../shared/transform';
import { usernameToName } from '../../../shared/usernames';

/** The assessments that count toward the goal. */
const GOAL_INTERVENTIONS = ['PHQ', 'GAD', 'MoCA', 'Suicide/Homicide', 'Other Assessment'];

const GOAL_ENCOUNTER_TYPES = ['patient', 'community'];

export interface GoalCounts {
  /** Patient encounters with at least one assessment, declined or not, in each month, January first. */
  months: number[];
  total: number;
  /**
   * The total over the year's months from the first one the social worker ever tracked, through
   * December or the current month; null when none of those months has come yet.
   */
  average: number | null;
  /** PHQs, GADs and MoCAs the patient declined. */
  declined: number;
}

export interface GoalRow extends GoalCounts {
  socialWorker: string;
}

const yearOf = (encounter: TransformedEncounter) => Number(encounter.encounterDate.slice(0, 4));

const monthOf = (encounter: TransformedEncounter) => Number(encounter.encounterDate.slice(5, 7));

function declinedAssessments(encounter: TransformedEncounter) {
  return [encounter.phqScoreLabel, encounter.gadScoreLabel, encounter.mocaScoreLabel].filter(
    (label) => label === SCORE_DECLINED,
  ).length;
}

function hasAssessment(encounter: TransformedEncounter) {
  return encounter.interventions.some((intervention) => GOAL_INTERVENTIONS.includes(intervention));
}

/** The years to choose from, newest first. */
export function goalYears(encounters: TransformedEncounter[], currentYear: number): number[] {
  const years = encounters
    .filter((encounter) => GOAL_ENCOUNTER_TYPES.includes(encounter.encounterType))
    .map(yearOf);

  return uniq([currentYear, ...years]).sort((a, b) => b - a);
}

const socialWorkerOf = (encounter: TransformedEncounter) =>
  usernameToName(encounter.username ?? '');

/** Each social worker's first tracked month, of any encounter type, as `year * 12 + month`. */
function firstMonths(encounters: TransformedEncounter[]) {
  const first = new Map<string, number>();

  for (const encounter of encounters) {
    if (!encounter.encounterDate) {
      continue;
    }

    const month = yearOf(encounter) * 12 + monthOf(encounter);
    const name = socialWorkerOf(encounter);
    const earliest = first.get(name);

    if (earliest === undefined || month < earliest) {
      first.set(name, month);
    }
  }

  return first;
}

/**
 * `total` over `year`'s months from `firstMonth` (`year * 12 + month`) through December, or
 * through `today`'s month in the current year.
 */
function monthlyAverage(total: number, year: number, firstMonth: number, today: Date) {
  const todayYear = today.getFullYear();
  // none of a future year's months have come
  let last = 0;

  if (year < todayYear) {
    last = 12;
  } else if (year === todayYear) {
    last = today.getMonth() + 1;
  }

  const first = Math.max(1, firstMonth - year * 12);
  const months = last - first + 1;

  return months > 0 ? total / months : null;
}

/**
 * Patient encounters with an assessment that each social worker had in `year`. Everyone with a
 * patient or community encounter that year has a row, including those with no assessments;
 * `onlySocialWorker` keeps that person's row alone.
 */
export function annualGoal(
  encounters: TransformedEncounter[],
  year: number,
  today: Date = new Date(),
  onlySocialWorker?: string,
): { rows: GoalRow[]; totals: GoalCounts } {
  const inYear = encounters.filter(
    (encounter) =>
      GOAL_ENCOUNTER_TYPES.includes(encounter.encounterType) &&
      yearOf(encounter) === year &&
      (onlySocialWorker === undefined || socialWorkerOf(encounter) === onlySocialWorker),
  );

  const bySocialWorker = groupBy(inYear, socialWorkerOf);
  const first = firstMonths(encounters);
  // a person with encounters this year tracked by this year at the latest
  const firstOf = (socialWorker: string) => first.get(socialWorker) ?? year * 12 + 1;

  const rows = Object.entries(bySocialWorker)
    .map(([socialWorker, theirs]): GoalRow => {
      const patient = theirs.filter((encounter) => encounter.encounterType === 'patient');
      const assessed = patient.filter(hasAssessment);
      const months = range(1, 13).map(
        (month) => assessed.filter((encounter) => monthOf(encounter) === month).length,
      );
      const total = sum(months);

      return {
        socialWorker,
        months,
        total,
        average: monthlyAverage(total, year, firstOf(socialWorker), today),
        declined: sumBy(patient, declinedAssessments),
      };
    })
    .sort((a, b) => a.socialWorker.localeCompare(b.socialWorker));

  const total = sumBy(rows, 'total');
  // the team's months start with the first of anyone's
  const teamFirst = Math.min(...rows.map((row) => firstOf(row.socialWorker)));

  return {
    rows,
    totals: {
      months: range(12).map((i) => sumBy(rows, (row) => row.months[i])),
      total,
      average: rows.length > 0 ? monthlyAverage(total, year, teamFirst, today) : null,
      declined: sumBy(rows, 'declined'),
    },
  };
}
