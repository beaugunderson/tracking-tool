import './InteractiveReport.css';
import React from 'react';
import { Button, Checkbox, Input } from 'semantic-ui-react';
import { columnChart, monthChart, monthKeyOf, ReportFilters, rowChart } from './mosaic-charts';
import { format as d3Format } from 'd3';
import {
  type EncounterRow,
  encounterRow,
  MAX_INTERVENTIONS_BUCKET,
  TIME_BIN_MAX,
  TIME_BIN_WIDTH,
} from './encounter-table';
import { format, isWithinInterval, parse } from 'date-fns';
import { formatTotal, ReportStats, useTotals } from './ReportStats';
import { loadEncounterRows } from './duckdb';
import { map, maxBy, minBy, zipObject } from 'lodash';
import { MENTAL_HEALTH_INTERVENTION_NAMES } from '../patient-interventions';
import { monthRange, monthTitle } from './month-axis';
import { MosaicPlot, type VgApi } from './MosaicPlot';
import { OTHER_ENCOUNTER_OPTIONS } from '../forms/OtherEncounterForm';
import { PageLoader } from '../components/PageLoader';
import {
  type ReportProgress,
  SCORE_DECLINED,
  SCORE_MAY_INDICATE_COGNITIVE_IMPAIRMENT,
  SCORE_MILD_MINIMAL_OR_NONE,
  SCORE_MODERATE,
  SCORE_MODERATELY_SEVERE,
  SCORE_NORMAL,
  SCORE_SEVERE,
  type TransformedEncounter,
} from '../../../shared/transform';
import { transform } from './load-encounters';
import { usernameToName } from '../usernames';

const log = { debug: (...args: unknown[]) => window.trackingTool.logDebug(...args) };

const MENTAL_HEALTH_INTERVENTION_SET = new Set(MENTAL_HEALTH_INTERVENTION_NAMES);

const OTHER_FIELD_MAPPING = zipObject(
  map(OTHER_ENCOUNTER_OPTIONS, 'fieldName') as string[],
  map(OTHER_ENCOUNTER_OPTIONS, 'name') as string[],
);

const GAD_PHQ_ORDER = [
  SCORE_SEVERE,
  SCORE_MODERATELY_SEVERE,
  SCORE_MODERATE,
  SCORE_MILD_MINIMAL_OR_NONE,
  SCORE_DECLINED,
];

const MOCA_ORDER = [SCORE_MAY_INDICATE_COGNITIVE_IMPAIRMENT, SCORE_NORMAL, SCORE_DECLINED];

const WEEKDAYS = [1, 2, 3, 4, 5];
const INTERVENTION_BUCKETS = Array.from({ length: MAX_INTERVENTIONS_BUCKET }, (_, i) => i + 1);
const TIME_BUCKETS = Array.from(
  { length: TIME_BIN_MAX / TIME_BIN_WIDTH },
  (_, i) => i * TIME_BIN_WIDTH,
);

const MONTH_MARGIN_LEFT = 55;
const MONTH_MARGIN_RIGHT = 20;

/** Height of one bar in a row chart, including the gap below it. */
const ROW_HEIGHT = 28;
const ROW_CHART_AXIS_HEIGHT = 30;

const CHART_KEYS = [
  'month',
  'weekday',
  'interventions_bucket',
  'time_bucket',
  'location',
  'clinic',
  'social_worker',
  'tests',
  'phq',
  'gad',
  'moca',
  'age_bucket',
  'diagnosis_type',
  'stage',
  'transplant',
  'encounter_type',
  'english_proficiency',
  'other_category',
  'other_category_hours',
  'doctor',
  'intervention_techniques',
  'interventions',
];

export enum ReportAudience {
  INDIVIDUAL = 0,
  ADMINISTRATOR = 1,
}

interface ReportProps {
  audience: ReportAudience;
  username: string;
}

interface ReportState {
  dateFrom: string;
  dateTo: string;
  encounters?: TransformedEncounter[];
  filterDocumentationTasks: boolean;
  forceIndividualView: boolean;
  hideDocumentationAndCareCoordination: boolean;
  hideSocialWorkers?: boolean;
  loadError?: string | null;
  loadProgress?: ReportProgress | null;
  loadStartTime?: number;
  /** Every month in the loaded date range. */
  months: string[];
  monthReadout: string;
  /** How many categories each row chart has, to size it. */
  categoryCounts: Partial<Record<keyof EncounterRow, number>>;
  /** Bumped whenever the table reloads or filters reset, which rebuilds every chart. */
  version: number;
  windowWidth?: number;
}

