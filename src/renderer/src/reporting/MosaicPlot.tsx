import { createAPIContext } from '@uwdata/vgplot';
import { reportCoordinator } from './duckdb';
import { useEffect, useRef } from 'react';

export type VgApi = ReturnType<typeof createAPIContext>;

interface MosaicPlotProps {
  /** Builds the vgplot element. Rebuilt whenever this function's identity changes. */
  build: (vg: VgApi) => Element;
}

/** Mounts a vgplot chart, connected to the report's coordinator. */
export function MosaicPlot({ build }: MosaicPlotProps) {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let element: Element | undefined;

    reportCoordinator().then((coordinator) => {
      if (cancelled || !container.current) {
        return;
      }

      element = build(createAPIContext({ coordinator }));
      container.current.replaceChildren(element);
    });

    return () => {
      cancelled = true;
      element?.remove();
    };
  }, [build]);

  return <div ref={container} />;
}
