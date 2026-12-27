import './App.scss';

import className from 'classnames';
import React from 'react';
import { AnnualGoalReport } from './reporting/AnnualGoalReport';
import { Button, Confirm, Dropdown, Icon, Input, Statistic, Table } from 'semantic-ui-react';
import { chain, sumBy } from 'lodash';
import { ChooseUserForm } from './ChooseUserForm';
import { CommunityEncounter, CommunityEncounterForm } from './forms/CommunityEncounterForm';
import { CrisisReport } from './reporting/CrisisReport';
import { DataAuditReport } from './reporting/DataAuditReport';
import { DATE_FORMAT_DISPLAY } from './constants';
import { Encounter } from './types';
import { ENCOUNTER_TYPE_NAMES, ENCOUNTER_TYPES } from './options';
import { endOfMonth, format, isWithinInterval, startOfMonth } from 'date-fns';
import { ensureUserDirectoryExists, initStore, rootPathExists } from './store';
import { ErrorMessage } from './ErrorMessage';
import { fieldNameToName, OtherEncounter, OtherEncounterForm } from './forms/OtherEncounterForm';
import { FindBar } from './components/FindBar';
import { FirstTimeSetup } from './FirstTimeSetup';
import { formatDatabase, parseDate } from '../../shared/date-utils';
import { GridReport } from './reporting/GridReport';
import { InteractiveReport, ReportAudience, ReportKind } from './reporting/InteractiveReport';
import { LinkMrnReport } from './reporting/LinkMrnReport';
import { MENTAL_HEALTH_FIELD_NAMES } from './patient-interventions';
import { PageLoader } from './components/PageLoader';
import { PatientEncounter, PatientEncounterForm } from './forms/PatientEncounterForm';
import { StaffEncounter, StaffEncounterForm } from './forms/StaffEncounterForm';
import { SupervisoryReport } from './reporting/SupervisoryReport';
import { transformEncounter, transformEncounters } from '../../shared/transform';
import { usernameToName } from '../../shared/usernames';

function currentUserIn(users: string[]) {
  return users.indexOf(window.trackingTool.username) !== -1;
}

const isCaryn = () => currentUserIn(['carynstewart', 'lindce2']);

const canSeeAuditReport = () => currentUserIn(['beau', 'carynstewart', 'lindce2']);

const canSeeReporting = () =>
  currentUserIn([
    'beau',
    'carynstewart',
    'johnss1',
    'lindce2',
    'nejash1',
    'nordje1',
    'steven.robinson',
    'valejd1',
  ]);

const DELETE_BUTTON = <Button negative>Delete</Button>;

enum Page {
  Encounters = 0,
  EncounterFormPatient,
  EncounterFormCommunity,
  EncounterFormStaff,
  EncounterFormOther,
  FirstTimeSetupPage,
  ReportAudit,
  ReportCrisis,
  ReportGrid,
  ReportInteractive,
  ReportLink,
  ChooseUser,
  ReportOther,
  ReportSupervisory,
  ReportAnnualGoal,
}

const REPORT_PAGES = [
  Page.ReportAudit,
  Page.ReportCrisis,
  Page.ReportGrid,
  Page.ReportInteractive,
  Page.ReportLink,
  Page.ReportOther,
  Page.ReportSupervisory,
  Page.ReportAnnualGoal,
];

/** The reports everyone on the team can open; those who can't see reporting see only their own data. */
const TEAM_REPORT_PAGES = [Page.ReportInteractive, Page.ReportOther, Page.ReportAnnualGoal];

type AppState = {
  confirmDeletion: string | null;
  dbReady: boolean;
  /** Shows the app as the rest of the team sees it, for Caryn to demonstrate; Ctrl-D toggles it. */
  demo: boolean;
  encounter: Encounter | null;
  encounters: Encounter[];
  encounterSearchDate: string;
  encounterSearchPatientName: string;
  encounterSearchProvider: string;
  encounterSearchType: string;
  error?: string | Error;
  gads: number;
  interventions?: number;
  loading: boolean;
  mocas: number;
  page: Page;
  phqs: number;
  showReportNavigation: boolean;
  status: string[];
  username: string;
};

