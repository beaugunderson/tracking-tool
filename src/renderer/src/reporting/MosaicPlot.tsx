import { createAPIContext } from '@uwdata/vgplot';
import { reportCoordinator } from './duckdb';
import { useEffect, useRef } from 'react';

export type VgApi = ReturnType<typeof createAPIContext>;

interface MosaicPlotProps {
  /** Builds the vgplot element once; change the component's `key` to rebuild it. */
  build: (vg: VgApi) => Element;
}

/** Mounts a vgplot chart, connected to the report's coordinator. */
export function MosaicPlot({ build }: MosaicPlotProps) {
  const container = useRef<HTMLDivElement>(null);
  const buildRef = useRef(build);

  useEffect(() => {
    let cancelled = false;
    let element: Element | undefined;

    reportCoordinator().then((coordinator) => {
      if (cancelled || !container.current) {
        return;
      }

      element = buildRef.current(createAPIContext({ coordinator }));
      container.current.replaceChildren(element);
    });

    return () => {
      cancelled = true;
      element?.remove();
    };
  }, []);

  return <div ref={container} />;
}
