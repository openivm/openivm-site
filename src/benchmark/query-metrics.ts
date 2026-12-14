import type { Row, Run } from './data.ts';
import { runIdentity } from './data.ts';
import { median } from './metrics.ts';
import { batchRequest, requestedBatches } from './runtime-metadata.ts';

export type MeasurementState = 'ok' | 'missing' | 'failed' | 'skipped' | 'not_run' | 'ambiguous' | 'unavailable';
export interface Measurement {
  state: MeasurementState;
  value?: number;
  row?: Row;
  note: string;
}
export type TimingIndex = ReturnType<typeof timingIndex>;
export type HeatMetric = 'absolute' | 'reference' | 'previous' | 'median';
interface Historical {
  current: Measurement;
  baseline?: Measurement;
  label: string;
  delta?: number;
  percent?: number;
}
const key = (identity: string, engine: string, batch: number, model = '') => JSON.stringify([identity, engine, batch, model]);
export const sameWorkload = (a: Run, b: Run) => a.workload === b.workload && a.scale_factor === b.scale_factor;

export function timingIndex(rows: Row[], runs: Run[], kind: 'model' | 'batch') {
  const identities = new Map<string, Row[]>();
  const runsByIdentity = new Map<string, Run[]>();
  const executed = new Map<string, Set<number>>();
  for (const run of runs) {
    const id = runIdentity(run);
    runsByIdentity.set(id, [...(runsByIdentity.get(id) ?? []), run]);
  }
  for (const row of rows) {
    if (typeof row.engine !== 'string' || typeof row.batch !== 'number'
      || (kind === 'model' && (typeof row.model_id !== 'string' || !row.model_id))) continue;
    const id = key(runIdentity(row), row.engine, row.batch, kind === 'model' ? String(row.model_id) : '');
    identities.set(id, [...(identities.get(id) ?? []), row]);
    if (row.status !== 'skipped' && row.status !== 'not_run')
      executed.set(runIdentity(row), (executed.get(runIdentity(row)) ?? new Set()).add(row.batch));
  }
  return { identities, runsByIdentity, executed, kind };
}

// Batches a run executed: any engine recorded the batch with a status other than skipped or not_run.
export const runBatches = (index: TimingIndex, run: Run) => [...index.executed.get(runIdentity(run)) ?? []].sort((a, b) => a - b);
// Batches a run is expected to have: its recorded request plus anything it measured.
export const batchPlan = (run: Run, ...indices: TimingIndex[]) =>
  [...new Set([...requestedBatches(run), ...indices.flatMap(index => runBatches(index, run))])].sort((a, b) => a - b);
export const sharedBatches = (runs: readonly Run[], ...indices: TimingIndex[]) => runs.length
  ? runs.map(run => batchPlan(run, ...indices)).reduce((shared, batches) => shared.filter(batch => batches.includes(batch)))
  : [];
// A batch is skipped by request only when a run recorded a valid request that excludes it.
export const skippedByRequest = (run: Run, batch: number) => {
  const request = batchRequest(run);
  return request.recorded && !request.batches.includes(batch);
};

export function measurement(index: TimingIndex, run: Run, engine: string, batch: number, model = ''): Measurement {
  if (!engine) return { state: 'missing', note: 'No reference engine selected' };
  const identities = index.runsByIdentity.get(runIdentity(run)) ?? [];
  if (identities.length !== 1) return { state: 'ambiguous', note: 'Multiple or unknown run identities; attempts cannot be paired' };
  if (!sameWorkload(identities[0], run)) return { state: 'missing', note: 'Different workload or scale' };
  const rows = index.identities.get(key(runIdentity(run), engine, batch, model)) ?? [];
  if (rows.length > 1) return { state: 'ambiguous', note: `${rows.length} measurements share this identity; no timing selected` };
  const row = rows[0];
  if (!row) return { state: 'missing', note: 'No published measurement' };
  if (row.committed_at !== run.committed_at || row.commit_sha !== run.commit_sha
    || (row.comparison_role != null && row.comparison_role !== run.comparison_role))
    return { state: 'ambiguous', note: 'Measurement and run commit, timestamp or role disagree' };
  const status = String(row.status ?? 'unknown');
  const success = index.kind === 'model' ? status === 'success' : status === 'succeeded' || status === 'success';
  if (!success) {
    const state = status === 'failed' || status === 'error' ? 'failed' : status === 'skipped' ? 'skipped' : status === 'not_run' ? 'not_run' : 'unavailable';
    return { state, row, note: `${status}${row.error_message ? `: ${row.error_message}` : ''}` };
  }
  const value = index.kind === 'model' ? row.execution_time_s : row.duration_s;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? { state: 'ok', row, value, note: status }
    : { state: 'unavailable', row, note: 'Successful record has no valid duration' };
}

