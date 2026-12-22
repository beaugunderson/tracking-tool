import './LinkMrnReport.css';
import React, { useCallback } from 'react';
import { Button, Checkbox, Confirm, Input, Radio, Table } from 'semantic-ui-react';

const log = { debug: (...args: unknown[]) => window.trackingTool.logDebug(...args) };
import { chain, Dictionary, each, groupBy, map, sortBy } from 'lodash';
import { ErrorMessage } from '../ErrorMessage';
import {
  EXCLUDE_STRING_VALUE,
  type ReportProgress,
  type TransformedEncounter,
} from '../../../shared/transform';
import { Fix } from '../../../shared/fix';
import { formatDatabase, formatDisplay, parseDate } from '../../../shared/date-utils';
import {
  namesRepresentSamePerson,
  obfuscateDate,
  obfuscateNumber,
  obfuscateString,
} from '../utilities';
import { PageLoader } from '../components/PageLoader';
import { transform } from './load-encounters';
import { usernameToName } from '../../../shared/usernames';

function hasMultipleMrns(encounters: TransformedEncounter[]) {
  const swedishMrns = new Set();
  const providenceMrns = new Set();

  const cooccurrences = [];

  for (const encounter of encounters) {
    const swedishMrn =
      encounter.mrn && encounter.mrn !== EXCLUDE_STRING_VALUE ? encounter.mrn : null;

    const providenceMrn =
      encounter.providenceMrn && encounter.providenceMrn !== EXCLUDE_STRING_VALUE
        ? encounter.providenceMrn
        : null;

    if (swedishMrn) {
      swedishMrns.add(swedishMrn);
    }

    if (providenceMrn) {
      providenceMrns.add(providenceMrn);
    }

    if (swedishMrn && providenceMrn) {
      cooccurrences.push([swedishMrn, providenceMrn]);
    }
  }

  if (swedishMrns.size > 1) {
    return true;
  }

  if (providenceMrns.size > 1) {
    return true;
  }

  if (swedishMrns.size === 1 && providenceMrns.size === 1 && !cooccurrences.length) {
    return true;
  }

  return false;
}

function hasSingleMrn(encounters: TransformedEncounter[]) {
  const swedishMrns = new Set();
  const providenceMrns = new Set();

  for (const encounter of encounters) {
    const swedishMrn =
      encounter.mrn && encounter.mrn !== EXCLUDE_STRING_VALUE ? encounter.mrn : null;

    const providenceMrn =
      encounter.providenceMrn && encounter.providenceMrn !== EXCLUDE_STRING_VALUE
        ? encounter.providenceMrn
        : null;

    if (swedishMrn) {
      swedishMrns.add(swedishMrn);
    }

    if (providenceMrn) {
      providenceMrns.add(providenceMrn);
    }
  }

  if (swedishMrns.size === 1 || providenceMrns.size === 1) {
    return true;
  }

  return false;
}

type SameName = (a: string, b: string) => boolean;

/**
 * namesRepresentSamePerson, remembering each pair of names it has compared: a patient's name
 * repeats on every one of their encounters, and the comparison is the report's main cost.
 */
function rememberingSameName(): SameName {
  const answers = new Map<string, boolean>();
  return (a, b) => {
    const key = `${a}\u0000${b}`;
    let answer = answers.get(key);
    if (answer === undefined) {
      answer = namesRepresentSamePerson(a, b);
      answers.set(key, answer);
    }
    return answer;
  };
}

const similarNames = (sameName: SameName) => (a: TransformedEncounter, b: TransformedEncounter) =>
  sameName(a.patientName, b.patientName);

const differentBirthDatesOrDissimilarNames =
  (sameName: SameName) => (a: TransformedEncounter, b: TransformedEncounter) =>
    a.formattedDateOfBirth !== b.formattedDateOfBirth || !sameName(a.patientName, b.patientName);

/**
 * Splits encounters into sets: each set is the first remaining encounter and every remaining
 * encounter similarityFn matches with it, in their original order. similarityFn reads only the
 * patient's name and date of birth, so a set compares each distinct pair of those once, rather
 * than each encounter: a patient can have hundreds of encounters under one MRN.
 */
