import type { Row, Run } from '../../data';
import { epoch } from '../../data.ts';
import { measurement, timingIndex } from '../../query-metrics.ts';
import type { Measurement } from '../../query-metrics';
import type { Family } from '../labels';
import type { ModelSample, SeriesKey, TrendData, TrendModel } from '../heatmap/metrics';

export interface ModelRow {
  parity_status?: 'passed' | 'failed' | null;
  parity_category?: 'schema' | 'row_count' | 'row_hash' | 'coverage' | 'nondeterministic_tie' | null;
  parity_used_ulp_fallback?: boolean | null;
}
export interface RunRow {
  raw: Run;
  project: string;
  runner_name: string;
  started_at: number;
  commit_sha: string;
  ambiguous: boolean;
  parity_status?: 'passed' | 'failed' | 'error' | 'not_checked';
}
export interface Snapshot extends TrendData {
  runs: RunRow[];
  states: ReadonlyMap<string, Record<SeriesKey, Measurement>>;
}
export const rowSampleKey = (run: RunRow) => run.commit_sha;
export const machineKey = (run: RunRow) => run.ambiguous ? undefined : run.runner_name;
const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;

export function toSnapshot(runs: Run[], batches: Row[], rows: Row[], family: Family, project: string, scale: number, runner = ''): Snapshot {
  const eligible = runs.filter(run => run.workload === project && run.scale_factor === scale);
  const candidates = runner ? eligible.filter(run => run.runner === runner) : eligible;
  const raw = [...new Map(candidates.map(run => [run.commit_sha, run])).values()]
    .sort((a, b) => a.committed_at - b.committed_at || a.commit_sha.localeCompare(b.commit_sha));
  const modelsIndex = timingIndex(rows, runs, 'model'), batchesIndex = timingIndex(batches, runs, 'batch');
  const phases: Record<SeriesKey, [string, number]> = {
    create: [`${family}-openivm`, 1], incremental: [`${family}-openivm`, 2], spark: [family, 2],
  };
  const keys = Object.keys(phases) as SeriesKey[];
  const modelPhases = { ...phases, batch3: [`${family}-openivm`, 3] as [string, number] };
  const modelKeys = Object.keys(modelPhases) as (SeriesKey | 'batch3')[];
  const ids = new Set(raw.map(run => run.commit_sha));
  const catalog = new Map<string, Row>();
  for (const row of rows) {
    if (ids.has(String(row.commit_sha)) && typeof row.model_id === 'string'
      && modelKeys.some(key => modelPhases[key][0] === row.engine && modelPhases[key][1] === row.batch)) catalog.set(row.model_id, row);
  }
  const models: TrendModel[] = [...catalog].map(([id, descriptor]) => ({
    id, name: text(descriptor.model_name) ?? id, project,
    samples: new Map(raw.map(run => {
      const sample: Partial<Record<SeriesKey | 'batch3', ModelSample>> = {};
      for (const key of modelKeys) {
        const result = measurement(modelsIndex, run, ...modelPhases[key], id);
        const row = result.row;
        sample[key] = {
          seconds: result.value, status: result.state === 'ok' ? 'success' : result.state,
          kind: row ? [text(row.layer), text(row.resource_type)].filter(Boolean).join(' / ') : undefined,
          mode: row?.incremental === true ? 'incremental' : row?.incremental === false ? 'not_incremental' : undefined,
        };
      }
      return [run.commit_sha, sample];
    })),
  }));
  const states = new Map(raw.map(run => [run.commit_sha, {
    create: measurement(batchesIndex, run, ...phases.create),
    incremental: measurement(batchesIndex, run, ...phases.incremental),
    spark: measurement(batchesIndex, run, ...phases.spark),
  }]));
  const timings = new Map(raw.map(run => [run.commit_sha, Object.fromEntries(
    keys.flatMap(key => {
      const value = states.get(run.commit_sha)?.[key].value;
      return value === undefined ? [] : [[key, value]];
    }),
  ) as Partial<Record<SeriesKey, number>>]));
  return {
    commits: raw.map(run => ({ id: run.commit_sha, sha: run.commit_sha, at: run.committed_at, source: 'cloud', sample: run.commit_sha })),
    projects: raw.length ? [project] : [], models, phases: new Map([[project, timings]]), states,
    runs: raw.map(run => ({
      raw: run, project, runner_name: text(run.runner) ?? 'Not recorded', started_at: epoch(run.started_at),
      commit_sha: run.commit_sha, ambiguous: (batchesIndex.commits.get(run.commit_sha)?.length ?? 0) !== 1,
    })),
  };
}
