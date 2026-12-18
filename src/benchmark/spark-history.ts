import type { Comparison } from './comparison.ts';
import { epoch, sha256 } from './data.ts';
import type { Dataset, Row, Run } from './data.ts';
import { measurement, timingIndex } from './query-metrics.ts';
import { isObject } from './runtime-metadata.ts';

const container = 'https://ivmbench.blob.core.windows.net/parquet-openivm-spark';
const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = /^[a-f0-9]{64}$/;
const seconds = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

interface Point { id: string; sha: string; at: number; b1: number; b2: number }
interface Bounds { lower: number; mean: number; upper: number }
export interface SparkHistory {
  sha256: string;
  samples: Point[];
  main: Point;
  pr: Point;
  bounds: { b1: Bounds | null; b2: Bounds | null };
}
export type HistoryState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; history: SparkHistory };

function bounds(value: unknown, samples: Point[], batch: 'b1' | 'b2'): Bounds | null {
  const count = samples.length;
  if (count < 5 && value === null) return null;
  if (count < 5 || !isObject(value) || !seconds(value.lower_s) || !seconds(value.mean_s) || !seconds(value.upper_s)
    || value.lower_s > value.mean_s || value.mean_s > value.upper_s)
    throw new Error('Invalid batch bounds for the number of prior runs.');
  const mean = samples.reduce((avg, point, i) => avg + (point[batch] - avg) / (i + 1), 0);
  const variance = samples.reduce((sum, point) => sum + (point[batch] - mean) ** 2, 0) / (count - 1);
  const spread = 2 * Math.sqrt(variance);
  // Allow cross-runtime rounding only for verification. Classify against Spark's published cutoffs.
  const tolerance = 1e-12 * Math.max(1, mean + spread);
  if (!Number.isFinite(mean + spread) || Math.abs(value.mean_s - mean) > tolerance
    || Math.abs(value.lower_s - Math.max(0, mean - spread)) > tolerance
    || Math.abs(value.upper_s - (mean + spread)) > tolerance)
    throw new Error(`${batch.toUpperCase()} bounds do not match the prior main measurements.`);
  return { lower: value.lower_s, mean: value.mean_s, upper: value.upper_s };
}

export function position(duration: number, limits: Bounds | null) {
  if (!limits) return;
  return duration > limits.upper ? 'high' : duration < limits.lower ? 'fast' : 'within';
}

export async function loadSparkHistory(query: URLSearchParams, dataset: Pick<Dataset, 'source' | 'digest'>,
  pair: Comparison, batches: Row[], signal: AbortSignal): Promise<SparkHistory> {
  const expected = query.get('history');
  if (!expected || !digest.test(expected) || query.getAll('history').length !== 1)
    throw new Error('Expected one lowercase history SHA-256 digest.');
  const { id, main, pr } = pair;
  const source = `${container}/${pr.commit_sha}.parquet`;
  if (query.getAll('data').length !== 1 || query.get('data') !== source || dataset.source !== source
    || main.source_repo !== 'openivm/openivm-spark' || !commit.test(main.commit_sha) || !commit.test(pr.commit_sha)
    || !/^\d+\.\d+$/.test(id) || main.execution_id !== `${id}.main` || pr.execution_id !== `${id}.pr`)
    throw new Error('History requires one published Spark main/PR pair.');

  const index = timingIndex(batches, [main, pr], 'batch');
  function current(run: Run): Point {
    const at = epoch(run.started_at);
    const b1 = measurement(index, run, 'spark-openivm', 1).value;
    const b2 = measurement(index, run, 'spark-openivm', 2).value;
    if (!Number.isFinite(at) || b1 === undefined || b2 === undefined)
      throw new Error('The selected pair needs start times and successful Batch 1 and Batch 2 timings.');
    return { id: String(run.execution_id), sha: run.commit_sha, at, b1, b2 };
  }
  const currentMain = current(main), currentPr = current(pr);
  const response = await fetch(`${container}/${pr.commit_sha}.${id}.history.json`, {
    credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
  });
  if (!response.ok) throw new Error(`History request failed (HTTP ${response.status}).`);
  const bytes = await response.arrayBuffer();
  if (await sha256(bytes) !== expected) throw new Error('History SHA-256 mismatch.');
  const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!isObject(body) || body.schema !== 'openivm.spark-main-history/1' || body.comparison_id !== id
    || body.main_sha !== main.commit_sha || body.pr_sha !== pr.commit_sha || !Array.isArray(body.samples) || !isObject(body.bounds))
    throw new Error('History does not match the selected main and PR executions.');
  signal.throwIfAborted();
  if (typeof body.parquet_sha256 !== 'string' || !digest.test(body.parquet_sha256) || body.parquet_sha256 !== await dataset.digest())
    throw new Error('History does not match the selected Parquet bytes.');

  const seen = new Set<string>();
  const samples = body.samples.map((sample: unknown): Point => {
    if (!isObject(sample) || typeof sample.execution_id !== 'string' || !/^\d+\.\d+\.main$/.test(sample.execution_id)
      || sample.execution_id === main.execution_id || seen.has(sample.execution_id)
      || typeof sample.commit_sha !== 'string' || !commit.test(sample.commit_sha)
      || !seconds(sample.b1_s) || !seconds(sample.b2_s) || typeof sample.started_at !== 'string'
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(sample.started_at))
      throw new Error('Invalid or repeated main history sample.');
    const at = Date.parse(sample.started_at);
    if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 19) !== sample.started_at.slice(0, 19) || at >= currentMain.at)
      throw new Error('Expected a prior main measurement time in UTC.');
    seen.add(sample.execution_id);
    return { id: sample.execution_id, sha: sample.commit_sha, at, b1: sample.b1_s, b2: sample.b2_s };
  }).sort((a, b) => a.at - b.at);
  return { sha256: expected, samples, main: currentMain, pr: currentPr,
    bounds: { b1: bounds(body.bounds.b1, samples, 'b1'), b2: bounds(body.bounds.b2, samples, 'b2') } };
}
