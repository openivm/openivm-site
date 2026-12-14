import { runIdentity } from './data.ts';
import type { Run } from './data.ts';
import { measurement, sameWorkload } from './query-metrics.ts';
import type { Measurement, TimingIndex } from './query-metrics.ts';

export interface Comparison { id: string; main: Run; pr: Run }
export interface ComparisonSelection { id: string; main: string; pr: string }
export interface EngineTotal extends Measurement { durations?: readonly number[] }

function decimalUnits(values: readonly number[]) {
  const decimals = values.map(value => {
    const [mantissa, exponent = '0'] = String(value).split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    return { units: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
  });
  const exponent = Math.min(...decimals.map(value => value.exponent));
  return { exponent, units: decimals.map(value => value.units * 10n ** BigInt(value.exponent - exponent)) };
}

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

export function engineTotal(index: TimingIndex, run: Run, engine = 'spark-openivm', batchNumbers: readonly number[] = [1, 2, 3]): EngineTotal {
  const batches = batchNumbers.map(batch => measurement(index, run, engine, batch));
  const unavailable = batches.find(value => value.state !== 'ok');
  if (unavailable) return { state: unavailable.state, note: batches.map((value, i) => `Batch ${batchNumbers[i]}: ${value.note}`).join('; ') };
  const durations = batches.map(batch => batch.value!);
  const { units, exponent } = decimalUnits(durations);
  const value = Number(`${units.reduce((sum, duration) => sum + duration, 0n)}e${exponent}`);
  return Number.isFinite(value) ? { state: 'ok', value, durations, note: `Sum of timed engine Batches ${batchNumbers.join(', ').replace(/, (\d+)$/, ' and $1')}` }
    : { state: 'unavailable', note: 'Combined engine duration exceeds the supported numeric range' };
}

/** Factual direction of candidate versus reference over the recorded decimal durations; no threshold. */
export function measuredDirection(reference: number | readonly number[] | undefined, candidate: number | readonly number[] | undefined) {
  if (reference === undefined || candidate === undefined) return undefined;
  const left = typeof reference === 'number' ? [reference] : reference, right = typeof candidate === 'number' ? [candidate] : candidate;
  if (!left.length || !right.length || [...left, ...right].some(value => !Number.isFinite(value) || value < 0)) return undefined;
  // Compare the recorded decimal durations, not binary sums that can invent or hide a difference.
  const { units } = decimalUnits([...left, ...right]);
  const change = units.slice(left.length).reduce((sum, value) => sum + value, 0n) - units.slice(0, left.length).reduce((sum, value) => sum + value, 0n);
  return change < 0n ? 'faster' as const : change > 0n ? 'slower' as const : 'unchanged' as const;
}

export const directionLabel = (direction: ReturnType<typeof measuredDirection>) =>
  direction === 'faster' ? 'Faster' : direction === 'slower' ? 'Slower' : direction === 'unchanged' ? 'Unchanged' : 'Not comparable';