function firstPage(): Page {
  if (!rootPathExists()) {
    return Page.FirstTimeSetupPage;
  }

  if (isCaryn()) {
    return Page.ChooseUser;
  }

  return Page.Encounters;
}

export class App extends React.Component<{}, AppState> {
  state: AppState = {
    confirmDeletion: null,
    dbReady: false,
    demo: false,
    encounter: null,
    encounters: [],
    encounterSearchDate: '',
    encounterSearchPatientName: '',
    encounterSearchProvider: '',
    encounterSearchType: 'All',
    loading: true,
    page: Page.Encounters,
    interventions: 0,
    gads: 0,
    mocas: 0,
    phqs: 0,
    showReportNavigation: false,
    status: [],
    username: window.trackingTool.username,
  };

  handleReportsClick = () =>
    this.setState((state) => ({ showReportNavigation: !state.showReportNavigation }));

  encounterToPage(encounter: Encounter): Page {
    switch (encounter.encounterType) {
      case 'patient':
        return Page.EncounterFormPatient;

      case 'community':
        return Page.EncounterFormCommunity;

      case 'staff':
        return Page.EncounterFormStaff;

      case 'other':
        return Page.EncounterFormOther;

      default:
        throw new Error(`Unknown encounter type: ${(encounter as Encounter).encounterType}`);
    }
  }

  editEncounter = (encounter: Encounter) =>
    this.setState({ page: this.encounterToPage(encounter), encounter });

  searchPatients = async () => {
    const {
      encounterSearchDate,
      encounterSearchPatientName,
      encounterSearchProvider,
      encounterSearchType,
    } = this.state;

    const parsedSearchDate = parseDate(encounterSearchDate);

    const isDefaultCriteria =
      encounterSearchType === 'All' &&
      !encounterSearchPatientName &&
      !encounterSearchProvider &&
      !parsedSearchDate;

    // only patient encounters have a patient and providers
    const includesPatients = encounterSearchType === 'All' || encounterSearchType === 'Patient';

    try {
      const docs = await window.trackingTool.dbSearch({
        encounterType: encounterSearchType,
        patientNamePattern: includesPatients ? encounterSearchPatientName : undefined,
        providerPattern: includesPatients ? encounterSearchProvider : undefined,
        encounterDate: parsedSearchDate ? formatDatabase(parsedSearchDate) : undefined,
      });

      const resultsToReturn = isDefaultCriteria ? 50 : 500;

      const encounters = chain(docs)
        .sortBy('patientName')
        .reverse()
        .sortBy(['encounterDate', 'createdAt'])
        .reverse()
        .slice(0, resultsToReturn)
        .value();

      this.setState({ encounters });
    } catch (err) {
      this.setState({ error: err as Error });
    }
  };

  async updateAssessments() {
    try {
      const results = await window.trackingTool.dbFindAll();

      const now = new Date();
      const monthInterval = { start: startOfMonth(now), end: endOfMonth(now) };

      const monthEncounters = transformEncounters(results as PatientEncounter[], true, (msg) =>
        window.trackingTool.logDebug(msg),
      ).filter((encounter) => isWithinInterval(encounter.parsedEncounterDate, monthInterval));

      const gads = monthEncounters.filter((encounter) => !!encounter.gad).length;
      const mocas = monthEncounters.filter((encounter) => !!encounter.moca).length;
      const phqs = monthEncounters.filter((encounter) => !!encounter.phq).length;

      const interventions = sumBy(monthEncounters, (encounter) =>
        sumBy(MENTAL_HEALTH_FIELD_NAMES, (field) => (encounter[field] ? 1 : 0)),
      );

      this.setState({ gads, mocas, phqs, interventions });
    } catch {
      // ignore errors in assessment update
    }
  }

  appendStatus = (line: string) =>
    this.setState((state) => ({
      status: [...state.status, line],
    }));

