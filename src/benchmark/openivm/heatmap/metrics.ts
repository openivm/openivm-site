import type { ModelRow } from '../data/api';
import type { ComparisonSelection } from '../../comparison';

export type ColorMode = 'history' | 'previous' | 'speedup';
export type SortMode = 'regression' | 'time' | 'name';
export type SortOrder = 'asc' | 'desc';
export type SeriesKey = 'create' | 'incremental' | 'spark' | 'batch3';
export const seriesKeys = ['create', 'incremental', 'spark'] as const satisfies readonly SeriesKey[];
export const pairedSeriesKeys = ['create', 'incremental', 'batch3'] as const satisfies readonly SeriesKey[];
/** Paired series for the batches the runs in scope planned: Batch 3 drops out when no run planned it. */
export const pairedKeys = (data?: Pick<TrendData, 'batches'>): readonly SeriesKey[] =>
  pairedSeriesKeys.filter(key => key !== 'batch3' || !data?.batches || data.batches.includes(3));
const modelSeriesKeys = ['create', 'incremental', 'batch3', 'spark'] as const satisfies readonly SeriesKey[];
const twoBatchModelKeys = ['create', 'incremental', 'spark'] as const satisfies readonly SeriesKey[];
/** Model-matrix rows for history views: the Batch 3 row appears only when a run in scope planned it. */
export const modelKeys = (data?: Pick<TrendData, 'batches'>): readonly SeriesKey[] =>
  pairedKeys(data).includes('batch3') ? modelSeriesKeys : twoBatchModelKeys;

export interface TrendCommit {
  sample: string;
  id: string;
  sha: string;
  at: number;
  source: 'cloud' | 'local';
  label?: string;
}

export interface ModelSample extends Pick<ModelRow, 'parity_status' | 'parity_category' | 'parity_used_ulp_fallback'> {
  seconds?: number | null;
  status: string;
  mode?: string | null;
  materialization?: string | null;
  kind?: string | null;
  compile?: number | null;
  rows?: bigint | number | null;
  bytes?: bigint | number | null;
}

type ModelSeries = Partial<Record<SeriesKey | 'batch3', ModelSample>>;
export interface TrendModel {
  id: string;
  name: string;
  project: string;
  samples: ReadonlyMap<string, ModelSeries>;
}

export interface TrendData {
  commits: TrendCommit[];
  models: TrendModel[];
  projects: string[];
  phases: ReadonlyMap<string, ReadonlyMap<string, Partial<Record<SeriesKey, number>>>>;
  comparison?: ComparisonSelection;
  batches?: readonly number[];
}

export const seriesLabels = {
  create: 'OpenIVM · Batch 1',
  incremental: 'OpenIVM · Batch 2',
  spark: 'Without OpenIVM · Batch 2',
  batch3: 'OpenIVM · Batch 3',
} satisfies Record<SeriesKey, string>;

export const percentHeatCap = 100;
export const saturationNote = 'Color saturates at ±100%.';
const historyLength = 8;

export interface TimingCell {
  seconds?: number;
  reference?: number;
  pairedSeconds?: number;
  failed?: boolean;
  state?: string;
  coverage?: number;
  score?: number;
}

export function observed(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value >= 0;
}

export function successful(sample: ModelSample | undefined) {
  return sample?.status === 'success' || sample?.status === 'pass' || sample?.status === 'ok';
}

export function secondsOf(sample: ModelSample | undefined) {
  return successful(sample) && observed(sample?.seconds) ? sample.seconds : undefined;
}

export function median(values: readonly number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  const n = Math.floor(ordered.length / 2);
  return ordered.length === 0 ? undefined : ordered.length % 2 ? ordered[n] : (ordered[n - 1] + ordered[n]) / 2;
}

export function durationChange(reference: number | undefined, duration: number | undefined) {
  const change = observed(reference) && observed(duration) ? duration - reference : undefined;
  return { change, percent: change !== undefined && reference ? 100 * change / reference : undefined };
}

export function medianRow(durations: readonly (number | undefined)[]) {
  const reference = median(durations.filter(observed));
  return referenceRow(durations, reference);
}

export function referenceRow(durations: readonly (number | undefined)[], reference: number | undefined) {
  return {
    reference,
    cells: durations.map(value => {
      const seconds = observed(value) ? value : undefined;
      return { seconds, ...durationChange(reference, seconds) };
    }),
  };
}

