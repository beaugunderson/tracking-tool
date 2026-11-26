import './InteractiveReport.css';
import 'dc/dist/style/dc.css';
import * as d3 from 'd3';
import * as dc from 'dc';
import crossfilter from 'crossfilter2';
import { format, getISODay, isWithinInterval, parse } from 'date-fns';
// import mergeImg from 'merge-img';
import React from 'react';
import reductio from 'reductio';
// import typedArrayToBuffer from 'typedarray-to-buffer';
import {
  Button,
  Checkbox,
  // Container,
  Input,
  // Modal,
  Statistic,
} from 'semantic-ui-react';
import {
  EXCLUDE_NUMBER_VALUE,
  EXCLUDE_STRING_VALUE,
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
import { isBoolean, isNaN, isString, map, maxBy, minBy, zipObject } from 'lodash';
import { MENTAL_HEALTH_INTERVENTION_NAMES as MENTAL_HEALTH_INTERVENTION_NAMES_ARRAY } from '../patient-interventions';

const MENTAL_HEALTH_INTERVENTION_SET = new Set(MENTAL_HEALTH_INTERVENTION_NAMES_ARRAY);
import { chartView, encounterRow } from './encounter-table';
import { loadEncounterRows } from './duckdb';
import { monthRange, monthTicks, monthTitle, showValueLabels } from './month-axis';
import { MosaicPlot, type VgApi } from './MosaicPlot';
import { OTHER_ENCOUNTER_OPTIONS } from '../forms/OtherEncounterForm';
import { PageLoader } from '../components/PageLoader';
import { transform } from './load-encounters';
import { usernameToName } from '../usernames';

const log = { debug: (...args: unknown[]) => window.trackingTool.logDebug(...args) };

dc.config.defaultColors(d3.schemeCategory10 as string[]);

const DEFAULT_MARGINS = { top: 10, right: 50, bottom: 30, left: 30 };

const VERTICAL_CHART_MARGINS = { ...DEFAULT_MARGINS, left: 55 };
const HORIZONTAL_CHART_MARGINS = { ...DEFAULT_MARGINS, left: 55 };

const OTHER_FIELD_NAMES: string[] = map(OTHER_ENCOUNTER_OPTIONS, 'fieldName') as string[];
const OTHER_FIELD_MAPPING = zipObject(
  OTHER_FIELD_NAMES,
  map(OTHER_ENCOUNTER_OPTIONS, 'name') as string[],
);

const TITLE_PADDING = 78;

const GAD_PHQ_ORDERING = {
  [SCORE_SEVERE]: 0,
  [SCORE_MODERATELY_SEVERE]: 1,
  [SCORE_MODERATE]: 2,
  [SCORE_MILD_MINIMAL_OR_NONE]: 3,
  [SCORE_DECLINED]: 4,
};

const MOCA_ORDERING = {
  [SCORE_MAY_INDICATE_COGNITIVE_IMPAIRMENT]: 0,
  [SCORE_NORMAL]: 1,
  [SCORE_DECLINED]: 2,
};

// function sleep(ms) {
//   return new Promise(resolve => setTimeout(resolve, ms));
// }

// function screenshot(difference?: number) {
//   const { scaleFactor } = screen.getPrimaryDisplay();

//   const captureRect = {
//     x: 0,
//     y: difference || 0,
//     width: window.innerWidth * scaleFactor,
//     height: (difference ? window.innerHeight - difference : window.innerHeight) * scaleFactor
//   };

//   return new Promise(resolve => remote.getCurrentWindow().capturePage(captureRect, resolve));
// }

function removeExcludedData(group) {
  return {
    all() {
      return group
        .all()
        .filter((d) => d.key !== EXCLUDE_STRING_VALUE && d.key !== EXCLUDE_NUMBER_VALUE);
    },
  };
}

const uniqueMrn = reductio()
  .exception((d: TransformedEncounter) => d.providenceOrSwedishMrn)
  .exceptionCount(true);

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
  mosaicVersion?: number;
  // screenshotData?: string;
  windowWidth?: number;
}

export class InteractiveReport extends React.Component<ReportProps, ReportState> {
  state: ReportState = {
    dateFrom: '',
    dateTo: '',
    filterDocumentationTasks: false,
    forceIndividualView: false,
    hideDocumentationAndCareCoordination: false,
  };