  async initialize() {
    try {
      await ensureUserDirectoryExists(this.state.username, this.appendStatus);

      this.appendStatus('Opening encounters database');
      await window.trackingTool.dbOpen(this.state.username);

      if (this.state.username === 'beau') {
        // @ts-expect-error createFakeEncounters is a debug helper attached to window
        window.createFakeEncounters = async () =>
          (await import('./generate-data')).insertExamples();
      }

      this.appendStatus('Initializing search state');
      await this.searchPatients();

      this.appendStatus('Updating assessments');
      await this.updateAssessments();

      this.setState({ dbReady: true });
    } catch (error) {
      this.setState({ error: error as Error });
    }
  }

  canSeeReporting = () => canSeeReporting() && !this.state.demo;

  handleKeyDown = (e: KeyboardEvent) => {
    const isCtrlD =
      e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'd';

    if (!isCtrlD || e.repeat || !isCaryn()) {
      return;
    }

    e.preventDefault();
    this.setState(({ demo, page }) => {
      // a report the team can't open gives way to one they can
      const hidden = !demo && REPORT_PAGES.includes(page) && !TEAM_REPORT_PAGES.includes(page);
      return { demo: !demo, page: hidden ? Page.ReportInteractive : page };
    });
  };

  componentWillUnmount() {
    window.removeEventListener('keydown', this.handleKeyDown);
  }

  async componentDidMount() {
    window.addEventListener('keydown', this.handleKeyDown);
    await initStore();

    const page = firstPage();

    if (page === Page.FirstTimeSetupPage || page === Page.ChooseUser) {
      this.setState({ page, loading: false });
      return;
    }

    this.setState({ page, loading: false });
    await this.initialize();
  }

  componentDidUpdate(_prevProps: {}, prevState: AppState) {
    // scroll to top when we come back
    if (this.state.page !== prevState.page) {
      window.scroll({
        top: 0,
        left: 0,
      });
    }

    if (
      (this.state.page === Page.Encounters && prevState.page !== Page.Encounters) ||
      this.state.encounterSearchDate !== prevState.encounterSearchDate ||
      this.state.encounterSearchPatientName !== prevState.encounterSearchPatientName ||
      this.state.encounterSearchProvider !== prevState.encounterSearchProvider ||
      this.state.encounterSearchType !== prevState.encounterSearchType
    ) {
      this.searchPatients();
      this.updateAssessments();
    }
  }

  handleCancel = () => this.setState({ encounter: null, page: Page.Encounters });

  handleComplete = (error?: Error | string) => {
    this.setState({ encounter: null, page: Page.Encounters, error });
  };

  handleDeleteClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    this.setState({ confirmDeletion: e.currentTarget.dataset.id });
  };

  handleEncounterSearchDateChange = (_e: React.SyntheticEvent, { value }: { value: string }) =>
    this.setState({ encounterSearchDate: value });

  handleEncounterSearchTypeChange = (_e: React.SyntheticEvent, { value }: { value?: unknown }) =>
    this.setState({ encounterSearchType: value as string });

  handleClearPatientNameSearch = () => this.setState({ encounterSearchPatientName: '' });

  handleEncounterSearchPatientNameChange = (
    _e: React.SyntheticEvent,
    { value }: { value: string },
  ) => {
    this.setState({ encounterSearchPatientName: value });
  };

  handleClearProviderSearch = () => this.setState({ encounterSearchProvider: '' });

  handleEncounterSearchProviderChange = (
    _e: React.SyntheticEvent,
    { value }: { value: string },
  ) => {
    this.setState({ encounterSearchProvider: value });
  };

  handleConfirmCancel = () => this.setState({ confirmDeletion: null });

  handleConfirmDelete = async () => {
    try {
      await window.trackingTool.dbRemove({ _id: this.state.confirmDeletion });
      await this.searchPatients();
      this.setState({ confirmDeletion: null });
    } catch (err) {
      this.setState({ error: err as Error });
    }
  };

  handleRowClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
    const index = parseInt(e.currentTarget.dataset.index!, 10);
    this.editEncounter(this.state.encounters[index]);
  };

  clearSearchIcon = (<Icon link name="delete" onClick={this.handleClearPatientNameSearch} />);

  clearProviderSearchIcon = (<Icon link name="delete" onClick={this.handleClearProviderSearch} />);

  handleFirstTimeSetupComplete = () =>
    this.initialize().then(() => this.setState({ page: Page.Encounters }));

  handleChooseUserComplete = (name: string) =>
    this.setState({ username: name }, () =>
      this.initialize().then(() => this.setState({ page: Page.Encounters, username: name })),
    );

  renderPage() {
    const { encounter, page, error, status, dbReady } = this.state;

    if (error) {
      return <ErrorMessage error={error} />;
    }

    if (!dbReady) {
      return <PageLoader status={status} />;
    }

    const userName = window.trackingTool.username;

    switch (page) {
      case Page.ReportCrisis:
        return <CrisisReport />;

      case Page.ReportAudit:
        return <DataAuditReport />;

      case Page.ReportGrid:
        return <GridReport />;

      case Page.ReportLink:
        return <LinkMrnReport />;

      case Page.ReportSupervisory:
        return <SupervisoryReport />;

      case Page.ReportAnnualGoal:
        // everyone else sees only their own row; by name, since one person can have two usernames
        return (
          <AnnualGoalReport
            onlySocialWorker={this.canSeeReporting() ? undefined : usernameToName(userName)}
          />
        );

      case Page.ReportInteractive:
      case Page.ReportOther: {
        const kind = page === Page.ReportOther ? ReportKind.OTHER : ReportKind.INTERACTIVE;
        const audience = this.canSeeReporting()
          ? ReportAudience.ADMINISTRATOR
          : ReportAudience.INDIVIDUAL;

        return (
          <InteractiveReport
            audience={audience}
            // a separate instance per report and audience, so switching between them reloads
            key={`${kind}-${audience}`}
            kind={kind}
            username={userName}
          />
        );
      }

      case Page.EncounterFormPatient:
        return (
          <PatientEncounterForm
            encounter={encounter as PatientEncounter}
            onCancel={this.handleCancel}
            onComplete={this.handleComplete}
            username={userName}
          />
        );

      case Page.EncounterFormCommunity:
        return (
          <CommunityEncounterForm
            encounter={encounter as CommunityEncounter}
            onCancel={this.handleCancel}
            onComplete={this.handleComplete}
          />
        );

      case Page.EncounterFormStaff:
        return (
          <StaffEncounterForm
            encounter={encounter as StaffEncounter}
            onCancel={this.handleCancel}
            onComplete={this.handleComplete}
          />
        );

      case Page.EncounterFormOther:
        return (
          <OtherEncounterForm
            encounter={encounter as OtherEncounter}
            onCancel={this.handleCancel}
            onComplete={this.handleComplete}
          />
        );

      default:
        return this.renderEncounters();
    }
  }

  // TODO: add switching logic here (e.g. if form has been touched require confirmation)
  handlePageChange = (page: Page) => {
    this.setState({
      encounter: null,
      page,
      showReportNavigation: REPORT_PAGES.includes(page),
    });
  };

  handlePatientEncounterFormClick = () => this.handlePageChange(Page.EncounterFormPatient);
  handleCommunityEncounterFormClick = () => this.handlePageChange(Page.EncounterFormCommunity);
  handleStaffEncounterFormClick = () => this.handlePageChange(Page.EncounterFormStaff);
  handleOtherEncounterFormClick = () => this.handlePageChange(Page.EncounterFormOther);

  handleEncountersClick = () => this.handlePageChange(Page.Encounters);

  handleAuditReportClick = () => this.handlePageChange(Page.ReportAudit);
  handleCrisisReportClick = () => this.handlePageChange(Page.ReportCrisis);
  handleGridReportClick = () => this.handlePageChange(Page.ReportGrid);
  handleInteracticeReportClick = () => this.handlePageChange(Page.ReportInteractive);
  handleOtherReportClick = () => this.handlePageChange(Page.ReportOther);
  handleSupervisoryReportClick = () => this.handlePageChange(Page.ReportSupervisory);
  handleAnnualGoalReportClick = () => this.handlePageChange(Page.ReportAnnualGoal);
  handleLogClick = () => window.trackingTool.openLogFile();
  handleLinkMrnReportClick = () => this.handlePageChange(Page.ReportLink);

  render() {
    const { page, loading, showReportNavigation } = this.state;

    if (loading) {
      return <PageLoader />;
    }

    if (page === Page.FirstTimeSetupPage) {
      return <FirstTimeSetup onComplete={this.handleFirstTimeSetupComplete} />;
    }

    if (page === Page.ChooseUser) {
      return <ChooseUserForm onComplete={this.handleChooseUserComplete} />;
    }

    return (
      <>
        <FindBar />

        <div
          className={className({
            'show-sub-navigation': showReportNavigation,
          })}
          key="page-body"
          id="page-body"
        >
          {this.renderPage()}
        </div>

        <div id="navigation-wrapper" key="navigation-wrapper">
          <div id="navigation">
            <div
              className={className('navigation-button', {
                active: page === Page.Encounters,
              })}
              onClick={this.handleEncountersClick}
            >
              <Icon name="calendar alternate outline" />
              Encounters
            </div>

            <div className="spacer" />

            <div
              className={className('navigation-button', {
                active: page === Page.EncounterFormPatient,
              })}
              onClick={this.handlePatientEncounterFormClick}
            >
              <Icon name="user" />
              Patient
            </div>

            <div
              className={className('navigation-button', {
                active: page === Page.EncounterFormCommunity,
              })}
              onClick={this.handleCommunityEncounterFormClick}
            >
              <Icon name="phone" />
              Community
            </div>

            <div
              className={className('navigation-button', {
                active: page === Page.EncounterFormStaff,
              })}
              onClick={this.handleStaffEncounterFormClick}
            >
              <Icon name="user md" />
              Staff
            </div>

            <div
              className={className('navigation-button', {
                active: page === Page.EncounterFormOther,
              })}
              onClick={this.handleOtherEncounterFormClick}
            >
              <Icon name="clock" />
              Other
            </div>

            <div className="spacer" />

            <div
              className={className('navigation-button', { active: showReportNavigation })}
              onClick={this.handleReportsClick}
            >
              <Icon name="paperclip" />
              Reports
            </div>

            {currentUserIn(['beau', 'lindce2']) && !this.state.demo && (
              <div className="navigation-button" onClick={this.handleLogClick}>
                <Icon name="file alternate outline" />
                Log
              </div>
            )}
          </div>

          {showReportNavigation && (
            <div id="report-navigation">
              <div className="spacer" />

              <div
                className={className('navigation-button', {
                  active: page === Page.ReportInteractive,
                })}
                onClick={this.handleInteracticeReportClick}
              >
                Interactive Report
              </div>

              <div
                className={className('navigation-button', {
                  active: page === Page.ReportOther,
                })}
                onClick={this.handleOtherReportClick}
              >
                Other Report
              </div>

              {this.canSeeReporting() && (
                <>
                  <div
                    className={className('navigation-button', {
                      active: page === Page.ReportCrisis,
                    })}
                    onClick={this.handleCrisisReportClick}
                  >
                    Intervention Report
                  </div>

                  {canSeeAuditReport() && (
                    <div
                      className={className('navigation-button', {
                        active: page === Page.ReportAudit,
                      })}
                      onClick={this.handleAuditReportClick}
                    >
                      Data Audit Report
                    </div>
                  )}

                  <div
                    className={className('navigation-button', {
                      active: page === Page.ReportGrid,
                    })}
                    onClick={this.handleGridReportClick}
                  >
                    Monthly Report
                  </div>

                  <div
                    className={className('navigation-button', {
                      active: page === Page.ReportSupervisory,
                    })}
                    onClick={this.handleSupervisoryReportClick}
                  >
                    Supervisory Report
                  </div>

                  {canSeeAuditReport() && (
                    <div
                      className={className('navigation-button', {
                        active: page === Page.ReportLink,
                      })}
                      onClick={this.handleLinkMrnReportClick}
                    >
                      Link MRN Report
                    </div>
                  )}
                </>
              )}

              {/* everyone; those who can't see reporting see only their own row */}
              <div
                className={className('navigation-button', {
                  active: page === Page.ReportAnnualGoal,
                })}
                onClick={this.handleAnnualGoalReportClick}
              >
                Annual Goal Report
              </div>

              <div className="spacer" />
            </div>
          )}
        </div>
      </>
    );
  }

  renderEncounters() {
    const { confirmDeletion, gads, interventions, mocas, phqs } = this.state;

    return (
      <>
        <Statistic.Group widths="4">
          <Statistic>
            <Statistic.Value>{phqs}</Statistic.Value>
            <Statistic.Label>PHQ assessments</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>{gads}</Statistic.Value>
            <Statistic.Label>GAD assessments</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>{mocas}</Statistic.Value>
            <Statistic.Label>MoCA assessments</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>{interventions}</Statistic.Value>
            <Statistic.Label>Intervention Techniques</Statistic.Label>
          </Statistic>
        </Statistic.Group>

        <Table id="encounter-table" selectable unstackable>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell width={1} />
              <Table.HeaderCell width={1}>
                <Input
                  id="encounter-date-input"
                  onChange={this.handleEncounterSearchDateChange}
                  type="date"
                  value={this.state.encounterSearchDate}
                />
              </Table.HeaderCell>
              <Table.HeaderCell width={2}>
                <Dropdown
                  id="encounter-type-dropdown"
                  fluid
                  onChange={this.handleEncounterSearchTypeChange}
                  options={ENCOUNTER_TYPES}
                  placeholder="Encounter Type"
                  selection
                  value={this.state.encounterSearchType}
                />
              </Table.HeaderCell>
              <Table.HeaderCell width={3}>
                <Input
                  icon={this.clearSearchIcon}
                  id="encounter-patient-input"
                  fluid
                  onChange={this.handleEncounterSearchPatientNameChange}
                  placeholder="Search patients..."
                  value={this.state.encounterSearchPatientName}
                />
              </Table.HeaderCell>
              <Table.HeaderCell width={3}>
                <Input
                  icon={this.clearProviderSearchIcon}
                  id="encounter-provider-input"
                  fluid
                  onChange={this.handleEncounterSearchProviderChange}
                  placeholder="Search providers..."
                  value={this.state.encounterSearchProvider}
                />
              </Table.HeaderCell>
              <Table.HeaderCell width={2}>Clinic or Activity</Table.HeaderCell>
              <Table.HeaderCell width={2}>Time</Table.HeaderCell>
            </Table.Row>
          </Table.Header>

          <Table.Body>
            {this.state.encounters.map((doc, i) => {
              const transformed = transformEncounter(doc as PatientEncounter);
              const row = doc as Record<string, unknown>;

              return (
                <Table.Row key={i} data-index={i} onClick={this.handleRowClick}>
                  <Table.Cell className="delete-cell" textAlign="center">
                    <Button
                      color="red"
                      data-id={doc._id}
                      icon
                      onClick={this.handleDeleteClick}
                      size="mini"
                    >
                      <Icon name="delete" />
                    </Button>
                  </Table.Cell>
                  <Table.Cell>
                    {format(transformed.parsedEncounterDate, DATE_FORMAT_DISPLAY)}
                  </Table.Cell>
                  <Table.Cell>
                    {ENCOUNTER_TYPE_NAMES[doc.encounterType] || 'Patient'}
                    &nbsp;&nbsp;&nbsp;
                    {(doc.encounterType === 'patient' || doc.encounterType === 'community') &&
                      !transformed.numberOfInterventions && (
                        <Icon color="orange" name="warning sign" />
                      )}
                    {(row.gad || row.phq || row.moca) && <Icon name="clipboard check" />}
                  </Table.Cell>
                  <Table.Cell>{row.patientName as string}</Table.Cell>
                  <Table.Cell>{((row.md as string[]) ?? []).join('; ')}</Table.Cell>
                  <Table.Cell>
                    {(row.clinic as string) || fieldNameToName(row.activity as string)}
                  </Table.Cell>
                  <Table.Cell>{doc.timeSpent}</Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>

        <Confirm
          confirmButton={DELETE_BUTTON}
          content="Are you sure you want to delete this encounter?"
          onCancel={this.handleConfirmCancel}
          onConfirm={this.handleConfirmDelete}
          open={confirmDeletion !== null}
          size="large"
        />
      </>
    );
  }
}