function similaritySets(
  encounters: TransformedEncounter[],
  similarityFn: (a: TransformedEncounter, b: TransformedEncounter) => boolean,
): TransformedEncounter[][] {
  // the remaining encounters' indexes, by name and date of birth, each list in order
  const remaining = new Map<string, number[]>();
  encounters.forEach((encounter, index) => {
    const key = `${encounter.formattedDateOfBirth}\u0000${encounter.patientName}`;
    const indexes = remaining.get(key);
    if (indexes) indexes.push(index);
    else remaining.set(key, [index]);
  });

  const sets: TransformedEncounter[][] = [];
  while (remaining.size > 0) {
    // the first remaining encounter heads one of the lists
    let firstKey = '';
    let first = Infinity;
    for (const [key, [head]] of remaining) {
      if (head < first) {
        first = head;
        firstKey = key;
      }
    }

    const firstIndexes = remaining.get(firstKey)!;
    firstIndexes.shift();
    if (firstIndexes.length === 0) remaining.delete(firstKey);

    const set = [first];
    for (const [key, indexes] of remaining) {
      if (similarityFn(encounters[first], encounters[indexes[0]])) {
        set.push(...indexes);
        remaining.delete(key);
      }
    }

    // every other remaining encounter came after the first one
    set.sort((a, b) => a - b);
    sets.push(set.map((index) => encounters[index]));
  }

  return sets;
}

function makeGroups(
  group: { [name: string]: TransformedEncounter[] },
  similarityFn: (a: TransformedEncounter, b: TransformedEncounter) => boolean,
  needsMatchingFn: (encounters: TransformedEncounter[]) => boolean,
) {
  const pendingMatches: TransformedEncounter[][] = [];

  each(group, (encounters) => {
    const sets = similaritySets(encounters, similarityFn);

    sets.forEach((set) => {
      if (set.length > 1 && needsMatchingFn(set)) {
        pendingMatches.push(set);
      }
    });
  });

  return pendingMatches;
}

function groupName(encounters: TransformedEncounter[]): string {
  return encounters.map((encounter) => encounter.uniqueId).join('-');
}

function topByProperty(
  encounters: TransformedEncounter[],
  property: 'formattedDateOfBirth' | 'mrn' | 'providenceMrn',
): string | null {
  const top = chain(encounters)
    .filter((encounter) => encounter[property] && encounter[property] !== EXCLUDE_STRING_VALUE)
    .countBy(property)
    .toPairs()
    .sortBy((pair) => -pair[1])
    .first()
    .value();

  if (top) {
    return top[0] as string;
  }

  return null;
}

function formatGroup(encounters: TransformedEncounter[], type: string): Group {
  return {
    canonicalDateOfBirth: topByProperty(encounters, 'formattedDateOfBirth'),
    canonicalSwedishMrn: topByProperty(encounters, 'mrn'),
    canonicalProvidenceMrn: topByProperty(encounters, 'providenceMrn'),
    encounters,
    id: groupName(encounters),
    type,
  };
}

function formatGroups(groups: TransformedEncounter[][], type: string): Group[] {
  return groups.map((encounters) => formatGroup(encounters, type));
}

interface Group {
  canonicalDateOfBirth: string | null;
  canonicalSwedishMrn: string | null;
  canonicalProvidenceMrn: string | null;
  encounters: TransformedEncounter[];
  id: string;
  type: string;
}

export function constructPendingMatchGroups(encounters: TransformedEncounter[]): Group[] {
  const byDOB = groupBy(
    encounters.filter((encounter) => encounter.formattedDateOfBirth),
    'formattedDateOfBirth',
  );

  const bySwedishMrn = groupBy(
    encounters.filter((encounter) => encounter.mrn),
    'mrn',
  );

  const byProvidenceMrn = groupBy(
    encounters.filter((encounter) => encounter.providenceMrn),
    'providenceMrn',
  );

  const sameName = rememberingSameName();

  const samePatientDifferentMrns = formatGroups(
    makeGroups(byDOB, similarNames(sameName), hasMultipleMrns),
    'same-patient-different-mrns',
  );

  const sameSwedishMrnDifferentPatients = formatGroups(
    makeGroups(bySwedishMrn, differentBirthDatesOrDissimilarNames(sameName), hasSingleMrn),
    'same-swedish-mrn-different-patients',
  );

  const sameProvidenceMrnDifferentPatients = formatGroups(
    makeGroups(byProvidenceMrn, differentBirthDatesOrDissimilarNames(sameName), hasSingleMrn),
    'same-providence-mrn-different-patients',
  );

  const pendingMatches = [
    ...samePatientDifferentMrns,
    ...sameSwedishMrnDifferentPatients,
    ...sameProvidenceMrnDifferentPatients,
  ];

  const uniqueMatches = {};

  for (const group of pendingMatches) {
    uniqueMatches[group.id] = group;
  }

  return Object.values(uniqueMatches);
}

