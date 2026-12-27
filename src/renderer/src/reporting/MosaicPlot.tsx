import { createAPIContext } from '@uwdata/vgplot';
import { reportCoordinator } from './duckdb';
import { useEffect, useRef } from 'react';
import type { Coordinator, MosaicClient } from '@uwdata/mosaic-core';

export type VgApi = ReturnType<typeof createAPIContext>;

/** A vgplot brush or toggle: its current value, and the selection clause it publishes. */
interface Interactor {
  value?: unknown;
  selection: { update(clause: unknown): void };
  clause(value: unknown): unknown;
}

type PlotElement = Element & {
  value?: { marks: MosaicClient[]; interactors?: Interactor[] };
  [INITIAL_FILTERS]?: (() => void)[];
  [HANDOFFS]?: (() => void)[];
};

const INITIAL_FILTERS = Symbol('initial filters');
const HANDOFFS = Symbol('hand-offs');

/**
 * Registers a rebuilt chart's take-over of the filter of the chart it replaces. It runs once the
 * rebuilt chart has drawn, and must make the chart redraw: only then is the chart shown.
 */
export function takeOverFilter(element: Element, handoff: () => void) {
  const plot = element as PlotElement;
  plot[HANDOFFS] = [...(plot[HANDOFFS] ?? []), handoff];
}

/**
 * Publishes a chart's starting filter once the chart has drawn: publishing while its marks are
 * still initializing freezes every chart. A rebuilt chart whose brushes and toggles inherit
 * filters from the chart it replaces publishes those instead.
 */
function afterFirstDraw(element: Element, publish: () => void) {
  const plot = element as PlotElement;
  plot[INITIAL_FILTERS] = [...(plot[INITIAL_FILTERS] ?? []), publish];
}

/** A built chart's brush or toggle that publishes to `selection`. */
export function interactorFor(element: Element, selection: unknown): Interactor {
  const interactor = (element as PlotElement).value?.interactors?.find(
    (each) => each.selection === selection,
  );

  if (!interactor) {
    throw new Error('the chart has no brush or toggle for this selection');
  }

  return interactor;
}

/** Starts a chart with the brush or toggle that publishes to `selection` set to `value`. */
export function startFiltered(element: Element, selection: unknown, value: unknown) {
  const interactor = interactorFor(element, selection);

  // the chart draws the value at once
  interactor.value = value;
  afterFirstDraw(element, () => interactor.selection.update(interactor.clause(value)));
}

/**
 * Gives each of the old chart's brushes and toggles' values to its counterpart in the rebuilt
 * chart, so the rebuilt chart draws them. Only when both publish to the same selection: a
 * rebuild that replaced the filters (reset, resize) starts unfiltered.
 *
 * Returns the hand-offs of the filters themselves, to run once the rebuilt chart has drawn:
 * publishing while its marks are still initializing leaves the selection's update queue
 * waiting forever, which freezes every chart.
 */
function carryFilters(from: Element, to: Element): (() => void)[] {
  const old = (from as PlotElement).value?.interactors ?? [];
  const rebuilt = (to as PlotElement).value?.interactors ?? [];

  return old.flatMap((interactor, i) => {
    const next = rebuilt[i];
    if (!next || next.constructor !== interactor.constructor) return [];
    if (next.selection !== interactor.selection || interactor.value == null) return [];

    next.value = interactor.value;
    return [
      () => {
        next.selection.update(next.clause(next.value));
        interactor.selection.update(interactor.clause(null));
      },
    ];
  });
}

interface MosaicPlotProps {
  /** Builds the vgplot element. */
  build: (vg: VgApi) => Element;
  /** Rebuilds the chart in place when this changes. */
  version: string;
}

/** Stops the coordinator from querying for a chart that is leaving the page. */
function retire(coordinator: Coordinator, element: Element) {
  for (const mark of (element as PlotElement).value?.marks ?? []) {
    coordinator.disconnect(mark);
  }

  element.remove();
}

/**
 * Mounts a vgplot chart, connected to the report's coordinator. A rebuilt chart replaces the
 * old one only once it has drawn, so the page keeps its layout instead of collapsing and
 * reflowing while the new chart queries.
 */
export function MosaicPlot({ build, version }: MosaicPlotProps) {
  const container = useRef<HTMLDivElement>(null);
  const buildRef = useRef(build);
  buildRef.current = build;

  useEffect(() => {
    let cancelled = false;

    reportCoordinator().then((coordinator) => {
      const host = container.current;

      if (cancelled || !host) {
        return;
      }

      const previous = [...host.children];
      const element = buildRef.current(createAPIContext({ coordinator }));

      // before the new chart first draws, which is when its brush reads its value
      const handoffs = [
        ...previous.flatMap((old) => carryFilters(old, element)),
        ...((element as PlotElement)[HANDOFFS] ?? []),
      ];
      // a chart's own filter doesn't filter it, so publishing one doesn't redraw it
      const initialFilters =
        handoffs.length > 0 ? [] : ((element as PlotElement)[INITIAL_FILTERS] ?? []);

      if (previous.length > 0) {
        element.classList.add('mosaic-plot-pending');
      }
      host.append(element);

      const swap = () => {
        previous.forEach((old) => retire(coordinator, old));
        element.classList.remove('mosaic-plot-pending');
      };

      // Until the hand-off, the old chart's filters also filter the new chart. Handing them
      // over makes it redraw unfiltered by its own filters, and it's shown after that redraw.
      const drawn = () => {
        initialFilters.forEach((publish) => publish());

        if (handoffs.length === 0) {
          swap();
          return;
        }

        const redraw = new MutationObserver(() => {
          redraw.disconnect();
          swap();
        });
        redraw.observe(element, { childList: true });
        handoffs.forEach((handoff) => handoff());
      };

      if (element.querySelector('svg')) {
        drawn();
        return;
      }

      const observer = new MutationObserver(() => {
        if (element.querySelector('svg')) {
          observer.disconnect();
          drawn();
        }
      });
      observer.observe(element, { childList: true, subtree: true });
    });

    return () => {
      cancelled = true;
    };
  }, [version]);

  useEffect(
    () => () => {
      const host = container.current;

      if (host) {
        reportCoordinator().then((coordinator) =>
          [...host.children].forEach((element) => retire(coordinator, element)),
        );
      }
    },
    [],
  );

  return <div className="mosaic-plot-host" ref={container} />;
}