export function difference(candidate: Measurement, reference: Measurement) {
  if (candidate.value === undefined || reference.value === undefined) return {};
  const delta = candidate.value - reference.value;
  return { delta, percent: reference.value > 0 ? 100 * delta / reference.value : undefined };
}

export function pairModels(index: TimingIndex, rows: Row[], runs: Run[], run: Run, reference: string, candidate: string, batch: number) {
  const identities = new Set(runs.filter(r => sameWorkload(r, run)).map(runIdentity));
  const catalog = new Map<string, Row>();
  for (const row of rows) {
    if (identities.has(runIdentity(row)) && row.batch === batch && (row.engine === reference || row.engine === candidate)
      && typeof row.model_id === 'string' && row.model_id) catalog.set(row.model_id, row);
  }
  return [...catalog].map(([id, descriptor]) => {
    const a = measurement(index, run, reference, batch, id);
    const b = measurement(index, run, candidate, batch, id);
    const row = b.row ?? a.row ?? descriptor;
    return {
      id, name: String(row.model_name ?? id), layer: String(row.layer ?? ''), type: String(row.resource_type ?? ''),
      reference: a, candidate: b, ...difference(b, a),
    };
  });
}
export type ModelPair = ReturnType<typeof pairModels>[number];

export function historical(index: TimingIndex, runs: Run[], run: Run, engine: string, reference: string, batch: number, model: string, metric: HeatMetric): Historical {
  const current = measurement(index, run, engine, batch, model);
  if (metric === 'absolute') return { current, label: 'Absolute duration' };
  let baseline: Measurement | undefined;
  let label: string;
  if (metric === 'reference') {
    baseline = measurement(index, run, reference, batch, model);
    label = `Same-commit reference: ${reference || 'not selected'}`;
  } else {
    const position = runs.findIndex(r => r === run);
    const prior = (position < 0 ? [] : runs.slice(0, position)).filter(r => sameWorkload(r, run));
    if (metric === 'previous') {
      const observed = prior.map(r => ({ run: r, value: measurement(index, r, engine, batch, model) }))
        .filter(p => p.value.state !== 'missing').at(-1);
      baseline = observed?.value;
      label = observed ? `Previous observed commit ${observed.run.commit_sha.slice(0, 7)}` : 'No previous observed comparable commit';
    } else {
      const values = prior.slice(-10).map(r => measurement(index, r, engine, batch, model).value).filter((v): v is number => v !== undefined);
      const value = median(values);
      baseline = value === undefined ? undefined : { state: 'ok', value, note: `${values.length} successful measurements` };
      label = `Trailing median: ${values.length} successful measurements in prior 10 comparable commits`;
    }
  }
  return { current, baseline, label, ...(baseline ? difference(current, baseline) : {}) };
}

export const stateLabel = (value: Measurement) => ({
  ok: 'Measured', missing: 'Missing', failed: 'Failed', skipped: 'Skipped', not_run: 'Not run',
  ambiguous: 'Ambiguous', unavailable: 'Unavailable',
})[value.state];
export const durationText = (value: Measurement) => value.value === undefined ? stateLabel(value) : `${value.value.toFixed(2)} s`;
export const deltaText = (value: number | undefined, unit = 's') => value === undefined ? 'Unavailable' : `${value > 0 ? '+' : ''}${value.toFixed(2)} ${unit}`;
