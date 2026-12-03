/**
 * vgplot chart builders for the interactive report, styled after the dc.js charts they replace.
 */
import { afterFirstDraw, interactorFor, startFiltered, type VgApi } from './MosaicPlot';
import { chartView, ENCOUNTER_COLUMNS, patientView } from './encounter-table';
import { clauseList, type MosaicClient, Selection } from '@uwdata/mosaic-core';
import { format, ticks as niceTicks } from 'd3';
import { monthTicks, showValueLabels } from './month-axis';

export const BAR_COLOR = '#6baed6';
export const UNSELECTED_COLOR = '#ccc';

const FONT = { fontSize: '13px', fontFamily: 'inherit' };

export type Column = keyof typeof ENCOUNTER_COLUMNS;

/** Height of one bar in a row chart, including the gap below it. */
export const ROW_HEIGHT = 28;
/** Height of a row chart's x axis and its margins. */
export const ROW_CHART_AXIS_HEIGHT = 30;

/**
 * A Plot tick interval for count axes: about `count` ticks, minus any fractional ones, so a
 * chart whose longest bar is 2 ticks 0, 1, 2 rather than 0, 0.2, 0.4, ...
 */
export function wholeNumberTicks(count: number) {
  return {
    floor: (value: number) => value,
    offset: (value: number) => value,
    range: (min: number, max: number) => niceTicks(min, max, count).filter(Number.isInteger),
  };
}

/** Labels for wholeNumberTicks; Plot formats interval ticks as 1.0, 2.0 without it. */
const formatWholeNumber = format(',');

/** Room above a column chart for half of the top tick label; the y inset holds the value labels. */
const COLUMN_CHART_MARGIN_TOP = 8;

/** Row chart height for `rows` bars, so every chart's bars are the same thickness. */
export function rowChartHeight(rows: number) {
  return Math.max(rows, 1) * ROW_HEIGHT + ROW_CHART_AXIS_HEIGHT;
}

type PlotInstance = {
  getAttribute(name: string): unknown;
  setAttribute(name: string, value: unknown): boolean;
  update(): void;
  marks: { data?: { numRows: number; columns?: Record<string, unknown[]> } }[];
};

/**
 * After each redraw, shows the categories that have bars, in `order`, and sizes the chart to
 * them: an empty category leaves no blank slot, and filtering a 90-provider chart down to a few
 * providers shrinks it rather than drawing a few huge bars. `field` is the query result column
 * holding the categories.
 */
function fitOrderedRows(element: Element, field: string, order: string[]) {
  const plot = (element as Element & { value: PlotInstance }).value;
  let shown = '';

  new MutationObserver(() => {
    const present = new Set(plot.marks[0]?.data?.columns?.[field] ?? []);
    const domain = order.filter((category) => present.has(category));
    const key = JSON.stringify(domain);

    if (domain.length > 0 && key !== shown) {
      shown = key;
      plot.setAttribute('yDomain', domain);
      plot.setAttribute('height', rowChartHeight(domain.length));
      plot.update();
    }
  }).observe(element, { childList: true });
}

/**
 * Swaps a row chart with no bars for a one-line "No encounters in this range" (styled by
 * .mosaic-empty), rather than leaving its full height blank.
 */
function collapseWhenEmpty(element: Element) {
  const host = element as HTMLElement & { value: PlotInstance };
  const plot = host.value;

  new MutationObserver(() => {
    const empty = plot.marks[0]?.data?.numRows === 0;
    host.classList.toggle('mosaic-empty', empty);
    // keeps the chart's column width once its svg is hidden, so the charts beside it stay put
    host.style.width = empty ? `${plot.getAttribute('width')}px` : '';
  }).observe(host, { childList: true });
}

/**
 * x = 0, written as an aggregate so a text mark groups by category like the bars beside it.
 * A plain 0 has no aggregate, so Mosaic would query one row per encounter and stack hundreds
 * of copies of each label.
 */
function barStart(vg: VgApi) {
  return vg.sql`min(0)`;
}

/** What a bar's length counts. */
export type Measure = 'encounters' | 'patients' | 'hours';

function measure(vg: VgApi, what: Measure) {
  switch (what) {
    case 'patients':
      return vg.count('mrn').distinct();
    case 'hours':
      // tenths, so a few short encounters don't round to an empty bar
      return vg.sql`round(sum(hours), 1)`;
    default:
      return vg.count();
  }
}

/**
 * Filters shared by every chart. Each chart writes its clicks to its own selection, which grays
 * its unclicked bars; `crossfilter` combines them and filters every chart but the one clicked.
 */
