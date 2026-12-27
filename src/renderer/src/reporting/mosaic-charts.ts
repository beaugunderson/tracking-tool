/**
 * vgplot chart builders for the interactive report, styled after the dc.js charts they replace.
 */
import { chartView, ENCOUNTER_COLUMNS, patientView } from './encounter-table';
import {
  clauseList,
  clausePoints,
  type MosaicClient,
  Selection,
  type SelectionClause,
} from '@uwdata/mosaic-core';
import { format, ticks as niceTicks } from 'd3';
import { interactorFor, startFiltered, takeOverFilter, type VgApi } from './MosaicPlot';
import { monthTicks, monthValueLabels } from './month-axis';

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
 * A row chart's categories, longest bar first; `order` (largest first over all the loaded rows)
 * breaks ties, so the same filters always give the same order. Categories `order` lacks are
 * left out. `sizes[i]` is the bar length of `categories[i]`, a BigInt for DuckDB counts.
 */
export function largestBarsFirst(
  categories: unknown[],
  sizes: unknown[],
  order: string[],
): string[] {
  const sizeOf = new Map(categories.map((category, i) => [category, Number(sizes[i])]));

  return order
    .map((category, rank) => ({ category, rank, size: sizeOf.get(category) }))
    .filter(
      (bar): bar is { category: string; rank: number; size: number } => bar.size !== undefined,
    )
    .sort((a, b) => b.size - a.size || a.rank - b.rank)
    .map((bar) => bar.category);
}

/**
 * The categories that have bars: in `order` when `keepOrder` is set, as for ranges that read in
 * sequence, and longest bar first otherwise.
 */
export function barsInOrder(
  categories: unknown[],
  sizes: unknown[],
  order: string[],
  keepOrder: boolean,
): string[] {
  return keepOrder
    ? order.filter((category) => categories.includes(category))
    : largestBarsFirst(categories, sizes, order);
}

/**
 * After each redraw, shows the categories that have bars, longest first unless `keepOrder` is
 * set, and sizes the chart to them: an empty category leaves no blank slot, and filtering a
 * 90-provider chart down to a few providers shrinks it rather than drawing a few huge bars.
 * `field` is the query result column holding the categories; the bar marks' `x` column holds
 * their lengths.
 */
function fitOrderedRows(
  element: Element,
  field: string,
  order: string[],
  keepEmpty: string[],
  keepOrder: boolean,
) {
  const plot = (element as Element & { value: PlotInstance }).value;
  let shown = '';

  new MutationObserver(() => {
    const columns = plot.marks[0]?.data?.columns;
    const withBars = barsInOrder(columns?.[field] ?? [], columns?.x ?? [], order, keepOrder);
    const empty = keepEmpty.filter((each) => !withBars.includes(each));
    const domain = [...withBars, ...empty];
    const marginLeft = rowChartMarginLeft(columns?.x ?? []);
    const key = JSON.stringify([domain, marginLeft, withBars.length > 0]);

    if (domain.length > 0 && key !== shown) {
      shown = key;
      plot.setAttribute('yDomain', domain);
      // with no bars there are no lengths to scale the axis to
      plot.setAttribute('xDomain', withBars.length > 0 ? undefined : [0, 1]);
      plot.setAttribute('height', rowChartHeight(domain.length));
      plot.setAttribute('marginLeft', marginLeft);
      plot.update();
      return;
    }

    labelEmptyRows(element, empty);
  }).observe(element, { childList: true });
}

/**
 * Writes the name and a 0 on rows that have no bar, where the chart's own labels, drawn from the
 * query's rows, have nothing to write.
 */
function labelEmptyRows(element: Element, categories: string[]) {
  const svg = element.querySelector('svg') as
    | (SVGSVGElement & { scale(name: 'x' | 'y'): BandScale | undefined })
    | null;
  const x = svg?.scale('x');
  const y = svg?.scale('y');

  if (!svg || !x || !y) {
    return;
  }

  const start = x.apply(0);
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  group.setAttribute('aria-label', 'empty rows');

  for (const category of categories) {
    const middle = y.apply(category) + y.bandwidth / 2;

    for (const [text, dx, anchor] of [
      [category, 8, 'start'],
      ['0', -8, 'end'],
    ] as const) {
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.textContent = text;
      label.setAttribute('x', String(start + dx));
      label.setAttribute('y', String(middle));
      label.setAttribute('dy', '0.32em');
      label.setAttribute('text-anchor', anchor);
      label.setAttribute('fill', 'black');
      group.append(label);
    }
  }

  svg.append(group);
}