enum SAVE_STATUS {
  UNSAVED = 1,
  SAVING = 2,
  SAVED = 3,
}

enum MODE {
  MAKE_FIXES = 'MAKE_FIXES',
  SHOW_FIXES = 'SHOW_FIXES',
}

const TYPE_MAP = {
  'same-patient-different-mrns': 'Same patient, different MRNs',
  'same-swedish-mrn-different-patients': 'Same Swedish MRN, different patients',
  'same-providence-mrn-different-patients': 'Same Providence MRN, different patients',
} as const;

interface LinkMrnReportProps {}

interface LinkMrnReportState {
  changedRows: {
    [uniquedId: string]: {
      dateOfBirth?: string;
      mrn?: string;
      providenceMrn?: string;
    };
  };
  encounters: TransformedEncounter[];
  error?: Error;
  fixes: Fix[];
  loadError?: string | null;
  loadProgress?: ReportProgress | null;
  loadStartTime?: number;
  mode: MODE;
  mrnInferenceEnabled: boolean;
  obfuscated: boolean;
  pendingMatchGroups: Group[];
  pendingMatchGroupsByType: Dictionary<Group[]>;
  saveStatuses: { [uniqueId: string]: SAVE_STATUS };
  /** The fix waiting on the delete confirmation. */
  confirmFixDeletion?: Fix | null;
}

/** The _id of each encounter's newest fix, the one reports apply. */
export function fixesInEffect(fixes: Fix[]): Set<string | undefined> {
  const newest = new Map<string, Fix>();

  for (const fix of fixes) {
    const current = newest.get(fix.uniqueId);
    if (!current || new Date(fix.createdAt) >= new Date(current.createdAt)) {
      newest.set(fix.uniqueId, fix);
    }
  }

  return new Set([...newest.values()].map((fix) => fix._id));
}

type EncounterRowProps = {
  canonicalDateOfBirth: string | null;
  canonicalProvidenceMrn: string | null;
  canonicalSwedishMrn: string | null;
  changedRow: { dateOfBirth?: string; mrn?: string; providenceMrn?: string } | undefined;
  encounter: TransformedEncounter;
  obfuscated: boolean;
  onFieldChange: (uniqueId: string, field: string, value: string) => void;
  onSave: (encounter: TransformedEncounter, mrn: string, providenceMrn: string) => void;
  saveStatus: SAVE_STATUS | undefined;
};

