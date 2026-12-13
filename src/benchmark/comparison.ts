import { runIdentity } from './data.ts';
import type { Run } from './data.ts';
import { measurement, sameWorkload } from './query-metrics.ts';
import type { Measurement, TimingIndex } from './query-metrics.ts';

export interface Comparison { id: string; main: Run; pr: Run }
export interface ComparisonSelection { id: string; main: string; pr: string }

export function pairedComparison(runs: Run[], kind?: string, fileIdentity?: string): Comparison | undefined {
  if (kind !== 'paired-comparison') return undefined;
  const main = runs.find(run => run.comparison_role === 'main');
  const pr = runs.find(run => run.comparison_role === 'pr');
  if (runs.length !== 2 || !main || !pr || main.execution_order !== 1 || pr.execution_order !== 2
    || typeof main.execution_id !== 'string' || !main.execution_id || typeof pr.execution_id !== 'string' || !pr.execution_id
    || runIdentity(main) === runIdentity(pr))
    throw new Error('Paired comparison requires exactly two distinct measured executions: main first, then PR.');
  if (typeof main.comparison_id !== 'string' || !main.comparison_id || main.comparison_id !== pr.comparison_id
    || (fileIdentity !== undefined && fileIdentity !== main.comparison_id))
    throw new Error('Paired comparison identities disagree.');
  if (!sameWorkload(main, pr) || main.source_repo !== pr.source_repo)
    throw new Error('Main and PR must use the same workload, scale and tested repository.');
  if (main.scale_factor !== 10 && main.scale_factor !== 100)
    throw new Error('The paired benchmark view supports SF10 and SF100.');
  for (const field of ['input_id', 'config_id'] as const) {
    if (typeof main[field] !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(main[field]) || main[field] !== pr[field])
      throw new Error(`Main and PR require matching recorded ${field} evidence.`);
  }
  if (main.validation_mode !== pr.validation_mode || main.validation_status !== pr.validation_status)
    throw new Error('Main and PR validation settings disagree.');
  return { id: main.comparison_id, main, pr };
}

export function comparisonSelection(comparison: Comparison): ComparisonSelection {
  return { id: comparison.id, main: runIdentity(comparison.main), pr: runIdentity(comparison.pr) };
}

export function engineTotal(index: TimingIndex, run: Run): Measurement {
  const batches = [1, 2, 3].map(batch => measurement(index, run, 'spark-openivm', batch));
  const unavailable = batches.find(value => value.state !== 'ok');
  if (unavailable) return { state: unavailable.state, note: batches.map((value, i) => `Batch ${i + 1}: ${value.note}`).join('; ') };
  return { state: 'ok', value: batches.reduce((total, batch) => total + batch.value!, 0), note: 'Sum of timed engine Batches 1, 2 and 3' };
}

export function displayMargin(change: number | undefined, percent: number | undefined, absolute = 1) {
  if (change === undefined || percent === undefined) return 'No comparable percentage';
  return Math.abs(change) > absolute && Math.abs(percent) > 15
    ? change > 0 ? 'Slower beyond display margin' : 'Faster beyond display margin'
    : 'Within display margin';
}
