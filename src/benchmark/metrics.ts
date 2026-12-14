import type { Batch, Row, Run } from './data.ts';
import { runIdentity } from './data.ts';
import { batchPlan, runBatches, skippedByRequest, timingIndex } from './query-metrics.ts';

export const succeeded = (row: Row | undefined) => row?.status === 'succeeded' || row?.status === 'success';
export function batchDuration(row: Row | undefined) {
  const value = row?.duration_s;
  return succeeded(row) && typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
export function failureMessage(row: Row | undefined) {
  if (row?.status !== 'failed') return undefined;
  return typeof row.error_message === 'string' && row.error_message.trim() ? row.error_message : 'Error details were not published.';
}

export function batchInsertPercent(run: Run, batch: number): number | undefined {
  if (typeof run.batch_insert_pct_json !== 'string') return;
  try {
    const values: unknown = JSON.parse(run.batch_insert_pct_json);
    if (!values || typeof values !== 'object' || Array.isArray(values)) return;
    const value = (values as Record<string, unknown>)[String(batch)];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100) return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

// Batches the in-scope runs planned (recorded request plus anything measured); refresh is every batch after the initial load.
export function batchScope(runs: readonly Run[], rows: Row[]) {
  const index = timingIndex(rows, [...runs], 'batch');
  const batches = [...new Set(runs.flatMap(run => batchPlan(run, index)))].sort((a, b) => a - b);
  return {
    batches,
    refresh: batches.filter(batch => batch > 1),
    plan: (run: Run) => batchPlan(run, index),
    skipped: (run: Run, batch: number) => skippedByRequest(run, batch) && !runBatches(index, run).includes(batch),
  };
}
export type BatchScope = ReturnType<typeof batchScope>;
export const batchLabel = (batches: number[]) => `${batches.length === 1 ? 'Batch' : 'Batches'} ${batches.join(' + ')}`;

export function batchHistory(runs: Run[], rows: Batch[], matches: (engine: string, run: Run) => boolean, query: string) {
  const commits = new Map(runs.map(run => [runIdentity(run), run]));
  const matched = new Set<string>();
  const results = new Map<string, Batch>();
  const engines = new Set<string>();
  for (const row of rows) {
    const run = commits.get(runIdentity(row));
    if (!run || (!succeeded(row) && row.status !== 'failed') || !matches(row.engine, run)) continue;
    matched.add(runIdentity(run));
    engines.add(row.engine);
    results.set(`${runIdentity(row)}:${row.batch}:${row.engine}`, row);
  }
  const domain = runs.filter(run => !query || matched.has(runIdentity(run))
    || `${run.commit_sha} ${run.subject} ${run.branch}`.toLowerCase().includes(query))
    .sort((a, b) => a.committed_at - b.committed_at || a.commit_sha.localeCompare(b.commit_sha));
  const scope = batchScope(domain, rows);
  return {
    domain,
    engines: [...engines],
    refresh: scope.refresh,
    charts: scope.batches.map(batch => ({
      batch,
      insert: domain.map(run => batchInsertPercent(run, batch)),
      skipped: domain.map(run => scope.skipped(run, batch)),
      series: [...engines].map(engine => {
        const rows = domain.map(run => results.get(`${runIdentity(run)}:${batch}:${engine}`));
        return { engine, durations: rows.map(batchDuration), failures: rows.map(failureMessage) };
      }),
    })),
  };
}

export const DAY = 86_400_000;
export const palette: Record<string, [string, string, string, boolean?]> = {
  spark: ['Spark', 'SP', '#ffb46e'],
  'spark-openivm': ['Spark OpenIVM', 'SI', '#ff7a91', true],
  duckdb: ['DuckDB', 'DD', '#e9da72'],
  'duckdb-openivm': ['DuckDB OpenIVM', 'DI', '#b6e686', true],
  feldera: ['Feldera', 'FE', '#c5a0ff'],
  dbspnet: ['DBSP.NET', 'DB', '#6ee0c3'],
  risingwave: ['RisingWave', 'RW', '#7dc9ff'],
  'materialize-emulator': ['Materialize Emulator', 'ME', '#ff91d3'],
};
export const engineInfo = (id: string) => palette[id] ?? [id, id.slice(0, 2).toUpperCase(), '#667d8c', false];
export const date = (time: number) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(time);
export const signed = (n: number) => `${n >= .5 ? '+' : n <= -.5 ? '−' : ''}${Math.round(Math.abs(n))}%`;
export const seconds = (n: number) => n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2);
export function batchScaleMax(series: { engine: string; durations: (number | undefined)[] }[], selected: string[], zoom: boolean) {
  const visible = zoom && selected.length ? series.filter(s => selected.includes(s.engine)) : series;
  return Math.max(1, ...visible.flatMap(s => s.durations).filter((value): value is number => value !== undefined));
}
const signalValue = (n: number, unit: string) => unit === 'models' ? `${Math.round(n)} models`
  : unit === 'MB' && n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${seconds(n)} ${unit}`;
export const median = (data: number[]) => {
  if (!data.length) return undefined;
  const sorted = [...data].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
export interface Point { run: Run; value: number; expected?: number; delta?: number }
export interface Trend { engine: string; points: Point[] }
export interface Finding {
  engine: string; title: string; level: 'High' | 'Watch' | 'Gain'; point: Point; context: string; trace: Point[];
}
const sum = (field: string, rows: Batch[], batches: number[]) => {
  const values = batches.map(batch => rows.find(row => row.batch === batch)?.[field]);
  return values.length && values.every(finite) ? values.reduce((a, b) => a + b) : undefined;
};
const initial = () => [1];
const refresh = (scope: BatchScope) => scope.refresh;
// Batch-end metrics read the last refresh batch in scope: Batch 3, or Batch 2 when no in-scope run plans Batch 3.
const last = (scope: BatchScope) => scope.refresh.slice(-1);
const measures = {
  refresh: { title: 'Incremental refresh', field: 'duration_s', batches: refresh, unit: 's', threshold: .12 },
  initial: { title: 'Initial load', field: 'duration_s', batches: initial, unit: 's', threshold: .20 },
  cpu: { title: 'Refresh CPU time', field: 'compute_cpu_time_s', batches: refresh, unit: 'CPU s', threshold: .20 },
  memory: { title: 'Peak memory', field: 'peak_memory_mb', batches: last, unit: 'MB', threshold: .16 },
  storage: { title: 'Helper state amplification', field: 'helper_over_visible', batches: last, unit: '×', threshold: .22 },
  coverage: { title: 'Incremental coverage', field: 'models_incremental', batches: last, unit: 'models', threshold: .06 },
} as const;
export type Measure = keyof typeof measures;

export function summarize(runs: Run[], batches: Batch[], measure: Measure = 'refresh', scope = batchScope(runs, batches)): Trend[] {
  const byCommit = new Map<string, Map<string, Batch[]>>();
  const ids = new Set<string>();
  for (const row of batches) {
    if (!succeeded(row)) continue;
    ids.add(row.engine);
    const engines = byCommit.get(runIdentity(row)) ?? new Map<string, Batch[]>();
    engines.set(row.engine, [...(engines.get(row.engine) ?? []), row]);
    byCommit.set(runIdentity(row), engines);
  }
  const ordered = [...Object.keys(palette).filter(id => ids.has(id)), ...[...ids].filter(id => !Object.hasOwn(palette, id)).sort()];
  const sorted = [...runs].sort((a, b) => a.committed_at - b.committed_at || a.commit_sha.localeCompare(b.commit_sha));
  const { field } = measures[measure];
  const wanted = measures[measure].batches(scope);
  return ordered.map(engine => {
    const histories = new Map<string, (number | undefined)[]>();
    const points = sorted.flatMap(run => {
      // Runs that skipped a needed batch by request have no comparable value and stay out of other runs' baselines.
      if (wanted.some(batch => scope.skipped(run, batch))) return [];
      const history = histories.get(run.workload) ?? [];
      const values = history.filter(finite);
      const expected = values.length >= 3 ? median(values) : undefined;
      const value = sum(field, byCommit.get(runIdentity(run))?.get(engine) ?? [], wanted);
      histories.set(run.workload, [...history.slice(-9), value]);
      return value === undefined ? [] : [{ run, value, expected, delta: expected ? 100 * (value / expected - 1) : undefined }];
    });
    return { engine, points };
  });
}

export function findings(runs: Run[], batches: Batch[], latest: string, scope = batchScope(runs, batches)): Finding[] {
  return findingsTimeline(runs,batches,new Set([latest]),scope).get(latest) ?? [];
}

export function findingsTimeline(runs: Run[], batches: Batch[], selected: Set<string>, scope = batchScope(runs, batches)) {
  const weight = { High: 3, Watch: 2, Gain: 1 };
  const found = new Map<string, Finding[]>();
  for (const key of Object.keys(measures) as Measure[]) for (const {engine,points} of summarize(runs,batches,key,scope)) points.forEach((point,i) => {
    const { threshold, title, unit } = measures[key];
    if (!selected.has(runIdentity(point.run)) || point.delta === undefined || Math.abs(point.delta) < threshold * 100 || point.expected === undefined) return;
    const worsening = key === 'coverage' ? point.delta < 0 : point.delta > 0;
    const level = worsening ? Math.abs(point.delta) >= 25 || key === 'coverage' ? 'High' : 'Watch' : 'Gain';
    const verb = key === 'coverage' || key === 'storage' || key === 'memory'
      ? point.delta > 0 ? ' increased' : ' decreased' : point.delta > 0 ? ' slower' : ' faster';
    const list = found.get(runIdentity(point.run)) ?? [];
    list.push({
      engine, title: title + verb, level, point, trace: points.slice(Math.max(0,i-14),i+1),
      context: `${signalValue(point.value, unit)} vs ${signalValue(point.expected, unit)} trailing median`,
    });
    found.set(runIdentity(point.run),list);
  });
  for (const list of found.values()) list.sort((a,b)=>weight[b.level]-weight[a.level]||Math.abs(b.point.delta??0)-Math.abs(a.point.delta??0));
  return found;
}