export function trendPositions(durations: readonly (number | undefined)[], top: number, bottom: number) {
  let min = Infinity, max = -Infinity;
  for (const value of durations) {
    if (value === undefined) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return durations.map(value => value === undefined ? undefined : max === min ? (top + bottom) / 2
    : bottom - (bottom - top) * (value - min) / (max - min));
}

export function machineTrendSegments(positions: readonly (number | undefined)[], machines: readonly (number | undefined)[]) {
  const cells = positions.map((): { machine: number; path: string }[] => []);
  const previous = new Map<number, { index: number; y: number }>();
  positions.forEach((y, index) => {
    const machine = machines[index];
    if (machine === undefined) return;
    if (y === undefined) {
      previous.delete(machine);
      return;
    }
    const start = previous.get(machine);
    if (start) {
      const yAt = (x: number) => start.y + (y - start.y) * (x - start.index - .5) / (index - start.index);
      for (let column = start.index; column <= index; column++) {
        const left = column === start.index ? 50 : 0;
        const right = column === index ? 50 : 100;
        cells[column].push({ machine, path: `M${left} ${yAt(column + left / 100)} L${right} ${yAt(column + right / 100)}` });
      }
    }
    previous.set(machine, { index, y });
  });
  return cells;
}

export function heatStrength(change: number | undefined, extent: number) {
  if (!change || extent <= 0) return 0;
  return 11 + 29 * Math.log1p(19 * Math.min(1, Math.abs(change) / extent)) / Math.log(20);
}

export function percentChange(cell: TimingCell) {
  return cell.score === undefined ? undefined : 100 * Math.expm1(cell.score * Math.LN2);
}

function compared(seconds: number | undefined, reference: number | undefined) {
  if (seconds === undefined || reference === undefined || reference === 0) return undefined;
  return seconds === 0 ? -Infinity : Math.log2(seconds / reference);
}

export function latestIndex(commits: readonly TrendCommit[], source: TrendCommit['source']) {
  for (let i = commits.length - 1; i >= 0; i--) if (commits[i].source === source) return i;
  return -1;
}

export function modelCells(model: TrendModel, commits: readonly TrendCommit[], mode: ColorMode, compareLocal: boolean, series: Exclude<SeriesKey, 'spark'>, referenceId?: string) {
  const latestCloud = latestIndex(commits, 'cloud');
  const absolute = (id: string) => secondsOf(model.samples.get(id)?.[series]);
  const history: number[] = [];
  let previous: number | undefined;
  return commits.map((commit): TimingCell => {
    const sample = model.samples.get(commit.id)?.[series];
    const seconds = absolute(commit.id);
    const reference = referenceId ? absolute(referenceId) : mode === 'speedup' ? secondsOf(model.samples.get(commit.id)?.spark)
      : commit.source === 'local' && compareLocal ? (latestCloud < 0 ? undefined : absolute(commits[latestCloud].id))
      : mode === 'previous' ? previous : median(history);
    if (commit.source === 'cloud' || latestCloud === -1) {
      previous = seconds;
      if (seconds !== undefined) {
        history.push(seconds);
        if (history.length > historyLength) history.shift();
      }
    }
    return { seconds, reference, failed: sample?.status === 'failed', state: successful(sample) ? undefined : sample?.status, score: compared(seconds, reference) };
  });
}

export function summarize(cells: readonly TimingCell[]): TimingCell {
  let total = 0, paired = 0, baseline = 0, coverage = 0;
  for (const cell of cells) {
    if (cell.seconds === undefined) continue;
    total += cell.seconds;
    coverage++;
    if (cell.reference === undefined || cell.reference === 0) continue;
    paired += cell.seconds;
    baseline += cell.reference;
  }
  return {
    seconds: coverage ? total : undefined,
    failed: cells.some(cell => cell.failed),
    coverage,
    pairedSeconds: baseline > 0 ? paired : undefined,
    reference: baseline > 0 ? baseline : undefined,
    score: compared(paired, baseline),
  };
}

export function rankedModels(models: readonly TrendModel[], commits: readonly TrendCommit[], sort: SortMode, series: Exclude<SeriesKey, 'spark'>,
  order: SortOrder = sort === 'name' ? 'asc' : 'desc', referenceId?: string) {
  const cloud = latestIndex(commits, 'cloud');
  const latest = cloud === -1 ? commits.length - 1 : cloud;
  const direction = order === 'asc' ? 1 : -1;
  return models.map(model => ({ model, latest: modelCells(model, commits, 'history', false, series, referenceId)[latest] }))
    .sort((a, b) => {
      const byName = a.model.name.localeCompare(b.model.name) || a.model.id.localeCompare(b.model.id);
      if (sort === 'name') return direction * byName;
      const metric = sort === 'regression' ? 'score' : 'seconds';
      const left = a.latest?.[metric];
      const right = b.latest?.[metric];
      if (left === right) return byName;
      if (left === undefined) return 1;
      if (right === undefined) return -1;
      return direction * (left < right ? -1 : 1);
    });
}

export const time = (value: number | null | undefined) => !observed(value) ? '—' : value < 1 && value > 0 ? `${(value * 1000).toFixed(value < 0.01 ? 1 : 0)} ms` : `${value.toLocaleString('en', { maximumFractionDigits: 2 })} s`;
export const shortSha = (commit: TrendCommit) => commit.sha.slice(0, 7);
export const date = (commit: TrendCommit) => new Date(commit.at).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const utcTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });
export const commitLabel = (commit: TrendCommit) => `${commit.label ? `${commit.label} · ` : ''}${shortSha(commit)} · ${utcTime.format(commit.at)} UTC${commit.source === 'local' ? ' · Local' : ''}`;

export function comparisonText(cell: TimingCell, mode: ColorMode) {
  if (cell.score === undefined) return 'No comparable baseline';
  const ratio = 2 ** cell.score;
  if (mode === 'speedup') return ratio === 0 ? '0 s OpenIVM' : `${(1 / ratio).toLocaleString('en', { maximumFractionDigits: 2 })}× Without OpenIVM / OpenIVM`;
  const change = Math.round((ratio - 1) * 100);
  return `${change > 0 ? '+' : ''}${change}% vs baseline`;
}