function countCategories(rows: EncounterRow[]): ReportState['categoryCounts'] {
  const values = new Map<keyof EncounterRow, Set<unknown>>();

  for (const row of rows) {
    for (const [column, value] of Object.entries(row) as [keyof EncounterRow, unknown][]) {
      let set = values.get(column);

      if (!set) {
        set = new Set();
        values.set(column, set);
      }

      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== null) {
          set.add(item);
        }
      }
    }
  }

  return Object.fromEntries([...values].map(([column, set]) => [column, set.size]));
}

/** The intervention technique total; a function component so it can use the totals hook. */
function TechniqueTotal({ filters }: { filters: ReportFilters }) {
  return <>{formatTotal(useTotals(filters)?.interventionTechniques)}</>;
}

function Stats({ filters }: { filters: ReportFilters }) {
  return <ReportStats totals={useTotals(filters)} />;
}

export class InteractiveReport extends React.Component<ReportProps, ReportState> {
  state: ReportState = {
    categoryCounts: {},
    dateFrom: '',
    dateTo: '',
    filterDocumentationTasks: false,
    forceIndividualView: false,
    hideDocumentationAndCareCoordination: false,
    monthReadout: '',
    months: [],
    version: 0,
  };

  filters = new ReportFilters(CHART_KEYS);

  /**
   * Redraws the charts at the new width without reloading the data. Chart filters are
   * cleared: each filter names the chart that made it, and that chart is replaced.
   */
  resize = () => {
    this.filters = new ReportFilters(CHART_KEYS);
    this.setState((state) => ({
      windowWidth: window.innerWidth,
      version: state.version > 0 ? state.version + 1 : 0,
    }));
  };

  handleReset = () => {
    this.filters = new ReportFilters(CHART_KEYS);
    this.setState((state) => ({ version: state.version + 1 }));
  };

  async componentDidMount() {
    log.debug('InteractiveReport: loading');
    this.resize();

    window.addEventListener('resize', this.resize);

    this.setState({ loadStartTime: Date.now() });
    try {
      const encounters = await transform(true, true, (loadProgress) =>
        this.setState({ loadProgress }),
      );
      log.debug(`InteractiveReport: loaded ${encounters.length} encounters`);
      // componentDidUpdate loads the charts once the encounters are in state
      this.setState({ encounters, loadProgress: null });
    } catch (err) {
      this.setState({ loadError: err instanceof Error ? err.message : String(err) });
    }
  }

  componentWillUnmount() {
    window.removeEventListener('resize', this.resize);
  }

  async componentDidUpdate(_prevProps: ReportProps, prevState: ReportState) {
    if (
      this.state.encounters &&
      !prevState.dateFrom &&
      !prevState.dateTo &&
      !this.state.dateFrom &&
      !this.state.dateTo
    ) {
      const firstEncounter = minBy(this.state.encounters, (encounter) =>
        encounter.parsedEncounterDate.getTime(),
      );

      const lastEncounter = maxBy(this.state.encounters, (encounter) =>
        encounter.parsedEncounterDate.getTime(),
      );

      if (firstEncounter && lastEncounter) {
        this.setState({
          dateFrom: format(firstEncounter.parsedEncounterDate, 'yyyy-MM-dd'),
          dateTo: format(lastEncounter.parsedEncounterDate, 'yyyy-MM-dd'),
        });
      }
    }

    if (
      this.state.encounters !== prevState.encounters ||
      this.state.hideDocumentationAndCareCoordination !==
        prevState.hideDocumentationAndCareCoordination ||
      this.state.filterDocumentationTasks !== prevState.filterDocumentationTasks ||
      this.state.forceIndividualView !== prevState.forceIndividualView ||
      (this.state.dateFrom &&
        this.state.dateTo &&
        (this.state.dateFrom !== prevState.dateFrom || this.state.dateTo !== prevState.dateTo))
    ) {
      await this.loadCharts();
    }
  }