export class ReportFilters {
  readonly crossfilter: Selection;

  private readonly charts = new Map<string, Selection>();

  constructor(chartKeys: string[]) {
    for (const key of chartKeys) {
      this.charts.set(key, Selection.intersect());
    }

    this.crossfilter = Selection.intersect({ cross: true, include: [...this.charts.values()] });
  }

  chart(key: string): Selection {
    const selection = this.charts.get(key);

    if (!selection) {
      throw new Error(`no filter registered for chart "${key}"`);
    }

    return selection;
  }
}

/** A chart's rows: its view, narrowed to encounters with a patient when counting patients. */
function rowsOf(vg: VgApi, view: string, filters: ReportFilters, what: Measure | undefined) {
  return vg.from(what === 'patients' ? patientView(view) : view, {
    filterBy: filters.crossfilter,
  });
}

function source(vg: VgApi, column: Column, filters: ReportFilters, what: Measure | undefined) {
  return rowsOf(vg, chartView(column), filters, what);
}

export interface RowChartOptions {
  key: string;
  column: Column;
  filters: ReportFilters;
  width: number;
  height: number;
  measure?: Measure;
  /** Top-to-bottom order of the categories; those with no bars are left out. */
  order: string[];
  /** Table or view to draw from; the column's chart view when omitted. */
  view?: string;
  /** A category whose bar starts out clicked, filtering the other charts to it. */
  selected?: string;
}

/**
 * Horizontal bars with the category name inside the bar and its value to the left, matching
 * the dc.js row chart. Clicking a bar filters the other charts; shift-click selects several.
 */
export function rowChart(vg: VgApi, options: RowChartOptions): Element {
  if (ENCOUNTER_COLUMNS[options.column].endsWith('[]')) {
    return listRowChart(vg, options);
  }

  const { key, column, filters, width, height, order } = options;
  const value = () => measure(vg, options.measure ?? 'encounters');
  const selection = filters.chart(key);
  const from = () => rowsOf(vg, options.view ?? chartView(column), filters, options.measure);

  const element = vg.plot(
    vg.barX(from(), {
      x: value(),
      y: column,
      fill: BAR_COLOR,
      insetTop: 1,
      insetBottom: 1,
    }),
    vg.toggleY({ as: selection }),
    vg.text(from(), {
      x: barStart(vg),
      y: column,
      text: column,
      textAnchor: 'start',
      dx: 8,
      fill: 'black',
    }),
    vg.text(from(), {
      x: barStart(vg),
      y: column,
      text: value(),
      textAnchor: 'end',
      dx: -8,
      fill: 'black',
    }),
    vg.yDomain(order),
    vg.width(width),
    vg.height(height),
    vg.marginLeft(48),
    vg.marginRight(20),
    vg.marginTop(4),
    vg.yAxis(null),
    vg.xGrid(true),
    vg.xLabel(null),
    vg.xTicks(wholeNumberTicks(4)),
    vg.xTickFormat(formatWholeNumber),
    vg.style(FONT),
  );

  // a y channel that names a field keeps that field's name in the query result
  fitOrderedRows(element, column, order);
  collapseWhenEmpty(element);
  grayUntoggled(element, column, selection);

  if (options.selected !== undefined) {
    startFiltered(element, selection, [[options.selected]]);
  }

  return element;
}

type PlotElement = HTMLElement & {
  value: {
    markSet: Set<MosaicClient>;
    marks: { data?: { columns: Record<string, unknown[]> } }[];
  };
};

/**
 * Row chart over a list column, counting each value in an encounter's list once.
 *
 * vgplot's `unnest` source option generates `SELECT UNNEST(col) AS col ... GROUP BY col`, and
 * DuckDB binds that GROUP BY to the list column rather than the alias, splitting each value
 * across one bar per distinct list. An `unnest(col)` channel expression is aliased by channel
 * name instead, which groups correctly, but vgplot's toggle can't build a filter from an
 * expression; clicks here publish a list-membership filter on the column themselves.
 * Upstream: https://github.com/uwdata/mosaic/issues/1432
 */
