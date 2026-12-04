import './InteractiveReport.css';
import React from 'react';
import { Button, Checkbox, Dropdown, Input } from 'semantic-ui-react';
import { type CategoryOrders, categoryOrders } from './category-order';
import { clausePoint } from '@uwdata/mosaic-core';
import {
  columnChart,
  type Measure,
  monthAt,
  monthChart,
  monthKeyOf,
  ReportFilters,
  rowChart,
  rowChartHeight,
} from './mosaic-charts';
import {
  currentProviderView,
  encounterRow,
  type EncounterRow,
  LEP_PATIENT,
  MAX_INTERVENTIONS_BUCKET,
  type ProviderColumn,
  TIME_BIN_MAX,
  TIME_BIN_WIDTH,
  TRANSPLANT_PATIENT,
} from './encounter-table';
import { format as d3Format } from 'd3';
import { type FilterStat, formatTotal, ReportStats, useTotals } from './ReportStats';
import { format, parse, subYears } from 'date-fns';
import { loadEncounterRows } from './duckdb';
import { LOCATIONS } from '../options';
import { map, maxBy, minBy, zipObject } from 'lodash';
import { MENTAL_HEALTH_INTERVENTION_NAMES } from '../patient-interventions';
import { monthRange, monthTitle } from './month-axis';
import { MosaicPlot, type VgApi } from './MosaicPlot';
import { OTHER_ENCOUNTER_OPTIONS } from '../forms/OtherEncounterForm';
import { PageLoader } from '../components/PageLoader';
import { reportEncounters } from './report-encounters';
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
import { usernameToName } from '../../../shared/usernames';

const log = {
  debug: (...args: unknown[]) => window.trackingTool.logDebug(...args),
  error: (...args: unknown[]) => window.trackingTool.logError(...args),
};

const MENTAL_HEALTH_INTERVENTION_SET = new Set(MENTAL_HEALTH_INTERVENTION_NAMES);

const OTHER_FIELD_MAPPING = zipObject(
  map(OTHER_ENCOUNTER_OPTIONS, 'fieldName') as string[],
  map(OTHER_ENCOUNTER_OPTIONS, 'name') as string[],
);

const PHQ_ORDER = [
  SCORE_SEVERE,
  SCORE_MODERATELY_SEVERE,
  SCORE_MODERATE,
  SCORE_MILD_MINIMAL_OR_NONE,
  SCORE_DECLINED,
];

// scoreGad has no moderately severe band
const GAD_ORDER = [SCORE_SEVERE, SCORE_MODERATE, SCORE_MILD_MINIMAL_OR_NONE, SCORE_DECLINED];

const MOCA_ORDER = [SCORE_MAY_INDICATE_COGNITIVE_IMPAIRMENT, SCORE_NORMAL, SCORE_DECLINED];

const WEEKDAYS = [1, 2, 3, 4, 5];
const INTERVENTION_BUCKETS = Array.from({ length: MAX_INTERVENTIONS_BUCKET }, (_, i) => i + 1);
const TIME_BUCKETS = Array.from(
  { length: TIME_BIN_MAX / TIME_BIN_WIDTH },
  (_, i) => i * TIME_BIN_WIDTH,
);

const MONTH_MARGIN_LEFT = 55;
const MONTH_MARGIN_RIGHT = 20;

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
  'encounter_type',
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

/** Which encounters a report covers, and so which charts it draws. */
export enum ReportKind {
  /** Patient, Community and Staff encounters; Other encounters have their own report. */
  INTERACTIVE = 0,
  /** Other encounters only, with the charts that apply to them. */
  OTHER = 1,
}

const REPORT_ENCOUNTER_TYPES: Record<ReportKind, string[]> = {
  [ReportKind.INTERACTIVE]: ['patient', 'community', 'staff'],
  [ReportKind.OTHER]: ['other'],
};

interface ReportProps {
  audience: ReportAudience;
  kind: ReportKind;
  username: string;
}