  /** Loads the encounters that pass the top-row controls into DuckDB and redraws the charts. */
  async loadCharts() {
    const { audience, username } = this.props;
    const {
      dateFrom,
      dateTo,
      encounters,
      filterDocumentationTasks,
      forceIndividualView,
      hideDocumentationAndCareCoordination,
    } = this.state;

    if (!encounters) {
      return;
    }

    let filteredEncounters = encounters;

    if (dateFrom && dateTo) {
      const from = parse(dateFrom, 'yyyy-MM-dd', new Date());
      const to = parse(dateTo, 'yyyy-MM-dd', new Date());
      filteredEncounters = encounters.filter((encounter) =>
        isWithinInterval(encounter.parsedEncounterDate, { start: from, end: to }),
      );
    }

    if (filterDocumentationTasks) {
      filteredEncounters = filteredEncounters
        .filter((encounter) => !encounter.documentationOnly)
        .map((encounter) => {
          const interventions = encounter.interventions.filter(
            (intervention) => intervention !== 'Documentation',
          );

          return {
            ...encounter,
            interventions,
            numberOfInterventions: interventions.length,
          };
        });
    }

    const rows = filteredEncounters.map((encounter) =>
      encounterRow(encounter, {
        mentalHealthInterventions: MENTAL_HEALTH_INTERVENTION_SET,
        otherCategoryNames: OTHER_FIELD_MAPPING,
        socialWorkerName: usernameToName,
        individualUsername:
          audience === ReportAudience.INDIVIDUAL || forceIndividualView ? username : undefined,
        hideDocumentationAndCareCoordination,
      }),
    );

    await loadEncounterRows(rows);

    const monthKeys = rows.map((row) => row.month as string).sort();
    const months =
      monthKeys.length > 0 ? monthRange(monthKeys[0], monthKeys[monthKeys.length - 1]) : [];

    this.filters = new ReportFilters(CHART_KEYS);
    this.setState((state) => ({
      categoryCounts: countCategories(rows),
      months,
      version: state.version + 1,
    }));
  }

  print = () => window.print();

  handleDateFromChange = (_e: React.SyntheticEvent, data: { value: string }) =>
    this.setState({ dateFrom: data.value });
  handleDateToChange = (_e: React.SyntheticEvent, data: { value: string }) =>
    this.setState({ dateTo: data.value });

  handleFilterDocumentationTasksChange = () =>
    this.setState((state) => ({
      filterDocumentationTasks: !state.filterDocumentationTasks,
    }));

  handleForceIndividualViewChange = () =>
    this.setState((state) => ({
      forceIndividualView: !state.forceIndividualView,
    }));

  handleHideDocumentationAndCareCoordinationChange = () =>
    this.setState((state) => ({
      hideDocumentationAndCareCoordination: !state.hideDocumentationAndCareCoordination,
    }));

  handleHideSocialWorkersChange = (_e: React.SyntheticEvent, data: { checked?: boolean }) =>
    this.setState({ hideSocialWorkers: data.checked });

  /** Chart width for a row of `columns` charts. */
  width(columns: number) {
    return ((this.state.windowWidth ?? 1200) - 100) / columns;
  }

  /** Row chart height that fits the largest of `columns`' category counts. */
  rowChartHeight(...columns: (keyof EncounterRow)[]) {
    const count = Math.max(2, ...columns.map((column) => this.state.categoryCounts[column] ?? 0));
    return count * ROW_HEIGHT + ROW_CHART_AXIS_HEIGHT;
  }

  buildMonthChart = (vg: VgApi) => {
    const element = monthChart(vg, {
      key: 'month',
      filters: this.filters,
      width: this.state.windowWidth ?? 1200,
      height: 150,
      months: this.state.months,
      marginLeft: MONTH_MARGIN_LEFT,
      marginRight: MONTH_MARGIN_RIGHT,
    });

    // Bars are too narrow for a value label over several years, so the month under the
    // pointer is written next to the chart title. The brush overlay covers the bars, so the
    // month comes from the pointer's position on the x scale rather than the element under it.
    element.addEventListener('pointermove', (event: PointerEvent) => {
      const svg = element.querySelector('svg') as PlotSvg | null;
      const bars = (element as HTMLElement & { value?: PlotWithMarks }).value?.marks[0]?.data;

      if (!svg || !bars) {
        return;
      }

      const date = svg.scale('x').invert(event.clientX - svg.getBoundingClientRect().left);
      const month = monthKeyOf(date);

      if (!this.state.months.includes(month)) {
        this.setState({ monthReadout: '' });
        return;
      }

      const index = bars.columns.x1.findIndex((start) => monthKeyOf(start as Date) === month);
      const value = index === -1 ? 0 : Number(bars.columns.y[index]);
      this.setState({
        monthReadout: `${monthTitle(month)}: ${d3Format(',')(value)} encounters`,
      });
    });
    element.addEventListener('pointerleave', () => this.setState({ monthReadout: '' }));

    return element;
  };