export function listRowChart(vg: VgApi, options: RowChartOptions) {
  const { key, column, filters, width, height, order } = options;
  const value = () => measure(vg, options.measure ?? 'encounters');
  const category = () => vg.sql`unnest(${vg.column(column)})`;
  const from = () => rowsOf(vg, chartView(column), filters, options.measure);
  const selection = filters.chart(key);

  const element = vg.plot(
    vg.barX(from(), {
      x: value(),
      y: category(),
      fill: BAR_COLOR,
      insetTop: 1,
      insetBottom: 1,
    }),
    vg.text(from(), {
      x: barStart(vg),
      y: category(),
      text: category(),
      textAnchor: 'start',
      dx: 8,
      fill: 'black',
    }),
    vg.text(from(), {
      x: barStart(vg),
      y: category(),
      text: value(),
      textAnchor: 'end',
      dx: -8,
      fill: 'black',
    }),
    vg.yDomain(order),
    vg.width(width),
    vg.height(height),
    vg.marginLeft(48),
    vg.marginRight(20),
    vg.marginTop(4),
    vg.yAxis(null),
    vg.xGrid(true),
    vg.xLabel(null),
    vg.xTicks(wholeNumberTicks(4)),
    vg.xTickFormat(formatWholeNumber),
    vg.style(FONT),
  ) as PlotElement;

  // an expression channel is named for the channel in the query result
  fitOrderedRows(element, 'y', order);
  collapseWhenEmpty(element);

  // Identifies this chart's clauses to the selection, which replaces them on each click. Kept
  // per selection, so a rebuilt chart replaces the clause of the chart it replaces.
  const clauseSource = listClauseSources.get(selection) ?? {};
  listClauseSources.set(selection, clauseSource);

  let selected = (selection.clauses.find((clause) => clause.source === clauseSource)?.value ??
    []) as string[];

  const publish = () =>
    selection.update(
      clauseList(column, selected.length ? selected : undefined, {
        source: clauseSource,
        clients: element.value.markSet,
      }),
    );

  // the rebuilt chart's own marks replace the old chart's in the clause, so it isn't filtered by it
  if (selected.length > 0) {
    afterFirstDraw(element, publish);
  }

  const paint = grayUnselected(element, 'y', () => selected);

  element.addEventListener('pointerdown', (event) => {
    const target = event.target as Element;
    const label = target.closest('g[aria-label="bar"]')
      ? barCategory(element, 'y', target)
      : undefined;

    if (label === undefined) {
      selected = [];
    } else if (event.shiftKey || event.metaKey) {
      selected = selected.includes(label)
        ? selected.filter((item) => item !== label)
        : [...selected, label];
    } else {
      selected = selected.length === 1 && selected[0] === label ? [] : [label];
    }

    publish();
    paint();
  });

  return element;
}

/** Each list chart's clause source, by the selection its clicks publish to. */
const listClauseSources = new WeakMap<Selection, object>();

/** The category of a bar, from the query result column `field` its bars were drawn from. */
function barCategory(element: Element, field: string, rect: Element) {
  const index = (rect as Element & { __data__?: number }).__data__;
  const values = (element as PlotElement).value.marks[0]?.data?.columns[field];
  return index === undefined || !values ? undefined : String(values[index]);
}

/**
 * Grays the bars whose category isn't in `selected()` after every redraw and click; returns the
 * painter. vgplot's highlight directive would do this, but it listens to its selection for good,
 * so a chart replaced by a rebuild keeps querying through its disconnected marks and throws.
 */
function grayUnselected(element: Element, field: string, selected: () => unknown[]) {
  const paint = () => {
    const chosen = selected().map(String);

    for (const rect of element.querySelectorAll('g[aria-label="bar"] rect')) {
      const category = barCategory(element, field, rect);
      const dimmed = chosen.length > 0 && category !== undefined && !chosen.includes(category);
      rect.setAttribute('fill', dimmed ? UNSELECTED_COLOR : BAR_COLOR);
    }
  };

  // Plot redraws its SVG on every update
  new MutationObserver(paint).observe(element, { childList: true, subtree: true });
  // bubbles up from the svg, where a toggle has already taken the click
  element.addEventListener('pointerdown', paint);

  return paint;
}

/** Grays the bars a toggle on `selection` hasn't selected. */
function grayUntoggled(element: Element, field: string, selection: Selection) {
  const toggle = interactorFor(element, selection);
  grayUnselected(element, field, () =>
    ((toggle.value ?? []) as unknown[][]).map((point) => point[0]),
  );
}

export interface ColumnChartOptions {
  key: string;
  column: Column;
  filters: ReportFilters;
  width: number;
  height: number;
  /** Every category, in axis order, so empty ones keep their slot. */
  domain: (string | number)[];
  tickFormat: (value: string | number) => string;
  measure?: Measure;
}

