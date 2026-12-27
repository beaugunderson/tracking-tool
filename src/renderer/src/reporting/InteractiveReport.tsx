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
  type EncounterRow,
  LEP_PATIENT,
  MAX_INTERVENTIONS_BUCKET,
  type ProviderColumn,
  PSYCHOSOCIAL_COMPLETED,
  PSYCHOSOCIAL_DAYS_ORDER,
  PSYCHOSOCIAL_NOT_COMPLETED,
  TIME_BIN_MAX,
  TIME_BIN_WIDTH,
  TRANSPLANT_PATIENT,
} from './encounter-table';
import { format as d3Format } from 'd3';
import { type DateRange, loadReportRows, selectEncounters } from './duckdb';
import {
  EncounterTypeStats,
  type FilterStat,
  FilterStats,
  formatTotal,
  ReportStats,
  useTotals,
} from './ReportStats';
import { format, parse, startOfMonth, subYears } from 'date-fns';
import { HIDDEN_INTERVENTIONS, INTERVENTION_TECHNIQUES } from '../../../shared/encounter-row';
import { INTERVENTIONS, MENTAL_HEALTH_INTERVENTION_NAMES } from '../patient-interventions';
import { LOCATIONS } from '../options';
import { map, uniq, zipObject } from 'lodash';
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
} from '../../../shared/transform';
import { usernameToName } from '../../../shared/usernames';

const log = {
  debug: (...args: unknown[]) => window.trackingTool.logDebug(...args),
  error: (...args: unknown[]) => window.trackingTool.logError(...args),
};

/** What the main process needs from the forms to build the report's rows. */
const ROW_OPTIONS = {
  mentalHealthInterventions: MENTAL_HEALTH_INTERVENTION_NAMES,
  otherCategoryNames: zipObject(
    map(OTHER_ENCOUNTER_OPTIONS, 'fieldName') as string[],
    map(OTHER_ENCOUNTER_OPTIONS, 'name') as string[],
  ),
};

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

/** The `tests` column's values. They're goals, so the chart shows the ones nobody did too. */
const ASSESSMENTS = ['PHQ', 'GAD', 'MoCA', 'Other Assessment'];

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
  'psychosocial',
  'psychosocial_days',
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

/** Each report's encounter types, as the encounter_type column names them. */
const REPORT_ENCOUNTER_TYPES: Record<ReportKind, string[]> = {
  [ReportKind.INTERACTIVE]: ['Patient', 'Community', 'Staff'],
  [ReportKind.OTHER]: ['Other'],
};

interface ReportProps {
  audience: ReportAudience;
  kind: ReportKind;
  username: string;
}