interface ReportState {
  dateFrom: string;
  dateTo: string;
  encounters?: TransformedEncounter[];
  filterDocumentationTasks: boolean;
  forceIndividualView: boolean;
  /** For individual users: show everyone's encounters, not just their own. */
  includeEveryoneElse: boolean;
  hideDocumentationAndCareCoordination: boolean;
  hideSocialWorkers?: boolean;
  loadError?: string | null;
  loadProgress?: ReportProgress | null;
  loadStartTime?: number;
  /** Every month in the loaded date range. */
  months: string[];
  monthReadout: string;
  /** The order of each row chart's bars, which also sizes it. */
  categoryOrders: CategoryOrders;
  /** Bumped whenever the table reloads or filters reset, which rebuilds every chart. */
  version: number;
  /** The width the charts fill, measured when they're built. */
  reportWidth?: number;
  /** What the month and weekday charts count. */
  timeMeasure: Measure;
  transplantOnly: boolean;
  englishProficiencyOnly: boolean;
  currentProvidersOnly: boolean;
  /** Which of an encounter's providers the provider chart counts: first, second or third listed. */
  providerColumn: ProviderColumn;
}

const PROVIDER_OPTIONS: { key: ProviderColumn; value: ProviderColumn; text: string }[] = [
  { key: 'doctor', value: 'doctor', text: 'Primary' },
  { key: 'doctor_secondary', value: 'doctor_secondary', text: 'Secondary' },
  { key: 'doctor_tertiary', value: 'doctor_tertiary', text: 'Tertiary' },
];

/** Identify the checkbox filters' clauses, so each checkbox replaces its own. */
const TRANSPLANT_FILTER = {};
const ENGLISH_PROFICIENCY_FILTER = {};

const TIME_MEASURES: [Measure, string][] = [
  ['encounters', 'Encounters'],
  ['hours', 'Hours'],
  ['patients', 'Patients'],
];

/** Whether going from `before` to `after` changes which encounters are loaded into the charts. */
function needsReload(before: ReportState, after: ReportState) {
  return Boolean(
    after.encounters !== before.encounters ||
    after.hideDocumentationAndCareCoordination !== before.hideDocumentationAndCareCoordination ||
    after.filterDocumentationTasks !== before.filterDocumentationTasks ||
    after.forceIndividualView !== before.forceIndividualView ||
    after.includeEveryoneElse !== before.includeEveryoneElse ||
    (after.dateFrom &&
      after.dateTo &&
      (after.dateFrom !== before.dateFrom || after.dateTo !== before.dateTo)),
  );
}

function measureName(measure: Measure) {
  return TIME_MEASURES.find(([each]) => each === measure)![1];
}

const YEARS_SHOWN_BY_DEFAULT = 5;

/** The first and last encounter dates, as 'yyyy-MM-dd'. */
function encounterDateRange(encounters: TransformedEncounter[]) {
  const first = minBy(encounters, (encounter) => encounter.parsedEncounterDate.getTime());
  const last = maxBy(encounters, (encounter) => encounter.parsedEncounterDate.getTime());

  if (!first || !last) {
    return { first: '', last: '' };
  }

  return {
    first: format(first.parsedEncounterDate, 'yyyy-MM-dd'),
    last: format(last.parsedEncounterDate, 'yyyy-MM-dd'),
  };
}

/** The last five years of data; "All dates" widens it to everything. */
export function defaultDates(encounters: TransformedEncounter[]) {
  const { first, last } = encounterDateRange(encounters);

  if (!first || !last) {
    return { dateFrom: '', dateTo: '' };
  }

  const recent = format(
    subYears(parse(last, 'yyyy-MM-dd', new Date()), YEARS_SHOWN_BY_DEFAULT),
    'yyyy-MM-dd',
  );

  return { dateFrom: recent > first ? recent : first, dateTo: last };
}

/** The intervention technique total; a function component so it can use the totals hook. */
function TechniqueTotal({ filters }: { filters: ReportFilters }) {
  return <>{formatTotal(useTotals(filters)?.interventionTechniques)}</>;
}

interface StatsProps {
  filters: ReportFilters;
  patients: boolean;
  filterStats: FilterStat[];
}

function Stats({ filters, patients, filterStats }: StatsProps) {
  return <ReportStats filterStats={filterStats} patients={patients} totals={useTotals(filters)} />;
}

export class InteractiveReport extends React.Component<ReportProps, ReportState> {
  state: ReportState = {
    categoryOrders: {},
    currentProvidersOnly: false,
    providerColumn: 'doctor',
    dateFrom: '',
    dateTo: '',
    englishProficiencyOnly: false,
    filterDocumentationTasks: false,
    forceIndividualView: false,
    hideDocumentationAndCareCoordination: false,
    includeEveryoneElse: false,
    monthReadout: '',
    months: [],
    timeMeasure: 'encounters',
    transplantOnly: false,
    version: 0,
  };

  filters = new ReportFilters(CHART_KEYS);

