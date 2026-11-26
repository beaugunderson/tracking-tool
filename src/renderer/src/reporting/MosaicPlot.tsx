import { createAPIContext } from '@uwdata/vgplot';
import { reportCoordinator } from './duckdb';
import { useEffect, useRef } from 'react';
import type { Coordinator, MosaicClient } from '@uwdata/mosaic-core';

export type VgApi = ReturnType<typeof createAPIContext>;

type PlotElement = Element & { value?: { marks: MosaicClient[] } };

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

      element.classList.add('mosaic-plot-pending');
      host.append(element);

      const swap = () => {
        previous.forEach((old) => retire(coordinator, old));
        element.classList.remove('mosaic-plot-pending');
      };

      if (element.querySelector('svg')) {
        swap();
        return;
      }

      const observer = new MutationObserver(() => {
        if (element.querySelector('svg')) {
          observer.disconnect();
          swap();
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
