import type { Row, Run } from '../../data';
import { epoch, runIdentity } from '../../data.ts';
import { comparisonSelection, engineTotal } from '../../comparison.ts';
import type { Comparison, EngineTotal } from '../../comparison.ts';
import { batchPlan, measurement, sharedBatches, timingIndex } from '../../query-metrics.ts';
import type { Measurement } from '../../query-metrics';
import type { Family } from '../labels';
import type { ModelSample, SeriesKey, TrendData, TrendModel } from '../heatmap/metrics';
import { recordedRuntime } from '../../runtime-metadata.ts';

export interface ModelRow {
  parity_status?: 'passed' | 'failed' | null;
  parity_category?: 'schema' | 'row_count' | 'row_hash' | 'coverage' | 'nondeterministic_tie' | null;
  parity_used_ulp_fallback?: boolean | null;
}
export interface RunRow {
  id: string;
  raw: Run;
  project: string;
  runner_name: string;
  started_at: number;
  commit_sha: string;
  ambiguous: boolean;
  engine: string;
  paired: boolean;
  parity_status?: 'passed' | 'failed' | 'error' | 'not_checked';
}
export interface Snapshot extends TrendData {
  runs: RunRow[];
  states: ReadonlyMap<string, Record<SeriesKey, Measurement>>;
  totals: ReadonlyMap<string, EngineTotal>;
  /** Every batch any run in scope planned, ascending. */
  batches: number[];
  /** Batches every run in scope planned; paired totals sum only these. */
  totalBatches: number[];
}
export const rowSampleKey = (run: RunRow) => run.id;
export const machineKey = (run: RunRow) => run.ambiguous ? undefined : run.runner_name;
const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;

export function toSnapshot(runs: Run[], batches: Row[], rows: Row[], family: Family, project: string, scale: number, runner = '', comparison?: Comparison): Snapshot {
  const eligible = runs.filter(run => run.workload === project && run.scale_factor === scale);
  const candidates = runner && !comparison ? eligible.filter(run => run.runner === runner) : eligible;
  const raw = [...new Map(candidates.map(run => [runIdentity(run), run])).values()]
    .sort((a, b) => comparison ? Number(a.execution_order) - Number(b.execution_order)
      : a.committed_at - b.committed_at || runIdentity(a).localeCompare(runIdentity(b)));
  const modelsIndex = timingIndex(rows, runs, 'model'), batchesIndex = timingIndex(batches, runs, 'batch');
  const phases: Record<SeriesKey, [string, number]> = {
    create: [`${family}-openivm`, 1], incremental: [`${family}-openivm`, 2], spark: [family, 2],
    batch3: [`${family}-openivm`, 3],
  };
  const keys = Object.keys(phases) as SeriesKey[];
  const ids = new Set(raw.map(runIdentity));
  const plans = new Map(raw.map(run => [runIdentity(run), batchPlan(run, batchesIndex, modelsIndex)]));
  const planned = [...new Set([...plans.values()].flat())].sort((a, b) => a - b);
  const totalBatches = sharedBatches(raw, batchesIndex, modelsIndex);
  // Only a recorded request can drop a batch from a plan; legacy runs keep 1, 2 and 3, so a gap there stays missing.
  const skipped = (run: Run, key: SeriesKey) => !plans.get(runIdentity(run))?.includes(phases[key][1]);
  const skippedNote = (key: SeriesKey) => `Batch ${phases[key][1]} skipped by request`;
  const catalog = new Map<string, Row>();
  for (const row of rows) {
    if (ids.has(runIdentity(row)) && typeof row.model_id === 'string'
      && keys.some(key => phases[key][0] === row.engine && phases[key][1] === row.batch)) catalog.set(row.model_id, row);
  }
  const models: TrendModel[] = [...catalog].map(([id, descriptor]) => ({
    id, name: text(descriptor.model_name) ?? id, project,
    samples: new Map(raw.map(run => {
      const sample: Partial<Record<SeriesKey | 'batch3', ModelSample>> = {};
      for (const key of keys) {
        const result = skipped(run, key) ? { state: 'skipped' as const, value: undefined, row: undefined } : measurement(modelsIndex, run, ...phases[key], id);
        const row = result.row;
        sample[key] = {
          seconds: result.value, status: result.state === 'ok' ? 'success' : result.state,
          kind: row ? [text(row.layer), text(row.resource_type)].filter(Boolean).join(' / ') : undefined,
          mode: row?.incremental === true ? 'incremental' : row?.incremental === false ? 'not_incremental' : undefined,
        };
      }
      return [runIdentity(run), sample];
    })),
  }));
  const states = new Map(raw.map(run => [runIdentity(run), Object.fromEntries(keys.map(key => [key,
    skipped(run, key) ? { state: 'skipped', note: skippedNote(key) } as Measurement : measurement(batchesIndex, run, ...phases[key])])) as Record<SeriesKey, Measurement>]));
  const timings = new Map(raw.map(run => [runIdentity(run), Object.fromEntries(
    keys.flatMap(key => {
      const value = states.get(runIdentity(run))?.[key].value;
      return value === undefined ? [] : [[key, value]];
    }),
  ) as Partial<Record<SeriesKey, number>>]));
  return {
    commits: raw.map(run => ({ id: runIdentity(run), sha: run.commit_sha, at: run.committed_at, source: 'cloud', sample: runIdentity(run),
      label: comparison ? run.comparison_role === 'main' ? 'Main' : `PR${run.pr_number ? ` #${run.pr_number}` : ''}` : undefined })),
    projects: raw.length ? [project] : [], models, phases: new Map([[project, timings]]), states,
    totals: new Map(comparison ? raw.map(run => [runIdentity(run), engineTotal(batchesIndex, run, `${family}-openivm`, totalBatches)]) : []),
    batches: planned, totalBatches,
    comparison: comparison ? comparisonSelection(comparison) : undefined,
    runs: raw.map((run): RunRow => {
      const engine = `${family}-openivm`, paired = !!comparison;
      const { validation } = recordedRuntime(run, engine, paired);
      return {
        raw: run, id: runIdentity(run), project, runner_name: text(run.runner) ?? 'Not recorded', started_at: epoch(run.started_at),
        engine, paired,
        commit_sha: run.commit_sha, ambiguous: (batchesIndex.runsByIdentity.get(runIdentity(run))?.length ?? 0) !== 1,
        parity_status: validation?.status === 'not_run' ? 'not_checked' : validation?.status === 'failed' ? 'failed'
          : validation?.status === 'passed' && ['digest', 'exact'].includes(String(validation.mode)) ? 'passed' : undefined,
      };
    }),
  };
}