  /** Replaces every chart filter, keeping the checkbox filters that are on in `state`. */
  resetFilters(state: ReportState = this.state) {
    this.filters = new ReportFilters(CHART_KEYS);
    this.applyCheckboxFilters(state);
  }

  applyCheckboxFilters({ transplantOnly, englishProficiencyOnly }: ReportState) {
    this.filters.crossfilter.update(
      clausePoint('transplant', transplantOnly ? TRANSPLANT_PATIENT : undefined, {
        source: TRANSPLANT_FILTER,
      }),
    );
    this.filters.crossfilter.update(
      clausePoint('english_proficiency', englishProficiencyOnly ? LEP_PATIENT : undefined, {
        source: ENGLISH_PROFICIENCY_FILTER,
      }),
    );
  }

  /**
   * Redraws the charts at the new width without reloading the data. Chart filters are
   * cleared: each filter names the chart that made it, and that chart is replaced.
   */
  resize = () => {
    this.resetFilters();
    this.setState((state) => ({
      reportWidth: this.measureWidth(),
      version: state.version > 0 ? state.version + 1 : 0,
    }));
  };

  root = React.createRef<HTMLDivElement>();

  /** The report's content width; before the report has rendered, an estimate from the window. */
  measureWidth() {
    return this.root.current?.clientWidth ?? window.innerWidth - 100;
  }

  /**
   * Clears every chart filter and returns the controls to their defaults, except Individual View
   * and Include everyone else: someone else may be looking at the screen.
   */
  handleReset = () => {
    const { state } = this;
    const defaults = {
      ...defaultDates(state.encounters ?? []),
      currentProvidersOnly: false,
      providerColumn: 'doctor' as ProviderColumn,
      englishProficiencyOnly: false,
      filterDocumentationTasks: false,
      hideDocumentationAndCareCoordination: false,
      timeMeasure: 'encounters' as Measure,
      transplantOnly: false,
    };
    const next = { ...state, ...defaults };

    // componentDidUpdate reloads the charts when a control that chooses the encounters changed
    if (needsReload(state, next)) {
      this.setState(defaults);
      return;
    }

    this.resetFilters(next);
    this.setState((current) => ({ ...defaults, version: current.version + 1 }));
  };

  handleTransplantOnlyChange = () =>
    this.setState(
      (state) => ({ transplantOnly: !state.transplantOnly }),
      () => this.applyCheckboxFilters(this.state),
    );

  handleEnglishProficiencyOnlyChange = () =>
    this.setState(
      (state) => ({ englishProficiencyOnly: !state.englishProficiencyOnly }),
      () => this.applyCheckboxFilters(this.state),
    );

  /** Switches what the measured charts count; the rebuilt charts keep their filters. */
  handleTimeMeasureChange = (timeMeasure: Measure) => this.setState({ timeMeasure });

  handleCurrentProvidersOnlyChange = () => {
    this.filters.chart('doctor').reset();
    this.setState((state) => ({ currentProvidersOnly: !state.currentProvidersOnly }));
  };

  // a provider clicked in one position isn't a filter on another
  handleProviderColumnChange = (_e: React.SyntheticEvent, data: { value?: unknown }) => {
    this.filters.chart('doctor').reset();
    this.setState({ providerColumn: data.value as ProviderColumn });
  };

  /** Shows every encounter's date instead of the default recent range. */
  handleAllDates = () => {
    const { first, last } = encounterDateRange(this.state.encounters ?? []);
    this.setState({ dateFrom: first, dateTo: last });
  };

  async componentDidMount() {
    log.debug('InteractiveReport: loading');
    this.resize();

    window.addEventListener('resize', this.resize);

    this.setState({ loadStartTime: Date.now() });
    try {
      const encounters = await transform(
        true,
        true,
        (loadProgress) => this.setState({ loadProgress }),
        { encounterTypes: REPORT_ENCOUNTER_TYPES[this.props.kind] },
      );
      log.debug(`InteractiveReport: loaded ${encounters.length} encounters`);
      // componentDidUpdate loads the charts once the encounters and dates are in state
      this.setState({ encounters, loadProgress: null, ...defaultDates(encounters) });
    } catch (err) {
      this.setState({ loadError: err instanceof Error ? err.message : String(err) });
    }
  }

  componentWillUnmount() {
    window.removeEventListener('resize', this.resize);
  }

