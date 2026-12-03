import React from 'react';
import {
  EXCLUDE_STRING_VALUE,
  type ReportProgress,
  type TransformedEncounter,
} from '../../../shared/transform';

const log = { debug: (...args: unknown[]) => window.trackingTool.logDebug(...args) };
import { Button, Icon, Table } from 'semantic-ui-react';
import { formatDisplay } from '../../../shared/date-utils';
import { PageLoader } from '../components/PageLoader';
import { reportedInterventions } from '../../../shared/report-fields';
import { sortBy } from 'lodash';
import { transform } from './load-encounters';
import { usernameToName } from '../usernames';

interface CrisisReportProps {}

const PAGE_SIZE = 100;

interface CrisisReportState {
  /** The encounters with a reported intervention, newest first. */
  encounters: TransformedEncounter[] | null;
  shown: number;
  loadError?: string | null;
  loadProgress?: ReportProgress | null;
  loadStartTime?: number;
}

export class CrisisReport extends React.Component<CrisisReportProps, CrisisReportState> {
  state: CrisisReportState = {
    encounters: null,
    shown: PAGE_SIZE,
  };

  handleShowMore = () => this.setState(({ shown }) => ({ shown: shown + PAGE_SIZE }));

  handleCopyClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    window.trackingTool.writeClipboard(e.currentTarget.dataset.text!);
  };

  async componentDidMount() {
    log.debug('CrisisReport: loading');
    this.setState({ loadStartTime: Date.now() });
    try {
      const encounters = await transform(true, true, (loadProgress) =>
        this.setState({ loadProgress }),
      );
      log.debug(`CrisisReport: loaded ${encounters.length} encounters`);
      const reported = sortBy(
        encounters.filter((encounter) => reportedInterventions(encounter).length > 0),
        'parsedEncounterDate',
      ).reverse();
      this.setState({ encounters: reported, loadProgress: null });
    } catch (err) {
      this.setState({ loadError: err instanceof Error ? err.message : String(err) });
    }
  }

  render() {
    const { encounters } = this.state;

    if (!encounters) {
      return (
        <PageLoader
          error={this.state.loadError}
          progress={this.state.loadProgress}
          startTime={this.state.loadStartTime}
        />
      );
    }

    const { shown } = this.state;

    return (
      <>
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Date</Table.HeaderCell>
              <Table.HeaderCell>Social Worker</Table.HeaderCell>
              <Table.HeaderCell>Providence MRN</Table.HeaderCell>
              <Table.HeaderCell>MRN</Table.HeaderCell>
              <Table.HeaderCell>Patient Name</Table.HeaderCell>
              <Table.HeaderCell>Crises</Table.HeaderCell>
              <Table.HeaderCell>Location</Table.HeaderCell>
              <Table.HeaderCell>Clinic</Table.HeaderCell>
            </Table.Row>
          </Table.Header>

          <Table.Body>
            {encounters.slice(0, shown).map((encounter, i) => (
              <Table.Row key={i}>
                <Table.Cell>{formatDisplay(encounter.parsedEncounterDate)}</Table.Cell>
                <Table.Cell>{usernameToName(encounter.username)}</Table.Cell>
                <Table.Cell>
                  <button
                    className="button-link"
                    data-text={encounter.providenceMrn}
                    onClick={this.handleCopyClick}
                    type="button"
                  >
                    {encounter.providenceMrn === EXCLUDE_STRING_VALUE
                      ? ''
                      : encounter.providenceMrn}{' '}
                    <Icon name="copy" />
                  </button>
                </Table.Cell>
                <Table.Cell>
                  <button
                    className="button-link"
                    data-text={encounter.mrn}
                    onClick={this.handleCopyClick}
                    type="button"
                  >
                    {encounter.mrn === EXCLUDE_STRING_VALUE ? '' : encounter.mrn}{' '}
                    <Icon name="copy" />
                  </button>
                </Table.Cell>
                <Table.Cell>{encounter.patientName}</Table.Cell>
                <Table.Cell>{reportedInterventions(encounter).join(', ')}</Table.Cell>
                <Table.Cell>{encounter.location}</Table.Cell>
                <Table.Cell>{encounter.clinic}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>

        <p>
          Showing {Math.min(shown, encounters.length).toLocaleString()} of{' '}
          {encounters.length.toLocaleString()} encounters
        </p>

        {shown < encounters.length && <Button onClick={this.handleShowMore}>Show more</Button>}
      </>
    );
  }
}