  buildWeekdayChart = (vg: VgApi) =>
    columnChart(vg, {
      key: 'weekday',
      column: 'weekday',
      filters: this.filters,
      width: this.width(3),
      height: 200,
      domain: WEEKDAYS,
      tickFormat: (day) => 'MTWTF'[Number(day) - 1],
      yLabel: 'Encounters',
    });

  buildInterventionsPerEncounterChart = (vg: VgApi) =>
    columnChart(vg, {
      key: 'interventions_bucket',
      column: 'interventions_bucket',
      filters: this.filters,
      width: this.width(3),
      height: 200,
      domain: INTERVENTION_BUCKETS,
      tickFormat: (count) =>
        Number(count) === MAX_INTERVENTIONS_BUCKET ? `${MAX_INTERVENTIONS_BUCKET}+` : `${count}`,
      yLabel: 'Entries',
    });

  buildTimeChart = (vg: VgApi) =>
    columnChart(vg, {
      key: 'time_bucket',
      column: 'time_bucket',
      filters: this.filters,
      width: this.width(3),
      height: 200,
      domain: TIME_BUCKETS,
      tickFormat: (minutes) =>
        Number(minutes) === TIME_BIN_MAX - TIME_BIN_WIDTH ? `${minutes}+` : `${minutes}`,
      yLabel: 'Entries',
    });

  row(
    key: string,
    column: keyof EncounterRow,
    columns: number,
    heightColumns: (keyof EncounterRow)[],
    extra: Partial<Parameters<typeof rowChart>[1]> = {},
  ) {
    return (vg: VgApi) =>
      rowChart(vg, {
        key,
        column,
        filters: this.filters,
        width: this.width(columns),
        height: this.rowChartHeight(...heightColumns),
        ...extra,
      });
  }

  renderChart(id: string, title: React.ReactNode, build: (vg: VgApi) => Element) {
    return (
      <div className="mosaic-chart" id={id}>
        <strong>{title}</strong>
        <MosaicPlot build={build} key={this.state.version} />
      </div>
    );
  }