  async componentDidUpdate(_prevProps: ReportProps, prevState: ReportState) {
    if (needsReload(prevState, this.state)) {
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
      includeEveryoneElse,
    } = this.state;

    if (!encounters) {
      return;
    }

    const t0 = performance.now();
    const filteredEncounters = reportEncounters(encounters, {
      dateFrom,
      dateTo,
      filterDocumentationTasks,
      onlyUsername:
        audience === ReportAudience.INDIVIDUAL && !includeEveryoneElse ? username : undefined,
      encounterTypes: REPORT_ENCOUNTER_TYPES[this.props.kind],
    });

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

    const tRows = performance.now();
    await loadEncounterRows(rows);
    const tLoad = performance.now();

    const monthKeys = rows.map((row) => row.month as string).sort();
    const months =
      monthKeys.length > 0 ? monthRange(monthKeys[0], monthKeys[monthKeys.length - 1]) : [];
    const orders = categoryOrders(rows);

    log.debug(
      `InteractiveReport: filter+rows=${Math.round(tRows - t0)}ms, duckdb=${Math.round(tLoad - tRows)}ms, months+orders=${Math.round(performance.now() - tLoad)}ms (${rows.length} rows)`,
    );

    this.resetFilters();
    this.setState((state) => ({
      categoryOrders: orders,
      months,
      reportWidth: this.measureWidth(),
      version: state.version + 1,
    }));
  }

  print = () => window.print();

  /** Saves a file without patient information about where Other encounters' locations come from. */
  saveLocationDiagnostics = async () => {
    try {
      await window.trackingTool.saveOtherLocationDiagnostics([...LOCATIONS]);
    } catch (err) {
      log.error(`saving location diagnostics failed (${(err as Error).name})`);
    }
  };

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

  handleIncludeEveryoneElseChange = () =>
    this.setState((state) => ({ includeEveryoneElse: !state.includeEveryoneElse }));

  handleHideDocumentationAndCareCoordinationChange = () =>
    this.setState((state) => ({
      hideDocumentationAndCareCoordination: !state.hideDocumentationAndCareCoordination,
    }));

  handleHideSocialWorkersChange = (_e: React.SyntheticEvent, data: { checked?: boolean }) =>
    this.setState({ hideSocialWorkers: data.checked });

  /** Chart width for a row of `columns` charts. */
  width(columns: number) {
    // whole pixels, so a row of floated charts never adds up to more than the report is wide
    return Math.floor((this.state.reportWidth ?? 1200) / columns);
  }

