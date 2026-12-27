import { useEffect, useRef, useState } from 'react';
import { fitStage } from '../utils/stageFit';

/** Measures the container and keeps the stage fitted to it. */
export function useStage(worldW, worldH) {
  const shellRef = useRef(null);
  const [stage, setStage] = useState(null);

  useEffect(() => {
    const el = shellRef.current;
    if (!el) return undefined;
    const fit = () => {
      const next = fitStage({ availW: el.clientWidth, availH: el.clientHeight, worldW, worldH });
      if (!next) return;
      setStage((prev) =>
        prev && prev.width === next.width && prev.height === next.height && prev.stageH === next.stageH ? prev : next
      );
    };
    fit();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', fit);
      return () => window.removeEventListener('resize', fit);
    }
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [worldW, worldH]);

  return { shellRef, stage };
}