const ROW_CHART_MARGIN_LEFT = 48;
/** About the width of one digit or comma of a 13px label. */
const LABEL_CHARACTER_WIDTH = 8;

/**
 * Room left of a row chart's bars for its widest value label, so 12,345 hours or 390,000
 * encounters isn't cut off; `sizes` are the bar lengths.
 */
export function rowChartMarginLeft(sizes: unknown[]) {
  const widest = Math.max(
    0,
    ...sizes.map((size) => formatWholeNumber(Math.round(Number(size))).length),
  );
  // the label sits 8px left of the bar, and needs a little room at the chart's edge
  return Math.max(ROW_CHART_MARGIN_LEFT, widest * LABEL_CHARACTER_WIDTH + 16);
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

export function measure(vg: VgApi, what: Measure) {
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

/** The number written beside a bar: whole hours, since tenths widen the label past its margin. */
export function valueLabel(vg: VgApi, what: Measure) {
  return what === 'hours' ? vg.sql`round(sum(hours))::INTEGER` : measure(vg, what);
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
  /** Keeps the bars in `order` rather than putting the longest first. */
  keepOrder?: boolean;
  /** Table or view to draw from; the column's chart view when omitted. */
  view?: string;
  /** A category whose bar starts out clicked, filtering the other charts to it. */
  selected?: string;
  /** Categories always shown: with a 0 when they have no bar, after the ones that do. */
  keepEmpty?: string[];
  /** Writes each category's share of all the bars after its name, as "Completed (62%)". */
  percent?: boolean;
}

/**
 * Each category's name followed by its bar's share of every bar, as "Completed (62%)";
 * `sizes[i]` is the bar length of `categories[i]`.
 */
export function percentLabels(categories: unknown[], sizes: unknown[]): Map<string, string> {
  const total = sizes.reduce<number>((sum, size) => sum + Number(size), 0);

  return new Map(
    categories.map((category, i) => [
      String(category),
      `${category} (${total > 0 ? Math.round((100 * Number(sizes[i])) / total) : 0}%)`,
    ]),
  );
}

/**
 * After each redraw, adds each bar's share of every bar to its category label. Mosaic can't
 * query the share itself: it groups by any expression with a window, as a share needs.
 */
function labelPercents(element: Element, field: string) {
  const plot = (element as Element & { value: PlotInstance }).value;

  new MutationObserver(() => {
    const columns = plot.marks[0]?.data?.columns;
    const labels = percentLabels(columns?.[field] ?? [], columns?.x ?? []);

    // the first text mark holds the category names
    for (const text of element.querySelectorAll('g[aria-label="text"] text')) {
      const label = labels.get(text.textContent ?? '');

      if (label) {
        text.textContent = label;
      }
    }
  }).observe(element, { childList: true });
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
  const label = () => valueLabel(vg, options.measure ?? 'encounters');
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
      text: label(),
      textAnchor: 'end',
      dx: -8,
      fill: 'black',
    }),
    vg.yDomain(order),
    vg.width(width),
    vg.height(height),
    vg.marginLeft(ROW_CHART_MARGIN_LEFT),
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
  fitOrderedRows(element, column, order, options.keepEmpty ?? [], options.keepOrder ?? false);
  if (!options.keepEmpty?.length) collapseWhenEmpty(element);
  grayUntoggled(element, column, selection);
  clickRowsAsBars(element, column);

  if (options.percent) {
    labelPercents(element, column);
  }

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
  const label = () => valueLabel(vg, options.measure ?? 'encounters');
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
      text: label(),
      textAnchor: 'end',
      dx: -8,
      fill: 'black',
    }),
    vg.yDomain(order),
    vg.width(width),
    vg.height(height),
    vg.marginLeft(ROW_CHART_MARGIN_LEFT),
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
  fitOrderedRows(element, 'y', order, options.keepEmpty ?? [], options.keepOrder ?? false);
  if (!options.keepEmpty?.length) collapseWhenEmpty(element);

  clickToFilter(element, selection, {
    categoryAt: (event) => {
      const target = event.target as Element;

      if (target.closest(BAR_RECTS)) {
        return barCategory(element, 'y', target);
      }

      const row = rowAt(element, event);

      if (row === undefined) {
        return undefined;
      }

      const hasBar = [...element.querySelectorAll(BAR_RECTS)].some(
        (rect) => barCategory(element, 'y', rect) === row,
      );

      // a row without a bar has nothing to filter to
      return hasBar ? row : null;
    },
    categoryOf: (rect) => barCategory(element, 'y', rect),
    clause: (selected, clauseOptions) => clauseList(column, selected, clauseOptions),
  });

  return element;
}