  render() {
    const { audience } = this.props;
    const {
      dateFrom,
      dateTo,
      encounters,
      filterDocumentationTasks,
      forceIndividualView,
      hideDocumentationAndCareCoordination,
      hideSocialWorkers,
      version,
    } = this.state;

    if (!encounters) {
      return (
        <PageLoader
          error={this.state.loadError}
          progress={this.state.loadProgress}
          startTime={this.state.loadStartTime}
        />
      );
    }

    const placesRow: (keyof EncounterRow)[] = ['location', 'clinic', 'social_worker'];
    const testsRow: (keyof EncounterRow)[] = ['tests', 'phq', 'gad', 'moca'];
    const patientsRow: (keyof EncounterRow)[] = [
      'age_bucket',
      'diagnosis_type',
      'stage',
      'transplant',
    ];
    const typesRow: (keyof EncounterRow)[] = [
      'encounter_type',
      'english_proficiency',
      'other_category',
    ];

    return (
      <div className={hideSocialWorkers ? 'hide-social-workers' : ''}>
        <div className="button-row">
          <Button onClick={this.print}>Print</Button>

          <Input
            className="short-label"
            label="From"
            onChange={this.handleDateFromChange}
            type="date"
            value={dateFrom}
          />

          <Input
            className="short-label"
            label="To"
            onChange={this.handleDateToChange}
            type="date"
            value={dateTo}
          />

          <Checkbox
            checked={filterDocumentationTasks}
            label="Filter Documentation"
            onChange={this.handleFilterDocumentationTasksChange}
          />

          {audience === ReportAudience.ADMINISTRATOR && (
            <Checkbox
              checked={forceIndividualView}
              label="Individual View"
              onChange={this.handleForceIndividualViewChange}
            />
          )}

          <Checkbox
            checked={hideDocumentationAndCareCoordination}
            label="Hide Documentation and Care Coordination"
            onChange={this.handleHideDocumentationAndCareCoordinationChange}
          />
        </div>

        {version > 0 && (
          <>
            <Stats filters={this.filters} key={version} />

            <br />

            <button className="button-link reset" onClick={this.handleReset} type="button">
              Reset filters
            </button>

            <br />

            {this.renderChart(
              'encounter-date-chart',
              <>
                Encounters by Month
                <span className="chart-hover-readout">{this.state.monthReadout}</span>
              </>,
              this.buildMonthChart,
            )}

            <div className="clear" />

            {this.renderChart('weekday-chart', 'Encounters by Weekday', this.buildWeekdayChart)}
            {this.renderChart(
              'number-of-interventions-chart',
              'Number of Interventions per Entry',
              this.buildInterventionsPerEncounterChart,
            )}
            {this.renderChart('time-chart', 'Time Spent per Entry', this.buildTimeChart)}

            <div className="clear" />

            {this.renderChart(
              'location-chart',
              'Encounters per Location',
              this.row('location', 'location', 3, placesRow),
            )}
            {this.renderChart(
              'clinic-chart',
              'Encounters per Clinic',
              this.row('clinic', 'clinic', 3, placesRow),
            )}
            {this.renderChart(
              'user-chart',
              <>
                Encounters per Social Worker &nbsp;&nbsp;&nbsp;
                <Checkbox label="Hide" onChange={this.handleHideSocialWorkersChange} />
              </>,
              this.row('social_worker', 'social_worker', 3, placesRow),
            )}

            <div className="clear" />

            {this.renderChart(
              'test-chart',
              'Tests Given',
              this.row('tests', 'tests', 4, testsRow),
            )}
            {this.renderChart(
              'phq-chart',
              'PHQ Scores',
              this.row('phq', 'phq', 4, testsRow, { order: GAD_PHQ_ORDER }),
            )}
            {this.renderChart(
              'gad-chart',
              'GAD Scores',
              this.row('gad', 'gad', 4, testsRow, { order: GAD_PHQ_ORDER }),
            )}
            {this.renderChart(
              'moca-chart',
              'MOCA Scores',
              this.row('moca', 'moca', 4, testsRow, { order: MOCA_ORDER }),
            )}

            <div className="clear" />

            {this.renderChart(
              'age-chart',
              'Age (unique MRNs)',
              this.row('age_bucket', 'age_bucket', 4, patientsRow, { measure: 'patients' }),
            )}
            {this.renderChart(
              'diagnosis-chart',
              'Diagnosis Type (unique MRNs)',
              this.row('diagnosis_type', 'diagnosis_type', 4, patientsRow, {
                measure: 'patients',
              }),
            )}
            {this.renderChart(
              'stage-chart',
              'Stage (unique MRNs)',
              this.row('stage', 'stage', 4, patientsRow, { measure: 'patients' }),
            )}
            {this.renderChart(
              'transplant-chart',
              'Transplant patients (unique MRNs)',
              this.row('transplant', 'transplant', 4, patientsRow, { measure: 'patients' }),
            )}

            <div className="clear" />

            {this.renderChart(
              'encounter-type-chart',
              'Encounters per Type',
              this.row('encounter_type', 'encounter_type', 4, typesRow),
            )}
            {this.renderChart(
              'limited-english-proficiency-chart',
              'English Proficiency (unique MRNs)',
              this.row('english_proficiency', 'english_proficiency', 4, typesRow, {
                measure: 'patients',
              }),
            )}
            {this.renderChart(
              'other-category-chart',
              'Other category (entries)',
              this.row('other_category', 'other_category', 4, typesRow),
            )}
            {this.renderChart(
              'other-category-time-chart',
              'Other category (hours)',
              this.row('other_category_hours', 'other_category', 4, typesRow, {
                measure: 'hours',
              }),
            )}

            <div className="clear" />

            {this.renderChart(
              'doctor-chart',
              'Primary Provider (unique MRNs)',
              this.row('doctor', 'doctor', 2, ['doctor'], { measure: 'patients' }),
            )}
            {this.renderChart(
              'intervention-techniques-chart',
              <>
                Intervention techniques (entries): <TechniqueTotal filters={this.filters} />
              </>,
              this.row(
                'intervention_techniques',
                'intervention_techniques',
                2,
                ['intervention_techniques'],
                { clickable: false },
              ),
            )}
            {this.renderChart(
              'intervention-chart',
              'Intervention (entries)',
              this.row('interventions', 'interventions', 2, ['interventions']),
            )}

            <div className="clear" />
          </>
        )}
      </div>
    );
  }
}

interface PlotWithMarks {
  marks: { data?: { columns: Record<string, unknown[]> } }[];
}

/** Observable Plot's SVG, which exposes its scales. */
type PlotSvg = SVGSVGElement & { scale(name: 'x'): { invert(pixels: number): Date } };