function EncounterRow({
  canonicalDateOfBirth,
  canonicalProvidenceMrn,
  canonicalSwedishMrn,
  changedRow,
  encounter,
  obfuscated,
  onFieldChange,
  onSave,
  saveStatus,
}: EncounterRowProps) {
  const providenceMrn =
    encounter.providenceMrn === EXCLUDE_STRING_VALUE ? '' : encounter.providenceMrn;
  const mrn = encounter.mrn === EXCLUDE_STRING_VALUE ? '' : encounter.mrn;
  const saveDisabled =
    !changedRow ||
    ('mrn' in changedRow && changedRow.mrn === encounter.mrn) ||
    ('providenceMrn' in changedRow && changedRow.providenceMrn === encounter.providenceMrn);

  const handleDateOfBirthChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: string }) => {
      const parsed = parseDate(data.value);
      if (!parsed) return;

      onFieldChange(encounter.uniqueId, 'dateOfBirth', formatDatabase(parsed));
    },
    [encounter.uniqueId, onFieldChange],
  );

  const handleProvidenceMrnChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: string }) => {
      onFieldChange(encounter.uniqueId, 'providenceMrn', data.value);
    },
    [encounter.uniqueId, onFieldChange],
  );

  const handleMrnChange = useCallback(
    (_e: React.SyntheticEvent, data: { value?: string }) => {
      onFieldChange(encounter.uniqueId, 'mrn', data.value);
    },
    [encounter.uniqueId, onFieldChange],
  );

  const handleSave = useCallback(
    () => onSave(encounter, mrn, providenceMrn),
    [encounter, mrn, providenceMrn, onSave],
  );

  return (
    <Table.Row>
      <Table.Cell>{usernameToName(encounter.username)}</Table.Cell>

      <Table.Cell>
        {obfuscated ? obfuscateString(encounter.patientName) : encounter.patientName}
      </Table.Cell>

      <Table.Cell>{formatDisplay(encounter.parsedEncounterDate)}</Table.Cell>

      <Table.Cell>
        {obfuscated ? (
          obfuscateDate(encounter.formattedDateOfBirth)
        ) : (
          <Input
            defaultValue={encounter.formattedDateOfBirth}
            negative={
              canonicalDateOfBirth && encounter.formattedDateOfBirth !== canonicalDateOfBirth
            }
            onChange={handleDateOfBirthChange}
          />
        )}
      </Table.Cell>

      <Table.Cell negative={canonicalProvidenceMrn && providenceMrn !== canonicalProvidenceMrn}>
        {obfuscated ? (
          obfuscateNumber(providenceMrn)
        ) : (
          <Input defaultValue={providenceMrn} onChange={handleProvidenceMrnChange} />
        )}
      </Table.Cell>

      <Table.Cell negative={canonicalSwedishMrn && mrn !== canonicalSwedishMrn}>
        {obfuscated ? (
          obfuscateNumber(mrn)
        ) : (
          <Input defaultValue={mrn} onChange={handleMrnChange} />
        )}
      </Table.Cell>

      <Table.Cell>
        {!obfuscated && (
          <Button
            className="link-mrn-save-button"
            color={saveStatus === SAVE_STATUS.SAVED ? 'green' : 'blue'}
            disabled={saveDisabled}
            loading={saveStatus === SAVE_STATUS.SAVING}
            onClick={handleSave}
          >
            {saveStatus === SAVE_STATUS.SAVED ? 'Saved!' : 'Save'}
          </Button>
        )}
      </Table.Cell>
    </Table.Row>
  );
}

export class LinkMrnReport extends React.Component<LinkMrnReportProps, LinkMrnReportState> {
  static whyDidYouRender = {
    logOnDifferentValues: true,
  };

  state: LinkMrnReportState = {
    changedRows: {},
    encounters: [],
    error: null,
    fixes: [],
    mode: MODE.MAKE_FIXES,
    mrnInferenceEnabled: true,
    obfuscated: false,
    pendingMatchGroups: [],
    pendingMatchGroupsByType: {},
    saveStatuses: {},
  };

  handleObfuscatedChange = (_e: React.SyntheticEvent, data: { checked?: boolean }) =>
    this.setState({ obfuscated: data.checked });

  handleMrnInferenceToggle = () => {
    this.setState(
      (state) => ({
        mrnInferenceEnabled: !state.mrnInferenceEnabled,
      }),
      async () => {
        await this.loadEncounters(this.state.mrnInferenceEnabled);
      },
    );
  };

  handleModeChange = (_e: React.SyntheticEvent, { value }: { value?: string | number }) =>
    this.setState({ mode: value as MODE });

  handleFieldChange = (uniqueId: string, field: string, value: string) => {
    this.setState((state) => ({
      changedRows: {
        ...state.changedRows,
        [uniqueId]: {
          ...state.changedRows[uniqueId],
          [field]: value,
        },
      },
      saveStatuses: {
        ...state.saveStatuses,
        [uniqueId]: SAVE_STATUS.UNSAVED,
      },
    }));
  };

  handleSave = async (encounter: TransformedEncounter, mrn: string, providenceMrn: string) => {
    const { changedRows } = this.state;

    if (!changedRows[encounter.uniqueId]) {
      return;
    }

    const record: Fix = {
      uniqueId: encounter.uniqueId,
      dateOfBirth: changedRows[encounter.uniqueId].dateOfBirth || encounter.dateOfBirth,
      mrn: changedRows[encounter.uniqueId].mrn || mrn,
      providenceMrn: changedRows[encounter.uniqueId].providenceMrn || providenceMrn,
    };

    this.setState((state) => ({
      saveStatuses: {
        ...state.saveStatuses,
        [encounter.uniqueId]: SAVE_STATUS.SAVING,
      },
    }));

    try {
      await window.trackingTool.fixesInsert(record);
      this.setState((state) => ({
        saveStatuses: {
          ...state.saveStatuses,
          [encounter.uniqueId]: SAVE_STATUS.SAVED,
        },
      }));
    } catch (err) {
      this.setState({ error: err as Error });
    }
  };