  buildMonthChart = (vg: VgApi) => {
    // the chart is rebuilt when the measure changes, so its readout keeps this one
    const measure = this.state.timeMeasure;
    const element = monthChart(vg, {
      key: 'month',
      filters: this.filters,
      width: this.width(1),
      height: 150,
      months: this.state.months,
      marginLeft: MONTH_MARGIN_LEFT,
      marginRight: MONTH_MARGIN_RIGHT,
      measure,
    });

    // Bars are too narrow for a value label over several years, so the month under the
    // pointer is written next to the chart title: the month whose column the pointer is in, as
    // a quiet month's bar is too short to point at.
    element.addEventListener('pointermove', (event: PointerEvent) => {
      const bars = (element as HTMLElement & { value?: PlotWithMarks }).value?.marks[0]?.data;
      const month = monthAt(element, event);

      if (!bars || month === undefined || !this.state.months.includes(month)) {
        this.setState({ monthReadout: '' });
        return;
      }

      const index = bars.columns.x1.findIndex((start) => monthKeyOf(start as Date) === month);
      const value = index === -1 ? 0 : Number(bars.columns.y[index]);
      this.setState({
        monthReadout: `${monthTitle(month)}: ${d3Format(',')(value)} ${measure}`,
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
      measure: this.state.timeMeasure,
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
    });

  row(
    key: string,
    column: keyof EncounterRow,
    columns: number,
    extra: Partial<Parameters<typeof rowChart>[1]> = {},
  ) {
    // largest first by what the bars count, unless the chart has an order of its own
    const order =
      extra.order ?? this.state.categoryOrders[column]?.[extra.measure ?? 'encounters'];

    return (vg: VgApi) =>
      rowChart(vg, {
        key,
        column,
        filters: this.filters,
        width: this.width(columns),
        height: rowChartHeight(order?.length ?? 0),
        ...extra,
        order: order ?? [],
      });
  }

  /** `rebuildOn` lists values that, when they change, redraw this chart. */
  renderChart(
    id: string,
    title: React.ReactNode,
    build: (vg: VgApi) => Element,
    rebuildOn: unknown[] = [],
  ) {
    return (
      <div className="mosaic-chart" id={id}>
        <strong>{title}</strong>
        <MosaicPlot build={build} version={[this.state.version, ...rebuildOn].join('-')} />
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

    const { englishProficiencyOnly, includeEveryoneElse, timeMeasure, transplantOnly } =
      this.state;
    const timeMeasureName = measureName(timeMeasure);
    const isOtherReport = this.props.kind === ReportKind.OTHER;

    return (
      <div className={hideSocialWorkers ? 'hide-social-workers' : ''} ref={this.root}>
        <div className="button-row">
          <Button onClick={this.print}>Print</Button>
          {isOtherReport && (
            <Button onClick={this.saveLocationDiagnostics}>Save location diagnostics…</Button>
          )}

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

          <Button className="all-dates" onClick={this.handleAllDates} size="small">
            All dates
          </Button>

          {!isOtherReport && (
            <Checkbox
              checked={filterDocumentationTasks}
              label="Filter documentation-only encounters"
              onChange={this.handleFilterDocumentationTasksChange}
            />
          )}

          {audience === ReportAudience.ADMINISTRATOR && (
            <Checkbox
              checked={forceIndividualView}
              label="Individual View"
              onChange={this.handleForceIndividualViewChange}
            />
          )}

          {audience === ReportAudience.INDIVIDUAL && (
            <Checkbox
              checked={includeEveryoneElse}
              label="Include everyone else"
              onChange={this.handleIncludeEveryoneElseChange}
            />
          )}
        </div>

        {version > 0 && (
          <>
            {/* not keyed by version: the previous totals stay up until the new ones arrive */}
            <Stats
              filterStats={
                isOtherReport
                  ? []
                  : [
                      {
                        label: 'Transplant patients',
                        total: 'transplantPatients',
                        active: transplantOnly,
                        onToggle: this.handleTransplantOnlyChange,
                      },
                      {
                        label: 'LEP patients',
                        total: 'lepPatients',
                        active: englishProficiencyOnly,
                        onToggle: this.handleEnglishProficiencyOnlyChange,
                      },
                    ]
              }
              filters={this.filters}
              patients={!isOtherReport}
            />

            <div className="report-controls">
              <Button.Group className="time-measure" size="mini">
                {/* Other encounters have no patients to count */}
                {TIME_MEASURES.filter(([measure]) => !isOtherReport || measure !== 'patients').map(
                  ([measure, name]) => (
                    <Button
                      active={measure === timeMeasure}
                      key={measure}
                      // eslint-disable-next-line react-perf/jsx-no-new-function-as-prop -- three buttons
                      onClick={() => this.handleTimeMeasureChange(measure)}
                    >
                      {name}
                    </Button>
                  ),
                )}
              </Button.Group>

              <button className="button-link reset" onClick={this.handleReset} type="button">
                Reset filters
              </button>
            </div>

            {this.renderChart(
              'encounter-date-chart',
              <>
                {timeMeasureName} by Month
                <span className="chart-hover-readout">{this.state.monthReadout}</span>
              </>,
              this.buildMonthChart,
              [timeMeasure],
            )}

            <div className="clear" />

            {this.renderChart(
              'weekday-chart',
              `${timeMeasureName} by Weekday`,
              this.buildWeekdayChart,
              [timeMeasure],
            )}
            {!isOtherReport &&
              this.renderChart(
                'number-of-interventions-chart',
                'Number of Interventions per Encounter',
                this.buildInterventionsPerEncounterChart,
              )}
            {this.renderChart('time-chart', 'Time Spent per Encounter', this.buildTimeChart)}

            <div className="clear" />

            {isOtherReport ? this.renderOtherCharts() : this.renderAllEncounterCharts()}
          </>
        )}
      </div>
    );
  }

  /** The Other report's charts below the time charts. */
  renderOtherCharts() {
    return (
      <>
        {this.renderChart(
          'other-category-chart',
          'Other category (encounters)',
          this.row('other_category', 'other_category', 2),
        )}
        {this.renderChart(
          'other-category-time-chart',
          'Other category (hours)',
          this.row('other_category_hours', 'other_category', 2, { measure: 'hours' }),
        )}

        <div className="clear" />

        {this.renderSocialWorkerChart(2)}

        <div className="clear" />
      </>
    );
  }

  /** A chart whose bars count what the Encounters/Hours/Patients buttons choose. */
  renderMeasuredChart(
    id: string,
    title: React.ReactNode,
    key: string,
    column: keyof EncounterRow,
    columns: number,
    extra: Partial<Parameters<typeof rowChart>[1]> = {},
  ) {
    const { timeMeasure } = this.state;

    return this.renderChart(
      id,
      title,
      this.row(key, column, columns, { ...extra, measure: timeMeasure }),
      [timeMeasure],
    );
  }

  renderSocialWorkerChart(columns: number) {
    return this.renderMeasuredChart(
      'user-chart',
      <>
        {measureName(this.state.timeMeasure)} per Social Worker &nbsp;&nbsp;&nbsp;
        <Checkbox label="Hide" onChange={this.handleHideSocialWorkersChange} />
      </>,
      'social_worker',
      'social_worker',
      columns,
      // the individual view opens on the user's own encounters
      {
        selected: this.state.forceIndividualView ? usernameToName(this.props.username) : undefined,
      },
    );
  }

  /** The Interactive Report's charts below the time charts. */
  renderAllEncounterCharts() {
    const {
      currentProvidersOnly,
      hideDocumentationAndCareCoordination,
      providerColumn,
      timeMeasure,
    } = this.state;
    const name = measureName(timeMeasure);

    return (
      <>
        {this.renderChart('test-chart', 'Assessments', this.row('tests', 'tests', 4))}
        {this.renderChart(
          'phq-chart',
          'PHQ Scores',
          this.row('phq', 'phq', 4, { order: PHQ_ORDER }),
        )}
        {this.renderChart(
          'gad-chart',
          'GAD Scores',
          this.row('gad', 'gad', 4, { order: GAD_ORDER }),
        )}
        {this.renderChart(
          'moca-chart',
          'MOCA Scores',
          this.row('moca', 'moca', 4, { order: MOCA_ORDER }),
        )}

        <div className="clear" />

        {this.renderMeasuredChart(
          'location-chart',
          `${name} per Location`,
          'location',
          'location',
          3,
        )}
        {this.renderMeasuredChart('clinic-chart', `${name} per Clinic`, 'clinic', 'clinic', 3)}
        {this.renderSocialWorkerChart(3)}

        <div className="clear" />

        {this.renderChart(
          'age-chart',
          'Age (unique MRNs)',
          this.row('age_bucket', 'age_bucket', 4, { measure: 'patients' }),
        )}
        {this.renderChart(
          'diagnosis-chart',
          'Diagnosis Type (unique MRNs)',
          this.row('diagnosis_type', 'diagnosis_type', 4, {
            measure: 'patients',
          }),
        )}
        {this.renderChart(
          'stage-chart',
          'Stage (unique MRNs)',
          this.row('stage', 'stage', 4, { measure: 'patients' }),
        )}
        {this.renderChart(
          'encounter-type-chart',
          'Encounters per Type',
          this.row('encounter_type', 'encounter_type', 4),
        )}

        <div className="clear" />

        {this.renderChart(
          'doctor-chart',
          <>
            <Dropdown
              className="provider-position"
              inline
              onChange={this.handleProviderColumnChange}
              options={PROVIDER_OPTIONS}
              value={providerColumn}
            />{' '}
            Provider (unique MRNs) &nbsp;&nbsp;&nbsp;
            <Checkbox
              checked={currentProvidersOnly}
              label="Current providers only"
              onChange={this.handleCurrentProvidersOnlyChange}
            />
          </>,
          this.row('doctor', providerColumn, 2, {
            measure: 'patients',
            view: currentProvidersOnly ? currentProviderView(providerColumn) : undefined,
          }),
          [currentProvidersOnly, providerColumn],
        )}
        {this.renderMeasuredChart(
          'intervention-techniques-chart',
          <>
            Intervention techniques ({name.toLowerCase()})
            {/* the total counts techniques checked, which only matches the bars when they count encounters */}
            {timeMeasure === 'encounters' && (
              <>
                : <TechniqueTotal filters={this.filters} />
              </>
            )}
          </>,
          'intervention_techniques',
          'intervention_techniques',
          2,
        )}
        {this.renderMeasuredChart(
          'intervention-chart',
          <>
            Interventions ({name.toLowerCase()}) &nbsp;&nbsp;&nbsp;
            <Checkbox
              checked={hideDocumentationAndCareCoordination}
              label="Hide Documentation and Care Coordination"
              onChange={this.handleHideDocumentationAndCareCoordinationChange}
            />
          </>,
          'interventions',
          'interventions',
          2,
        )}

        <div className="clear" />
      </>
    );
  }
}

interface PlotWithMarks {
  marks: { data?: { columns: Record<string, unknown[]> } }[];
}
