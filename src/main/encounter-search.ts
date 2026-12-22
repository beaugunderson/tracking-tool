/** What the Encounters page and the patient form can search a user's encounters by. */
export interface EncounterSearch {
  encounterType?: string;
  patientNamePattern?: string;
  /** Matches part of the name of any of an encounter's providers. */
  providerPattern?: string;
  encounterDate?: string;
  /** The whole Providence MRN. */
  providenceMrn?: string;
  /** The whole Swedish MRN. */
  mrn?: string;
}

function containing(text: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/** The NeDB query for a search; empty values are left out of it. */
export function searchCriteria({
  encounterType,
  patientNamePattern,
  providerPattern,
  encounterDate,
  providenceMrn,
  mrn,
}: EncounterSearch): Record<string, unknown> {
  const criteria: Record<string, unknown> = { encounterType: { $exists: true } };

  if (encounterType && encounterType !== 'All') {
    criteria.encounterType = encounterType.toLowerCase();
  }

  if (patientNamePattern) {
    criteria.patientName = containing(patientNamePattern);
  }

  if (providerPattern) {
    // md is a list, and NeDB matches a list when any of its items match
    criteria.md = containing(providerPattern);
  }

  if (encounterDate) {
    criteria.encounterDate = encounterDate;
  }

  if (providenceMrn) {
    criteria.providenceMrn = providenceMrn;
  }

  if (mrn) {
    criteria.mrn = mrn;
  }

  return criteria;
}
