import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { SeriesKey } from './heatmap/metrics';

export type Family = 'spark' | 'duckdb';
export const FamilyContext = createContext<Family>('spark');
export function useLabels() {
  const key = useContext(FamilyContext);
  const family = key === 'spark' ? 'Spark' : 'DuckDB';
  const seriesLabels: Record<SeriesKey, string> = {
    create: `${family} OpenIVM · Batch 1`,
    incremental: `${family} OpenIVM · Batch 2`,
    spark: `${family} · Batch 2`,
    batch3: `${family} OpenIVM · Batch 3`,
  };
  return { family, key, seriesLabels, phaseLabels: seriesLabels };
}
