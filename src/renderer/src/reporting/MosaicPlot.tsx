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

type PlotElement = Element & { value?: { marks: MosaicClient[]; interactors?: Interactor[] } };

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

      if (previous.length === 0) {
        host.append(element);
        return;
      }

      // before the new chart first draws, which is when its brush reads its value
      const handoffs = previous.flatMap((old) => carryFilters(old, element));

      element.classList.add('mosaic-plot-pending');
      host.append(element);

      const swap = () => {
        previous.forEach((old) => retire(coordinator, old));
        element.classList.remove('mosaic-plot-pending');
      };

      // Until the hand-off, the old chart's filters also filter the new chart. Handing them
      // over makes it redraw unfiltered by its own filters, and it's shown after that redraw.
      const drawn = () => {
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