interface ReportState {
  dateFrom: string;
  dateTo: string;
  /** The loaded encounters' dates; set once they're in DuckDB's base table. */
  dateRange?: DateRange;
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
    after.dateRange !== before.dateRange ||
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

/** The last five years of data, in whole months; "All dates" widens it to everything. */
export function defaultDates({ first, last }: DateRange) {
  if (!first || !last) {
    return { dateFrom: '', dateTo: '' };
  }

  const recent = format(
    startOfMonth(subYears(parse(last, 'yyyy-MM-dd', new Date()), YEARS_SHOWN_BY_DEFAULT)),
    'yyyy-MM-dd',
  );

  return { dateFrom: recent > first ? recent : first, dateTo: last };
}

/** January 1 through December 31 of `today`'s year. */
export function currentYearDates(today: Date) {
  const year = today.getFullYear();
  return { dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` };
}

/**
 * Every intervention the interventions chart can show, alphabetically, so the ones nobody did
 * still get a row: the current interventions as the chart names them, minus those hidden.
 */
export function interventionChartCategories({
  filterDocumentationTasks,
  hideDocumentationAndCareCoordination,
}: {
  filterDocumentationTasks: boolean;
  hideDocumentationAndCareCoordination: boolean;
}) {
  const hidden = new Set([
    ...(filterDocumentationTasks ? ['Documentation'] : []),
    ...(hideDocumentationAndCareCoordination ? HIDDEN_INTERVENTIONS : []),
  ]);
  const names = INTERVENTIONS.filter((intervention) => !intervention.retired).map(
    (intervention) =>
      MENTAL_HEALTH_INTERVENTION_NAMES.includes(intervention.name)
        ? INTERVENTION_TECHNIQUES
        : intervention.name,
  );

  return uniq(names)
    .filter((name) => !hidden.has(name))
    .sort((a, b) => a.localeCompare(b));
}

/** The intervention technique total; a function component so it can use the totals hook. */
function TechniqueTotal({ filters }: { filters: ReportFilters }) {
  return <>{formatTotal(useTotals(filters)?.interventionTechniques)}</>;
}

function Stats({ filters, patients }: { filters: ReportFilters; patients: boolean }) {
  return <ReportStats patients={patients} totals={useTotals(filters)} />;
}

function PatientFilterStats({
  filters,
  filterStats,
}: {
  filters: ReportFilters;
  filterStats: FilterStat[];
}) {
  return <FilterStats filterStats={filterStats} totals={useTotals(filters)} />;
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
      ...defaultDates(state.dateRange ?? { first: '', last: '' }),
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
    const { first, last } = this.state.dateRange ?? { first: '', last: '' };
    this.setState({ dateFrom: first, dateTo: last });
  };

  handleCurrentYear = () => this.setState(currentYearDates(new Date()));

  async componentDidMount() {
    log.debug('InteractiveReport: loading');
    this.resize();

    window.addEventListener('resize', this.resize);

    this.setState({ loadStartTime: Date.now() });
    try {
      const dateRange = await loadReportRows(
        REPORT_ENCOUNTER_TYPES[this.props.kind],
        ROW_OPTIONS,
        (loadProgress) => this.setState({ loadProgress }),
      );
      // componentDidUpdate selects the charts' encounters once the dates are in state
      this.setState({ dateRange, loadProgress: null, ...defaultDates(dateRange) });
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

  /** Selects the encounters that pass the top-row controls and redraws the charts. */
  async loadCharts() {
    const { audience, username } = this.props;
    const {
      dateFrom,
      dateRange,
      dateTo,
      filterDocumentationTasks,
      forceIndividualView,
      hideDocumentationAndCareCoordination,
      includeEveryoneElse,
    } = this.state;

    if (!dateRange) {
      return;
    }

    // by name, since one person can have two usernames
    const name = usernameToName(username);
    const selected = await selectEncounters({
      dateFrom,
      dateTo,
      filterDocumentationTasks,
      hideDocumentationAndCareCoordination,
      onlySocialWorker:
        audience === ReportAudience.INDIVIDUAL && !includeEveryoneElse ? name : undefined,
      individualSocialWorker:
        audience === ReportAudience.INDIVIDUAL || forceIndividualView ? name : undefined,
      encounterTypes: REPORT_ENCOUNTER_TYPES[this.props.kind],
    });

    const months = selected.months ? monthRange(...selected.months) : [];
    const orders = categoryOrders(selected.tallies);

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

    // Over several years the axis names only the years, so the month under the pointer is
    // written next to the chart title: the month whose column the pointer is in, as a quiet
    // month's bar is too short to point at.
    element.addEventListener('pointermove', (event: PointerEvent) => {
      const bars = (element as HTMLElement & { value?: PlotWithMarks }).value?.marks[0]?.data;
      const month = monthAt(element, event);

      if (!bars || month === undefined || !this.state.months.includes(month)) {
        this.setState({ monthReadout: '' });
        return;
      }

      const index = bars.columns.x1.findIndex((start) => monthKeyOf(start as Date) === month);
      const value = index === -1 ? 0 : Math.round(Number(bars.columns.y[index]));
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
      dateRange,
      filterDocumentationTasks,
      forceIndividualView,
      hideSocialWorkers,
      version,
    } = this.state;

    if (!dateRange) {
      return (
        <PageLoader
          error={this.state.loadError}
          progress={this.state.loadProgress}
          startTime={this.state.loadStartTime}
        />
      );
    }

    const { includeEveryoneElse, timeMeasure } = this.state;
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

          <Button className="date-preset" onClick={this.handleCurrentYear} size="small">
            Current year
          </Button>

          <Button className="date-preset" onClick={this.handleAllDates} size="small">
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
            <Stats filters={this.filters} patients={!isOtherReport} />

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

            {isOtherReport ? this.renderOtherCharts() : this.renderAllEncounterCharts()}
          </>
        )}
      </div>
    );
  }

  renderWeekdayChart() {
    const { timeMeasure } = this.state;

    return this.renderChart(
      'weekday-chart',
      `${measureName(timeMeasure)} by Weekday`,
      this.buildWeekdayChart,
      [timeMeasure],
    );
  }

  renderTimeChart() {
    return this.renderChart('time-chart', 'Time Spent per Encounter', this.buildTimeChart);
  }

  /** The Other report's charts below the month chart. */
  renderOtherCharts() {
    return (
      // two rows of two charts, with the social worker chart beside both
      <div className="chart-grid three-columns">
        {this.renderWeekdayChart()}
        {this.renderTimeChart()}
        {this.renderSocialWorkerChart(3)}

        {this.renderChart(
          'other-category-chart',
          'Other category (encounters)',
          this.row('other_category', 'other_category', 3),
        )}
        {this.renderChart(
          'other-category-time-chart',
          'Other category (hours)',
          this.row('other_category_hours', 'other_category', 3, { measure: 'hours' }),
        )}
      </div>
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

  /** The Interactive Report's charts below the month chart. */
  renderAllEncounterCharts() {
    const {
      currentProvidersOnly,
      englishProficiencyOnly,
      hideDocumentationAndCareCoordination,
      providerColumn,
      timeMeasure,
      transplantOnly,
    } = this.state;
    const name = measureName(timeMeasure);

    return (
      <>
        {this.renderWeekdayChart()}
        {this.renderChart(
          'number-of-interventions-chart',
          'Number of Interventions per Encounter',
          this.buildInterventionsPerEncounterChart,
        )}
        {this.renderTimeChart()}

        <div className="clear" />

        {/* rows of three charts, with the social worker chart beside them all */}
        <div className="chart-grid">
          {this.renderChart(
            'test-chart',
            'Assessments',
            this.row('tests', 'tests', 4, { keepEmpty: ASSESSMENTS }),
          )}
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
          {this.renderSocialWorkerChart(4)}

          {this.renderChart(
            'psychosocial-chart',
            'Psychosocial Completed (unique MRNs)',
            this.row('psychosocial', 'psychosocial', 4, {
              measure: 'patients',
              order: [PSYCHOSOCIAL_COMPLETED, PSYCHOSOCIAL_NOT_COMPLETED],
              percent: true,
            }),
          )}
          {this.renderChart(
            'psychosocial-days-chart',
            'Days from First Encounter to Psychosocial (unique MRNs first seen since 1/1/2027)',
            this.row('psychosocial_days', 'psychosocial_days', 4, {
              measure: 'patients',
              order: PSYCHOSOCIAL_DAYS_ORDER,
              keepOrder: true,
            }),
          )}
          {this.renderChart(
            'moca-chart',
            'MOCA Scores',
            this.row('moca', 'moca', 4, { order: MOCA_ORDER }),
          )}

          <PatientFilterStats
            filterStats={[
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
            ]}
            filters={this.filters}
          />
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

          <div id="encounter-type-stats">
            <strong>Encounters per Type</strong>
            <EncounterTypeStats
              filters={this.filters}
              types={REPORT_ENCOUNTER_TYPES[ReportKind.INTERACTIVE]}
            />
          </div>
          {this.renderChart(
            'stage-chart',
            'Stage (unique MRNs)',
            this.row('stage', 'stage', 4, { measure: 'patients' }),
          )}
        </div>

        {this.renderMeasuredChart(
          'location-chart',
          `${name} per Location`,
          'location',
          'location',
          2,
        )}
        {this.renderMeasuredChart('clinic-chart', `${name} per Clinic`, 'clinic', 'clinic', 2)}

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
        <div className="chart-stack">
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
            // Caryn wants to see the interventions nobody is doing
            {
              keepEmpty: interventionChartCategories({
                filterDocumentationTasks: this.state.filterDocumentationTasks,
                hideDocumentationAndCareCoordination,
              }),
            },
          )}
        </div>

        <div className="clear" />
      </>
    );
  }
}

interface PlotWithMarks {
  marks: { data?: { columns: Record<string, unknown[]> } }[];
}