/** The categories a chart's clicks selected, and the source that marks its clause. */
interface ClickState {
  source: object;
  selected: string[];
}

/**
 * Kept per selection, so a chart rebuilt over the same selection starts with the clicks of the
 * chart it replaces.
 */
const clickStates = new WeakMap<Selection, ClickState>();

interface ClickToFilterOptions {
  /**
   * The category clicked; undefined for a click outside every row, which clears the filter, or
   * null for a click that changes nothing.
   */
  categoryAt: (event: PointerEvent) => string | undefined | null;
  /** The category a drawn bar stands for. */
  categoryOf: (rect: Element) => string | undefined;
  /** The clause that keeps the encounters in the `selected` categories; none when undefined. */
  clause: (
    selected: string[] | undefined,
    options: { source: object; clients: Set<MosaicClient> },
  ) => SelectionClause;
}

/**
 * Clicking a bar filters the other charts to its category and clicking it again clears the
 * filter; shift- or cmd-click adds or removes a category. Unselected bars are grayed.
 */
function clickToFilter(element: PlotElement, selection: Selection, options: ClickToFilterOptions) {
  const state = clickStates.get(selection) ?? { source: {}, selected: [] };
  clickStates.set(selection, state);

  const publish = () =>
    selection.update(
      options.clause(state.selected.length ? state.selected : undefined, {
        source: state.source,
        clients: element.value.markSet,
      }),
    );

  // A rebuilt chart first draws filtered by the old chart's clause. It publishes its own, then
  // clears the old one: Mosaic doesn't redraw a chart for its own clause, but does for the clear.
  if (state.selected.length > 0) {
    takeOverFilter(element, () => {
      const replaced = state.source;
      state.source = {};
      publish();
      selection.update(options.clause(undefined, { source: replaced, clients: new Set() }));
    });
  }

  const paint = grayUnselected(element, options.categoryOf, () => state.selected);

  element.addEventListener('pointerdown', (event) => {
    const category = options.categoryAt(event);
    const { selected } = state;

    if (category === null) {
      return;
    }

    if (category === undefined) {
      state.selected = [];
    } else if (event.shiftKey || event.metaKey) {
      state.selected = selected.includes(category)
        ? selected.filter((item) => item !== category)
        : [...selected, category];
    } else {
      state.selected = selected.length === 1 && selected[0] === category ? [] : [category];
    }

    publish();
    paint();
  });
}

/** A bar or rect mark's rectangles. */
const BAR_RECTS = 'g[aria-label="bar"] rect, g[aria-label="rect"] rect';

type BandScale = {
  domain: unknown[];
  step: number;
  bandwidth: number;
  apply(value: unknown): number;
};

/**
 * The category of the row chart row under the pointer: anywhere across the row, so a short
 * bar's name or the space beside it is as easy to click as the bar.
 */
export function rowAt(element: Element, event: PointerEvent): string | undefined {
  const svg = element.querySelector('svg') as
    | (SVGSVGElement & { scale(name: 'y'): BandScale | undefined })
    | null;
  const y = svg?.scale('y');

  if (!svg || !y) {
    return undefined;
  }

  const pointer = event.clientY - svg.getBoundingClientRect().top;
  // a row is its band plus half the padding above and below it
  const row = y.domain.find((category) => {
    const top = y.apply(category) - (y.step - y.bandwidth) / 2;
    return pointer >= top && pointer < top + y.step;
  });

  return row === undefined ? undefined : String(row);
}

/**
 * Hands a click on a row chart's row, outside its bar, to that bar, where vgplot's toggle
 * listens; a click on a row with no bar does nothing rather than clear the filter.
 */