  handleDeleteFixClick = (fix: Fix) => this.setState({ confirmFixDeletion: fix });

  handleDeleteFixCancel = () => this.setState({ confirmFixDeletion: null });

  handleDeleteFixConfirm = async () => {
    const { confirmFixDeletion, mrnInferenceEnabled } = this.state;
    this.setState({ confirmFixDeletion: null });

    if (!confirmFixDeletion?._id) {
      return;
    }

    try {
      await window.trackingTool.fixesRemove(confirmFixDeletion._id);
      // reload so the encounters show their data without the deleted fix
      await this.loadEncounters(mrnInferenceEnabled);
    } catch (err) {
      this.setState({ error: err as Error });
    }
  };

  async loadEncounters(mapMrns: boolean) {
    this.setState({ encounters: null, fixes: null, loadStartTime: Date.now() }, async () => {
      try {
        const allEncounters = await transform(mapMrns, true, (loadProgress) =>
          this.setState({ loadProgress }),
        );
        log.debug(`LinkMrnReport: loaded ${allEncounters.length} encounters`);
        this.setState({ loadProgress: null });
        const encounters = allEncounters.filter(
          (encounter) => encounter.encounterType === 'patient',
        );

        const fixes = await window.trackingTool.fixesGetAll();

        const pendingMatchGroups = constructPendingMatchGroups(encounters);
        const pendingMatchGroupsByType = groupBy(pendingMatchGroups, 'type');

        this.setState({
          encounters,
          fixes,
          pendingMatchGroups,
          pendingMatchGroupsByType,
        });
      } catch (err) {
        this.setState({ loadError: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  async componentDidMount() {
    log.debug('LinkMrnReport: loading');
    await window.trackingTool.fixesOpen();
    await this.loadEncounters(this.state.mrnInferenceEnabled);
  }

  render() {
    const { encounters, error, mode, mrnInferenceEnabled, obfuscated } = this.state;

    if (error) {
      return <ErrorMessage error={error} />;
    }

    if (!encounters) {
      return (
        <PageLoader
          error={this.state.loadError}
          progress={this.state.loadProgress}
          startTime={this.state.loadStartTime}
        />
      );
    }

    const header = (
      <div>
        <Checkbox
          checked={obfuscated}
          label="Obfuscate results"
          onChange={this.handleObfuscatedChange}
        />
        &nbsp;&nbsp;&nbsp;
        <Checkbox
          checked={mrnInferenceEnabled}
          label="Enable MRN inference"
          onClick={this.handleMrnInferenceToggle}
        />
        &nbsp;&nbsp;&nbsp;
        <Radio
          label="Make Fixes"
          name="mode"
          value={MODE.MAKE_FIXES}
          checked={mode === MODE.MAKE_FIXES}
          onChange={this.handleModeChange}
        />
        &nbsp;&nbsp;&nbsp;
        <Radio
          label="Show Fixes"
          name="mode"
          value={MODE.SHOW_FIXES}
          checked={mode === MODE.SHOW_FIXES}
          onChange={this.handleModeChange}
        />
      </div>
    );

    if (mode === MODE.MAKE_FIXES) {
      return this.renderMakeFixes(header);
    }

    return this.renderShowFixes(header);
  }

  renderMakeFixes(header: React.ReactElement) {
    const {
      changedRows,
      encounters,
      obfuscated,
      pendingMatchGroups,
      pendingMatchGroupsByType,
      saveStatuses,
    } = this.state;

    if (!encounters || encounters.length === 0) {
      return (
        <>
          {header}

          <h1>There are no encounters to display.</h1>
        </>
      );
    }

    return (
      <>
        {header}

        <h2>{pendingMatchGroups.length} groups to match</h2>

        {map(pendingMatchGroupsByType, (groups, type) => (
          <>
            <h3>{TYPE_MAP[type]}</h3>

            {groups.map((group, i) => (
              <Table key={i}>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell width={2}>Social Worker</Table.HeaderCell>
                    <Table.HeaderCell width={3}>Name</Table.HeaderCell>
                    <Table.HeaderCell width={2}>Encounter Date</Table.HeaderCell>
                    <Table.HeaderCell width={2}>Date of Birth</Table.HeaderCell>
                    <Table.HeaderCell width={2}>Providence MRN</Table.HeaderCell>
                    <Table.HeaderCell width={2}>Swedish MRN</Table.HeaderCell>
                    <Table.HeaderCell width={1} />
                  </Table.Row>
                </Table.Header>

                <Table.Body>
                  {sortBy(group.encounters, 'encounterDate').map((encounter) => (
                    <EncounterRow
                      canonicalDateOfBirth={group.canonicalDateOfBirth}
                      canonicalProvidenceMrn={group.canonicalProvidenceMrn}
                      canonicalSwedishMrn={group.canonicalSwedishMrn}
                      changedRow={changedRows[encounter.uniqueId]}
                      encounter={encounter}
                      key={encounter.uniqueId}
                      obfuscated={obfuscated}
                      onFieldChange={this.handleFieldChange}
                      onSave={this.handleSave}
                      saveStatus={saveStatuses[encounter.uniqueId]}
                    />
                  ))}
                </Table.Body>
              </Table>
            ))}
          </>
        ))}
      </>
    );
  }

  renderShowFixes(header: React.ReactElement) {
    const { confirmFixDeletion, fixes } = this.state;

    if (!fixes || fixes.length === 0) {
      return (
        <>
          {header}

          <h1>There are no fixes to display.</h1>
        </>
      );
    }

    const inEffect = fixesInEffect(fixes);
    // a fix doesn't record the name; it's on the encounter the fix applies to
    const encountersById = new Map(
      (this.state.encounters ?? []).map((encounter) => [encounter.uniqueId, encounter]),
    );
    // fixes made before September 2020 record no date of birth: show the encounter's
    const dateOfBirthOf = (fix: Fix) => {
      const dateOfBirth = fix.dateOfBirth || encountersById.get(fix.uniqueId)?.dateOfBirth || '';
      const parsed = dateOfBirth ? parseDate(dateOfBirth) : null;
      // a date it can't read is still worth seeing
      return parsed ? formatDisplay(parsed) : dateOfBirth;
    };
    const { obfuscated } = this.state;
    const hide = (value: string, obfuscate: (value: string) => string) =>
      obfuscated && value ? obfuscate(value) : value;

    return (
      <>
        {header}

        <h2>{fixes.length} fixes recorded</h2>

        <p>
          When an encounter has more than one fix, reports use the newest. Deleting it puts the one
          before it back in effect.
        </p>

        <Confirm
          open={Boolean(confirmFixDeletion)}
          content="Delete this fix? Reports will go back to the encounter's previous fix, or its original data if it has none."
          confirmButton="Delete"
          onCancel={this.handleDeleteFixCancel}
          onConfirm={this.handleDeleteFixConfirm}
        />

        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Created At</Table.HeaderCell>
              <Table.HeaderCell>Unique ID</Table.HeaderCell>
              <Table.HeaderCell>Patient Name</Table.HeaderCell>
              <Table.HeaderCell>Date of Birth</Table.HeaderCell>
              <Table.HeaderCell>Providence MRN</Table.HeaderCell>
              <Table.HeaderCell>Swedish MRN</Table.HeaderCell>
              <Table.HeaderCell>In effect</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>

          <Table.Body>
            {sortBy(fixes, 'createdAt').map((fix, i) => {
              return (
                <Table.Row key={fix._id ?? i}>
                  <Table.Cell>{formatDisplay(new Date(fix.createdAt))}</Table.Cell>
                  <Table.Cell>{fix.uniqueId}</Table.Cell>
                  <Table.Cell>
                    {hide(encountersById.get(fix.uniqueId)?.patientName ?? '', obfuscateString)}
                  </Table.Cell>
                  <Table.Cell>{hide(dateOfBirthOf(fix), obfuscateDate)}</Table.Cell>
                  <Table.Cell>{hide(fix.providenceMrn ?? '', obfuscateNumber)}</Table.Cell>
                  <Table.Cell>{hide(fix.mrn ?? '', obfuscateNumber)}</Table.Cell>
                  <Table.Cell>
                    {inEffect.has(fix._id) ? 'Yes' : 'No, a newer fix replaced it'}
                  </Table.Cell>
                  <Table.Cell>
                    <Button size="mini" onClick={() => this.handleDeleteFixClick(fix)}>
                      Delete
                    </Button>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      </>
    );
  }
}