  resize = () => this.setState({ windowWidth: window.innerWidth });

  handleReset = () => {
    dc.filterAll();
    dc.redrawAll();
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
      // componentDidUpdate draws the charts once the encounters are in state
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
      this.state.windowWidth !== prevState.windowWidth ||
      (this.state.dateFrom &&
        this.state.dateTo &&
        (this.state.dateFrom !== prevState.dateFrom || this.state.dateTo !== prevState.dateTo))
    ) {
      await this.renderCharts();
    }
  }

  async renderCharts() {
    log.debug('renderCharts()');

    const { audience, username } = this.props;

    const {
      dateFrom,
      dateTo,
      encounters,
      filterDocumentationTasks,
      forceIndividualView,
      hideDocumentationAndCareCoordination,
      windowWidth,
    } = this.state;

    if (!encounters) {
      return;
    }

    // TODO: when dc's types are updated switch to new way of instantiating, e.g. `new dc.RowChart`

    // #region chart definitions
    // row charts
    const ageBucketChart = dc.rowChart('#age-chart');
    const clinicChart = dc.rowChart('#clinic-chart');
    const diagnosisChart = dc.rowChart('#diagnosis-chart');
    const doctorChart = dc.rowChart('#doctor-chart');
    const encounterTypeChart = dc.rowChart('#encounter-type-chart');
    const gadChart = dc.rowChart('#gad-chart');
    const interventionTechniquesChart = dc.rowChart('#intervention-techniques-chart');
    const interventionChart = dc.rowChart('#intervention-chart');
    const limitedEnglishProficiencyChart = dc.rowChart('#limited-english-proficiency-chart');
    const locationChart = dc.rowChart('#location-chart');
    const mocaChart = dc.rowChart('#moca-chart');
    const otherCategoryChart = dc.rowChart('#other-category-chart');
    const otherCategoryTimeChart = dc.rowChart('#other-category-time-chart');
    const phqChart = dc.rowChart('#phq-chart');
    const transplantChart = dc.rowChart('#transplant-chart');
    const stageChart = dc.rowChart('#stage-chart');
    const testChart = dc.rowChart('#test-chart');
    const userChart = dc.rowChart('#user-chart');

    // bar charts
    const dayOfWeekChart = dc.barChart('#weekday-chart');
    const encountersByDateChart = dc.barChart('#encounter-date-chart');
    const numberOfInterventionsChart = dc.barChart('#number-of-interventions-chart');
    const timeChart = dc.barChart('#time-chart');
    // #endregion

    log.debug('filtering encounters');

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

    log.debug('end filtering encounters');

    await loadEncounterRows(
      filteredEncounters.map((encounter) =>
        encounterRow(encounter, {
          mentalHealthInterventions: MENTAL_HEALTH_INTERVENTION_SET,
          otherCategoryNames: OTHER_FIELD_MAPPING,
          socialWorkerName: usernameToName,
          individualUsername:
            audience === ReportAudience.INDIVIDUAL || forceIndividualView ? username : undefined,
          hideDocumentationAndCareCoordination,
        }),
      ),
    );
    this.setState((state) => ({ mosaicVersion: (state.mosaicVersion ?? 0) + 1 }));

    const ndx = crossfilter(filteredEncounters);

    const colors = ['#6baed6'];
    const paddedWidth = windowWidth - 100;

    // #region totals — single shared groupAll with incremental counters
    log.debug('renderNumber() calls');

    interface NumberStats {
      totalEncounters: number;
      totalMinutes: number;
      validEntryCount: number;
      mrnCounts: Map<string, number>;
      mentalHealthInterventions: number;
    }

    function countMentalHealth(d: TransformedEncounter): number {
      let count = 0;
      for (const intervention of d.interventions) {
        if (MENTAL_HEALTH_INTERVENTION_SET.has(intervention)) count++;
      }
      return count;
    }

    /* eslint-disable no-param-reassign -- crossfilter reduce API requires mutation */
    function addStats(stats: NumberStats, d: TransformedEncounter): NumberStats {
      stats.totalEncounters += 1;
      stats.mentalHealthInterventions += countMentalHealth(d);
      if (d.providenceOrSwedishMrn !== EXCLUDE_STRING_VALUE) {
        stats.totalMinutes += d.parsedTimeSpent;
        stats.validEntryCount += 1;
        const mrn = d.providenceOrSwedishMrn;
        stats.mrnCounts.set(mrn, (stats.mrnCounts.get(mrn) || 0) + 1);
      }
      return stats;
    }

    function removeStats(stats: NumberStats, d: TransformedEncounter): NumberStats {
      stats.totalEncounters -= 1;
      stats.mentalHealthInterventions -= countMentalHealth(d);
      if (d.providenceOrSwedishMrn !== EXCLUDE_STRING_VALUE) {
        stats.totalMinutes -= d.parsedTimeSpent;
        stats.validEntryCount -= 1;
        const mrn = d.providenceOrSwedishMrn;
        const count = (stats.mrnCounts.get(mrn) || 0) - 1;
        if (count <= 0) stats.mrnCounts.delete(mrn);
        else stats.mrnCounts.set(mrn, count);
      }
      return stats;
    }
    /* eslint-enable no-param-reassign */

    function initStats(): NumberStats {
      return {
        totalEncounters: 0,
        totalMinutes: 0,
        validEntryCount: 0,
        mrnCounts: new Map(),
        mentalHealthInterventions: 0,
      };
    }

    const statsGroup = ndx.groupAll<NumberStats>().reduce(addStats, removeStats, initStats);

    function renderNumber(selector: string, accessor: (s: NumberStats) => number) {
      const number = dc.numberDisplay(selector);
      number
        .formatNumber(d3.format(',.1~f'))
        .group(statsGroup)
        .transitionDuration(0)
        .valueAccessor(accessor);
      number.render();
    }

    renderNumber('#total-encounters', (s) => s.totalEncounters);

    renderNumber('#average-minutes-per-entry', (s) => {
      const value = s.totalMinutes / s.validEntryCount;
      return isNaN(value) ? 0 : value;
    });

    renderNumber('#average-encounters', (s) => {
      const value = s.validEntryCount / s.mrnCounts.size;
      return isNaN(value) ? 0 : value;
    });

    renderNumber('#average-time', (s) => {
      const value = s.totalMinutes / s.mrnCounts.size;
      return isNaN(value) ? 0 : value;
    });

    renderNumber('#unique-patients', (s) => s.mrnCounts.size);

    renderNumber('#total-intervention-techniques', (s) => s.mentalHealthInterventions);

    log.debug('end renderNumber() calls');
    // #endregion

    // #region encounters by day
    const encounterDateDimension = ndx.dimension((d) => format(d.parsedEncounterDate, 'yyyy-MM'));
    const encounterDateGroup = encounterDateDimension.group().reduceCount();

    // Fixed domain covering every month in range, so months with no encounters still take a slot
    // and the axis stays put while other charts are brushed
    const monthKeys = encounterDateGroup.all().map((d) => d.key as string);
    const months =
      monthKeys.length > 0 ? monthRange(monthKeys[0], monthKeys[monthKeys.length - 1]) : [];
    const monthBandWidth =
      (windowWidth - VERTICAL_CHART_MARGINS.left - VERTICAL_CHART_MARGINS.right) /
      Math.max(months.length, 1);
    const ticks = monthTicks(months, monthBandWidth);
    const tickLabels = new Map(ticks.map((tick) => [tick.key, tick.label]));
    const monthReadout = (d: { key: unknown; value: unknown }) =>
      `${monthTitle(d.key as string)}: ${d3.format(',')(d.value as number)} encounters`;

    encountersByDateChart
      .width(windowWidth)
      .height(150)
      .brushOn(true)
      .x(d3.scaleBand().domain(months))
      .xUnits(dc.units.ordinal)
      .elasticX(false)
      .elasticY(true)
      .renderLabel(showValueLabels(monthBandWidth))
      .title(monthReadout)
      // Bars are too narrow for a value label over six years, so the month under the mouse
      // is written next to the chart title as soon as the pointer enters a bar
      .on('pretransition', (chart) => {
        const readout = d3.select('#encounter-date-readout');
        chart
          .selectAll('rect.bar')
          .on('mouseenter', (_event: MouseEvent, d: { data: { key: unknown; value: unknown } }) =>
            readout.text(monthReadout(d.data)),
          )
          .on('mouseleave', () => readout.text(''));
      })
      .yAxisLabel('Encounters')
      // @ts-expect-error dc.js yAxisPadding typing mismatch
      .yAxisPadding('15%')
      .dimension(encounterDateDimension)
      .group(encounterDateGroup)
      .margins(VERTICAL_CHART_MARGINS);

    encountersByDateChart
      .xAxis()
      .tickValues(ticks.map((tick) => tick.key))
      .tickFormat((d) => tickLabels.get(d as string) ?? '');

    encountersByDateChart.yAxis().ticks(7);
    encountersByDateChart.yAxisMin = () => 0;

    encountersByDateChart.render();
    // #endregion

    // #region day of week
    const dayOfWeekDimension = ndx.dimension((d) => {
      const weekday = getISODay(d.parsedEncounterDate);

      // exclude weekend days
      if (weekday > 5) {
        return EXCLUDE_NUMBER_VALUE;
      }

      return weekday;
    });
    const dayOfWeekGroup = dayOfWeekDimension.group().reduceCount();

    dayOfWeekChart
      .width(paddedWidth / 3)
      .height(200)
      .brushOn(false)
      .x(d3.scaleBand())
      .xUnits(dc.units.ordinal)
      .elasticX(true)
      .elasticY(true)
      .renderLabel(true)
      .yAxisLabel('Encounters')
      // @ts-expect-error dc.js yAxisPadding typing mismatch
      .yAxisPadding('10%')
      .dimension(dayOfWeekDimension)
      .group(removeExcludedData(dayOfWeekGroup))
      .margins(VERTICAL_CHART_MARGINS);

    dayOfWeekChart
      .xAxis()
      .ticks(7)
      .tickFormat((t) => 'MTWTFSS'[t - 1]);
    dayOfWeekChart.yAxisMin = () => 0;

    dayOfWeekChart.render();
    // #endregion

    // #region number of interventions
    const numberOfInterventionsDimension = ndx.dimension((d) => {
      if (d.numberOfInterventions > 10) {
        return 10;
      }

      // per Caryn, it can be confusing when everything shifts to the left when documentation is
      // filtered out so we remove the zero column to prevent that confusion
      if (d.numberOfInterventions < 1) {
        return EXCLUDE_NUMBER_VALUE;
      }

      return d.numberOfInterventions;
    });

    const numberOfInterventionsGroup = numberOfInterventionsDimension.group();

    numberOfInterventionsChart
      .width(paddedWidth / 3)
      .height(200)
      .brushOn(false)
      .elasticY(true)
      .x(d3.scaleBand())
      .xUnits(dc.units.ordinal)
      .yAxisLabel('Entries')
      .renderLabel(true)
      // @ts-expect-error dc.js yAxisPadding typing mismatch
      .yAxisPadding('10%')
      .dimension(numberOfInterventionsDimension)
      .margins(VERTICAL_CHART_MARGINS)
      .group(removeExcludedData(numberOfInterventionsGroup));

    numberOfInterventionsChart
      .xAxis()
      .ticks(7)
      .tickFormat((d) => {
        if (d === 10) {
          return '10+';
        }

        return d3.format('d')(d);
      });

    numberOfInterventionsChart.yAxisMin = () => 0;

    numberOfInterventionsChart.render();
    // #endregion

    // #region time spent
    const timeRange = [0, 100];
    const timeBinWidth = 10;

    const timeDimension = ndx.dimension((d) => {
      const { parsedTimeSpent } = d;

      if (parsedTimeSpent <= timeRange[0]) {
        return 0;
      }

      if (parsedTimeSpent >= timeRange[1]) {
        return timeBinWidth * Math.floor((timeRange[1] - timeBinWidth) / timeBinWidth);
      }

      return timeBinWidth * Math.floor(parsedTimeSpent / timeBinWidth);
    });

    const timeGroup = timeDimension.group();

    timeChart
      .width(paddedWidth / 3)
      .height(200)
      .brushOn(false)
      .elasticY(true)
      .yAxisLabel('Entries')
      // @ts-expect-error dc.js yAxisPadding typing mismatch
      .yAxisPadding('10%')
      .renderLabel(true)
      .dimension(timeDimension)
      .margins(VERTICAL_CHART_MARGINS)
      .group(timeGroup)
      .x(d3.scaleLinear().domain(timeRange))
      .xUnits(dc.units.fp.precision(timeBinWidth))
      .round((d: number) => timeBinWidth * Math.floor(d / timeBinWidth));

    timeChart.xAxis().tickFormat((d) => {
      if (d === timeRange[1]) {
        return '100+';
      }

      return d3.format('d')(d);
    });

    timeChart.yAxisMin = () => 0;

    timeChart.render();
    // #endregion

    // #region gad
    const gadDimension = ndx.dimension((d) => d.gadScoreLabel || EXCLUDE_STRING_VALUE);
    const gadGroup = gadDimension.group().reduceCount();

    gadChart
      .dimension(gadDimension)
      .group(removeExcludedData(gadGroup))
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .ordinalColors(colors)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value)
      .ordering((d) => GAD_PHQ_ORDERING[d.key])
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    gadChart.render();
    // #endregion

    // #region moca
    const mocaDimension = ndx.dimension((d) => d.mocaScoreLabel || EXCLUDE_STRING_VALUE);
    const mocaGroup = mocaDimension.group().reduceCount();

    mocaChart
      .dimension(mocaDimension)
      .group(removeExcludedData(mocaGroup))
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .ordinalColors(colors)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value)
      .ordering((d) => MOCA_ORDERING[d.key])
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    mocaChart.render();
    // #endregion

    // #region phq
    const phqDimension = ndx.dimension((d) => d.phqScoreLabel || EXCLUDE_STRING_VALUE);
    const phqGroup = phqDimension.group().reduceCount();

    phqChart
      .dimension(phqDimension)
      .group(removeExcludedData(phqGroup))
      .width(paddedWidth / 4)
      .ordinalColors(colors)
      .height(200)
      .elasticX(true)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value)
      .ordering((d) => GAD_PHQ_ORDERING[d.key])
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    phqChart.render();
    // #endregion

    // #region by age
    const ageDimension = ndx.dimension((d) => {
      if (d.encounterType === 'patient') {
        return isString(d.ageBucket) ? d.ageBucket : 'Unknown';
      }

      return EXCLUDE_STRING_VALUE;
    });
    const ageGroup = uniqueMrn(ageDimension.group());

    ageBucketChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .dimension(ageDimension)
      .group(removeExcludedData(ageGroup))
      .ordinalColors(colors)
      .valueAccessor((d) => d.value.exceptionCount)
      .ordering((d) => -d.value.exceptionCount)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value.exceptionCount)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    ageBucketChart.render();
    // #endregion

    // #region by diagnosis
    const diagnosisDimension = ndx.dimension((d) => d.diagnosisType || EXCLUDE_STRING_VALUE);
    const diagnosisGroup = uniqueMrn(diagnosisDimension.group());

    diagnosisChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .dimension(diagnosisDimension)
      .group(removeExcludedData(diagnosisGroup))
      .ordinalColors(colors)
      .valueAccessor((d) => d.value.exceptionCount)
      .ordering((d) => -d.value.exceptionCount)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value.exceptionCount)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    diagnosisChart.render();
    // #endregion

    // #region by stage
    const stageDimension = ndx.dimension((d) => {
      if (d.encounterType === 'patient') {
        return d.diagnosisStage || 'N/A';
      }

      return EXCLUDE_STRING_VALUE;
    });
    const stageGroup = uniqueMrn(stageDimension.group());

    stageChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .dimension(stageDimension)
      .group(removeExcludedData(stageGroup))
      .ordinalColors(colors)
      .valueAccessor((d) => d.value.exceptionCount)
      .ordering((d) => -d.value.exceptionCount)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value.exceptionCount)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    stageChart.render();
    // #endregion

    // #region by transplant
    const transplantDimension = ndx.dimension((d) => {
      if (isBoolean(d.transplant)) {
        return d.transplant ? 'Transplant patient' : 'Non-transplant patient';
      }

      return EXCLUDE_STRING_VALUE;
    });
    const transplantGroup = uniqueMrn(transplantDimension.group());

    transplantChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .dimension(transplantDimension)
      .group(removeExcludedData(transplantGroup))
      .ordinalColors(colors)
      .valueAccessor((d) => d.value.exceptionCount)
      .ordering((d) => -d.value.exceptionCount)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value.exceptionCount)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    transplantChart.render();
    // #endregion

    // #region by encounter type
    const encounterTypeDimension = ndx.dimension((d) => d.formattedEncounterType);
    const encounterTypeGroup = encounterTypeDimension.group().reduceCount();

    encounterTypeChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .dimension(encounterTypeDimension)
      .group(encounterTypeGroup)
      .ordinalColors(colors)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    encounterTypeChart.render();
    // #endregion

    // #region by assessment tool
    const testDimension = ndx.dimension((d) => d.tests, true);
    const testGroup = testDimension.group();

    testChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(testDimension)
      .group(testGroup)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS);

    testChart.render();
    // #endregion

    // #region by limited-english proficiency
    const limitedEnglishProficiencyDimension = ndx.dimension((d) => {
      if (isBoolean(d.limitedEnglishProficiency)) {
        return d.limitedEnglishProficiency ? 'LEP' : 'Non-LEP';
      }

      return EXCLUDE_STRING_VALUE;
    });
    const limitedEnglishProficiencyGroup = uniqueMrn(limitedEnglishProficiencyDimension.group());

    limitedEnglishProficiencyChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(limitedEnglishProficiencyDimension)
      .group(removeExcludedData(limitedEnglishProficiencyGroup))
      .valueAccessor((d) => d.value.exceptionCount)
      .ordering((d) => -d.value.exceptionCount)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value.exceptionCount)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    limitedEnglishProficiencyChart.render();
    // #endregion

    // #region by other category
    const otherCategoryDimension = ndx.dimension((d) =>
      d.activity ? OTHER_FIELD_MAPPING[d.activity] : EXCLUDE_STRING_VALUE,
    );

    const otherCategoryGroup = otherCategoryDimension.group();
    const otherCategoryTimeGroup = otherCategoryDimension
      .group()
      .reduceSum((d) => d.timeSpentHours);

    otherCategoryChart
      .width(paddedWidth / 4)
      .height(200)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(otherCategoryDimension)
      .group(removeExcludedData(otherCategoryGroup))
      .ordinalColors(colors)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(5);

    otherCategoryChart.render();

    const formatTitle = d3.format('d');

    otherCategoryTimeChart
      .width(paddedWidth / 4)
      .height(200)
      // causes super weird issue
      // .elasticX(true)
      .ordinalColors(colors)
      .dimension(otherCategoryDimension)
      .group(removeExcludedData(otherCategoryTimeGroup))
      .ordinalColors(colors)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 4 - TITLE_PADDING)
      .title((d) => formatTitle(d.value))
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(5);

    otherCategoryTimeChart.render();
    // #endregion

    // #region by social worker
    const userDimension = ndx.dimension((d) => {
      if (audience === ReportAudience.INDIVIDUAL || forceIndividualView) {
        if (username === d.username.toLowerCase()) {
          return usernameToName(d.username);
        }

        return 'Everyone else';
      }

      return usernameToName(d.username);
    });
    const userGroup = userDimension.group().reduceCount();

    userChart
      .width(paddedWidth / 3)
      .height(1200)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(userDimension)
      .group(userGroup)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 3 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS)
      .xAxis()
      .ticks(4);

    userChart.render();
    // #endregion

    // #region by doctor
    const doctorDimension = ndx.dimension((d) => d.doctorPrimary);
    const doctorGroup = uniqueMrn(doctorDimension.group());

    doctorChart
      .width(paddedWidth / 2)
      .height(1800)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(doctorDimension)
      .valueAccessor((d) => d.value.exceptionCount)
      .ordering((d) => -d.value.exceptionCount)
      .group(removeExcludedData(doctorGroup))
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 2 - TITLE_PADDING)
      .title((d) => d.value.exceptionCount)
      .margins(HORIZONTAL_CHART_MARGINS);

    doctorChart.render();
    // #endregion

    // #region by intervention techniques
    const interventionTechniquesDimension = ndx.dimension(
      (d) =>
        d.interventions.map((intervention) =>
          MENTAL_HEALTH_INTERVENTION_SET.has(intervention) ? intervention : EXCLUDE_STRING_VALUE,
        ),
      true,
    );
    const interventionTechniquesGroup = interventionTechniquesDimension.group();

    interventionTechniquesChart
      .width(paddedWidth / 2)
      .height(300)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(interventionTechniquesDimension)
      .group(removeExcludedData(interventionTechniquesGroup))
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 2 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS);

    interventionTechniquesChart.onClick = () => {};

    interventionTechniquesChart.render();
    // #endregion

    // #region by intervention
    const HIDDEN_INTERVENTIONS = ['Documentation', 'Care Coordination'];

    const interventionDimension = ndx.dimension((d) => {
      const interventions = d.interventions.map((intervention) =>
        MENTAL_HEALTH_INTERVENTION_SET.has(intervention)
          ? 'Intervention techniques'
          : intervention,
      );

      if (hideDocumentationAndCareCoordination) {
        return interventions.filter(
          (intervention) => !HIDDEN_INTERVENTIONS.includes(intervention),
        );
      }

      return interventions;
    }, true);
    const interventionGroup = interventionDimension.group();

    interventionChart
      .width(paddedWidth / 2)
      .height(1477)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(interventionDimension)
      .group(interventionGroup)
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 2 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS);

    interventionChart.render();
    // #endregion

    // #region by location
    const locationDimension = ndx.dimension((d) =>
      d.location ? d.location : EXCLUDE_STRING_VALUE,
    );
    const locationGroup = locationDimension.group().reduceCount();

    locationChart
      .width(paddedWidth / 3)
      .height(300)
      .elasticX(true)
      .ordinalColors(colors)
      .dimension(locationDimension)
      .group(removeExcludedData(locationGroup))
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 3 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS);

    locationChart.render();
    // #endregion

    // #region by clinic
    const clinicDimension = ndx.dimension((d) => d.clinic || EXCLUDE_STRING_VALUE);
    const clinicGroup = clinicDimension.group().reduceCount();

    clinicChart
      .width(paddedWidth / 3)
      .height(600)
      .elasticX(true)
      .dimension(clinicDimension)
      .ordinalColors(colors)
      .group(removeExcludedData(clinicGroup))
      .renderTitleLabel(true)
      .titleLabelOffsetX(paddedWidth / 3 - TITLE_PADDING)
      .title((d) => d.value)
      .margins(HORIZONTAL_CHART_MARGINS);

    clinicChart.render();
    // #endregion

    log.debug('end renderCharts()');
  }

  buildClinicChart = (vg: VgApi) => {
    const selection = vg.Selection.crossfilter();

    return vg.plot(
      vg.barX(vg.from(chartView('clinic'), { filterBy: selection }), {
        x: vg.count(),
        y: 'clinic',
        fill: '#6baed6',
        sort: { y: '-x' },
      }),
      vg.toggleY({ as: selection }),
      vg.width((this.state.windowWidth - 100) / 3),
      vg.height(600),
      vg.marginLeft(220),
      vg.yLabel(null),
    );
  };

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

    return (
      <div className={hideSocialWorkers ? 'hide-social-workers' : ''}>
        {/*
        <Modal open={!!this.state.screenshotData}>
          <Modal.Header>Screenshot</Modal.Header>

          <Modal.Content>
            <Container textAlign="center">
              <img alt="Screenshot" className="screenshot" src={this.state.screenshotData} />
            </Container>
          </Modal.Content>

          <Modal.Actions>
            <Button
              onClick={() => this.setState({ screenshotData: null })}
              positive
              content="Close"
            />
          </Modal.Actions>
        </Modal>
        */}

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

          {/*
          <Button
            onClick={async () => {
              const images = [];
              const height = document.scrollingElement.scrollHeight;
              const widthWithoutScrollbars = document.body.scrollWidth;

              for (let y = 0; y < height; y += window.innerHeight) {
                window.scrollTo(0, y);

                await sleep(250);

                // were we able to scroll the full amount?
                const difference = y - window.scrollY;

                if (difference > 0) {
                  images.push(await screenshot(difference));
                } else {
                  images.push(await screenshot());
                }
              }

              window.scrollTo(0, 0);

              this.setState({ loading: true });

              const pngs = images.map(image => typedArrayToBuffer(image.toPNG()));
              const merged = await mergeImg(pngs, { direction: true });

              merged.crop(0, 0, widthWithoutScrollbars * 2, merged.bitmap.height);

              merged.getBase64('image/png', (err, screenshotData) => {
                this.setState({ loading: false, screenshotData });
              });
            }}
          >
            Screenshot
          </Button>
          */}
        </div>

        <Statistic.Group widths="5">
          <Statistic>
            <Statistic.Value>
              <span id="total-encounters" />
            </Statistic.Value>

            <Statistic.Label>Total encounters</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>
              <span id="average-minutes-per-entry" />
            </Statistic.Value>

            <Statistic.Label>Average minutes/entry</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>
              <span id="average-encounters" />
            </Statistic.Value>

            <Statistic.Label>Average encounters/patient</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>
              <span id="average-time" />
            </Statistic.Value>

            <Statistic.Label>Average minutes/patient</Statistic.Label>
          </Statistic>

          <Statistic>
            <Statistic.Value>
              <span id="unique-patients" />
            </Statistic.Value>

            <Statistic.Label>Unique Patients (MRNs)</Statistic.Label>
          </Statistic>
        </Statistic.Group>

        <br />

        <button className="button-link reset" onClick={this.handleReset} type="button">
          Reset filters
        </button>

        <br />

        <div id="encounter-date-chart">
          <strong>Encounters by Month</strong>
          <span className="chart-hover-readout" id="encounter-date-readout" />
          <div className="clear" />
        </div>

        <div id="weekday-chart">
          <strong>Encounters by Weekday</strong>
          <div className="clear" />
        </div>

        <div id="number-of-interventions-chart">
          <strong>Number of Interventions per Entry</strong>
          <div className="clear" />
        </div>

        <div id="time-chart">
          <strong>Time Spent per Entry</strong>
          <div className="clear" />
        </div>

        <div>
          <div id="location-chart">
            <strong>Encounters per Location</strong>
            <div className="clear" />
          </div>

          <div id="clinic-chart">
            <strong>Encounters per Clinic</strong>
            <div className="clear" />
          </div>

          {this.state.mosaicVersion && (
            <div className="mosaic-chart" id="mosaic-clinic-chart">
              <strong>Encounters per Clinic (Mosaic)</strong>
              <MosaicPlot build={this.buildClinicChart} key={this.state.mosaicVersion} />
            </div>
          )}

          <div id="user-chart">
            <strong>
              Encounters per Social Worker &nbsp;&nbsp;&nbsp;
              <Checkbox label="Hide" onChange={this.handleHideSocialWorkersChange} />
            </strong>
            <div className="clear" />
          </div>

          <div className="clear" />
        </div>

        <div id="test-chart">
          <strong>Tests Given</strong>
          <div className="clear" />
        </div>

        <div id="phq-chart">
          <strong>PHQ Scores</strong>
          <div className="clear" />
        </div>

        <div id="gad-chart">
          <strong>GAD Scores</strong>
          <div className="clear" />
        </div>

        <div id="moca-chart">
          <strong>MOCA Scores</strong>
          <div className="clear" />
        </div>

        <div id="age-chart">
          <strong>Age (unique MRNs)</strong>
          <div className="clear" />
        </div>

        <div id="diagnosis-chart">
          <strong>Diagnosis Type (unique MRNs)</strong>
          <div className="clear" />
        </div>

        <div id="stage-chart">
          <strong>Stage (unique MRNs)</strong>
          <div className="clear" />
        </div>

        <div id="transplant-chart">
          <strong>Transplant patients (unique MRNs)</strong>
          <div className="clear" />
        </div>

        <div id="encounter-type-chart">
          <strong>Encounters per Type</strong>
          <div className="clear" />
        </div>

        <div id="limited-english-proficiency-chart">
          <strong>English Proficiency (unique MRNs)</strong>
          <div className="clear" />
        </div>

        <div id="other-category-chart">
          <strong>Other category (entries)</strong>
          <div className="clear" />
        </div>

        <div id="other-category-time-chart">
          <strong>Other category (hours)</strong>
          <div className="clear" />
        </div>

        <div className="clear" />

        <div id="doctor-chart">
          <strong>Primary Provider (unique MRNs)</strong>
          <div className="clear" />
        </div>

        <div id="intervention-techniques-chart">
          <strong>
            Intervention techniques (entries): <span id="total-intervention-techniques" />
          </strong>
          <div className="clear" />
        </div>

        <div id="intervention-chart">
          <strong>Intervention (entries)</strong>
          <div className="clear" />
        </div>
      </div>
    );
  }
}