function clickRowsAsBars(element: Element, field: string) {
  element.addEventListener(
    'pointerdown',
    (event) => {
      const pointer = event as PointerEvent;
      const target = pointer.target as Element;

      if (target.closest(BAR_RECTS)) {
        return;
      }

      const category = rowAt(element, pointer);

      if (category === undefined) {
        return;
      }

      event.stopPropagation();
      const bar = [...element.querySelectorAll(BAR_RECTS)].find(
        (rect) => barCategory(element, field, rect) === category,
      );
      bar?.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          shiftKey: pointer.shiftKey,
          metaKey: pointer.metaKey,
        }),
      );
    },
    // before the svg's toggle sees the click
    { capture: true },
  );
}

/** The value of a bar, from the query result column `field` its bars were drawn from. */
function barValue(element: Element, field: string, rect: Element): unknown {
  const index = (rect as Element & { __data__?: number }).__data__;
  const values = (element as PlotElement).value.marks[0]?.data?.columns[field];
  return index === undefined || !values ? undefined : values[index];
}

/** The category of a bar, from the query result column `field` its bars were drawn from. */
function barCategory(element: Element, field: string, rect: Element) {
  const value = barValue(element, field, rect);
  return value === undefined ? undefined : String(value);
}

/**
 * Grays the bars whose category isn't in `selected()` after every redraw and click; returns the
 * painter. vgplot's highlight directive would do this, but it listens to its selection for good,
 * so a chart replaced by a rebuild keeps querying through its disconnected marks and throws.
 */
function grayUnselected(
  element: Element,
  categoryOf: (rect: Element) => string | undefined,
  selected: () => unknown[],
) {
  const paint = () => {
    const chosen = selected().map(String);

    for (const rect of element.querySelectorAll(BAR_RECTS)) {
      const category = categoryOf(rect);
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
  grayUnselected(
    element,
    (rect) => barCategory(element, field, rect),
    () => ((toggle.value ?? []) as unknown[][]).map((point) => point[0]),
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
      text: valueLabel(vg, options.measure ?? 'encounters'),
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
  /** Not counting the room for the value labels, which the chart adds. */
  height: number;
  /** Every month in the report's range, from monthRange(). */
  months: string[];
  marginLeft: number;
  marginRight: number;
  measure?: Measure;
}

/**
 * Bars per month on a time axis. Every month in range keeps its slot, so the axis stays put
 * while other charts filter. Clicking a month filters the other charts to it.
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

  const valueLabels = monthValueLabels(bandWidth);

  const element = vg.plot(
    vg.rectY(source(vg, 'month', filters, options.measure), {
      x: vg.bin('encounter_date', { interval: 'month' }),
      y: value(),
      fill: BAR_COLOR,
      insetLeft: 1,
      insetRight: 1,
    }),
    vg.text(source(vg, 'month', filters, options.measure), {
      x: vg.sql`date_trunc('month', encounter_date) + INTERVAL 14 DAY`,
      y: value(),
      text: valueLabel(vg, options.measure ?? 'encounters'),
      fill: 'black',
      fontSize: valueLabels.fontSize,
      ...(valueLabels.vertical ? { rotate: -90, textAnchor: 'start', dy: -4 } : { dy: -8 }),
    }),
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
    vg.yInsetTop(valueLabels.height),
    vg.width(width),
    vg.height(height + valueLabels.height),
    vg.marginTop(COLUMN_CHART_MARGIN_TOP),
    vg.marginLeft(marginLeft),
    vg.marginRight(marginRight),
    vg.style(FONT),
  ) as PlotElement;

  clickToFilter(element, selection, {
    // anywhere in a month's column, since a quiet month's bar is too short to hit
    categoryAt: (event) => {
      const month = monthAt(element, event);
      return month !== undefined && months.includes(month) ? month : undefined;
    },
    categoryOf: (rect) => {
      const start = barValue(element, 'x1', rect);
      return start === undefined ? undefined : monthKeyOf(new Date(start as Date | number));
    },
    clause: (selected, clauseOptions) =>
      clausePoints(
        ['month'],
        selected?.map((month) => [month]),
        clauseOptions,
      ),
  });

  return element;
}

/** The 'yyyy-MM' month under the pointer on a month chart's time axis. */
export function monthAt(element: Element, event: PointerEvent): string | undefined {
  const svg = element.querySelector('svg') as
    | (SVGSVGElement & { scale(name: 'x'): { invert(x: number): Date } })
    | null;

  if (!svg) {
    return undefined;
  }

  return monthKeyOf(svg.scale('x').invert(event.clientX - svg.getBoundingClientRect().left));
}
