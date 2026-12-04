/**
 * Reading encounters files: NeDB's format, and the data migrations applied in memory. Imports
 * nothing from Electron, so the encounter workers can use it.
 */
import { formatDatabase, parseDate } from '../shared/date-utils';
import { isAfter, subYears } from 'date-fns';
import { type RawEncounter } from '../shared/transform';

/**
 * Goals of Care is either checked directly on the form or, on encounters
 * predating the field, implied by the four legacy Advanced Care Planning
 * interventions it replaced. Never turns an existing true back into false.
 */
export function deriveGoalsOfCare(encounter: RawEncounter): boolean {
  return Boolean(
    encounter.goalsOfCare ||
    encounter.facilitation ||
    encounter.valuesAssessment ||
    encounter.advancedIllness ||
    encounter.formCompletion,
  );
}

/**
 * Parse NeDB content (newline-delimited JSON, append-only): later entries
 * for the same _id override earlier ones, and $$deleted entries remove docs.
 */
export function parseNedbContent<T extends { _id?: string }>(content: string): T[] {
  const byId = new Map<string, T>();

  for (const line of content.split('\n')) {
    if (!line) continue;
    try {
      const doc = JSON.parse(line);
      if (doc.$$deleted && doc._id) {
        byId.delete(doc._id);
      } else if (doc._id) {
        byId.set(doc._id, doc);
      }
    } catch {
      // Skip malformed lines (partial writes, corruption)
    }
  }

  return Array.from(byId.values());
}

/**
 * Apply data migrations in memory (no NeDB queries needed). Idempotent. Changes the encounters
 * themselves, which are freshly parsed: copying most of them costs more than the migrations.
 */
export function applyMigrationsInMemory(encounters: RawEncounter[]): RawEncounter[] {
  const now = new Date();

  for (const encounter of encounters) {
    if (encounter.encounterType === 'patient') {
      encounter.goalsOfCare = deriveGoalsOfCare(encounter);

      const dateOfBirth = parseDate(encounter.dateOfBirth);
      if (dateOfBirth && isAfter(dateOfBirth, now)) {
        encounter.dateOfBirth = formatDatabase(subYears(dateOfBirth, 100));
      }
    }

    if (
      (encounter.encounterType === 'patient' || encounter.encounterType === 'community') &&
      encounter.externalSupportiveCare &&
      !encounter.otherCommunityResources
    ) {
      encounter.otherCommunityResources = true;
    }
  }

  return encounters;
}

/** An encounters file's encounters: parsed, migrated, and labeled with whose file it is. */
export function readEncounters(content: string, username: string): RawEncounter[] {
  const encounters = applyMigrationsInMemory(
    parseNedbContent<RawEncounter>(content).filter((doc) => doc.encounterType),
  );
  for (const encounter of encounters) {
    encounter.username = username;
  }
  return encounters;
}