/** Vertical bars over a fixed set of categories, with the value above each bar. */
export function columnChart(vg: VgApi, options: ColumnChartOptions) {
  const { key, column, filters, width, height, domain, tickFormat } = options;
  const value = () => measure(vg, options.measure ?? 'encounters');
  const selection = filters.chart(key);

  const element = vg.plot(
    vg.barY(source(vg, column, filters, options.measure), {
      x: column,
      y: value(),
      fill: BAR_COLOR,
      insetLeft: 1,
      insetRight: 1,
    }),
    vg.toggleX({ as: selection }),
    vg.text(source(vg, column, filters, options.measure), {
      x: column,
      y: value(),
      text: value(),
      dy: -8,
      fill: 'black',
    }),
    vg.xDomain(domain),
    vg.xTickFormat(tickFormat),
    vg.xLabel(null),
    // the chart title says what the bars count
    vg.yLabel(null),
    vg.yGrid(true),
    vg.yTicks(wholeNumberTicks(5)),
    vg.yTickFormat(formatWholeNumber),
    vg.yNice(true),
    vg.yInsetTop(14),
    vg.width(width),
    vg.height(height),
    vg.marginTop(COLUMN_CHART_MARGIN_TOP),
    vg.marginLeft(48),
    vg.style(FONT),
  );

  grayUntoggled(element, column, selection);

  return element;
}

/** First day of a 'yyyy-MM' month, as UTC midnight to match DuckDB DATE values. */
export function monthStart(key: string): Date {
  const [year, month] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, 1));
}

/** The 'yyyy-MM' key of a UTC date. */
export function monthKeyOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface MonthChartOptions {
  key: string;
  filters: ReportFilters;
  width: number;
  height: number;
  /** Every month in the report's range, from monthRange(). */
  months: string[];
  marginLeft: number;
  marginRight: number;
  measure?: Measure;
}

/**
 * Bars per month on a time axis. Every month in range keeps its slot, so the axis stays put
 * while other charts filter. Dragging across the chart filters the other charts to that range.
 */
export function monthChart(vg: VgApi, options: MonthChartOptions) {
  const { key, filters, width, height, months, marginLeft, marginRight } = options;
  const value = () => measure(vg, options.measure ?? 'encounters');
  const selection = filters.chart(key);
  const bandWidth = (width - marginLeft - marginRight) / Math.max(months.length, 1);
  const ticks = monthTicks(months, bandWidth);
  const labels = new Map(ticks.map((tick) => [tick.key, tick.label]));
  const first = months[0];
  const end = new Date(monthStart(months[months.length - 1]));
  end.setUTCMonth(end.getUTCMonth() + 1);

  // Ticks sit mid-month, under the middle of each bar
  const tickDate = (monthKey: string) => {
    const start = monthStart(monthKey);
    return new Date(start.getTime() + 14 * 24 * 60 * 60 * 1000);
  };

  const marks = [
    vg.rectY(source(vg, 'month', filters, options.measure), {
      x: vg.bin('encounter_date', { interval: 'month' }),
      y: value(),
      fill: BAR_COLOR,
      insetLeft: 1,
      insetRight: 1,
    }),
    // The brush rectangle shows the selected range. A highlight would add the date condition
    // to this chart's per-month GROUP BY query, where encounter_date isn't grouped.
    vg.intervalX({ as: selection, field: 'encounter_date' }),
  ];

  if (showValueLabels(bandWidth)) {
    marks.push(
      vg.text(source(vg, 'month', filters, options.measure), {
        x: vg.sql`date_trunc('month', encounter_date) + INTERVAL 14 DAY`,
        y: value(),
        text: value(),
        dy: -8,
        fill: 'black',
      }),
    );
  }

  return vg.plot(
    ...marks,
    vg.xScale('utc'),
    vg.xDomain(first ? [monthStart(first), end] : []),
    vg.xTicks(ticks.map((tick) => tickDate(tick.key))),
    vg.xTickFormat((date: Date) => labels.get(monthKeyOf(date)) ?? ''),
    vg.xLabel(null),
    vg.yLabel(null),
    vg.yGrid(true),
    vg.yTicks(wholeNumberTicks(5)),
    vg.yTickFormat(formatWholeNumber),
    vg.yNice(true),
    vg.yInsetTop(14),
    vg.width(width),
    vg.height(height),
    vg.marginTop(COLUMN_CHART_MARGIN_TOP),
    vg.marginLeft(marginLeft),
    vg.marginRight(marginRight),
    vg.style(FONT),
  );
}
