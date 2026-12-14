import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Batch, Run } from './data.ts';
import { batchHistory, batchInsertPercent, batchLabel, batchScaleMax, findings, summarize } from './metrics.ts';

test('zoom scales to selected engines and resets to all engines', () => {
  const series = [
    { engine: 'spark-openivm', durations: [200, 300] },
    { engine: 'feldera', durations: [undefined, 12] },
    { engine: 'risingwave', durations: [4000, 5000] },
  ];
  assert.equal(batchScaleMax(series, ['spark-openivm', 'feldera'], true), 300);
  assert.equal(batchScaleMax(series, ['spark-openivm', 'feldera'], false), 5000);
  assert.equal(batchScaleMax(series, [], true), 5000);
  assert.equal(batchScaleMax(series, ['missing'], true), 1);
});

test('batch duration uses one SHA-ordered domain with gaps at missing measurements', () => {
  const run = (sha: string, time: number): Run => ({ commit_sha: sha, committed_at: time, subject: '', branch: 'main', workload: 'standard' });
  const [a, b, c] = [run('a', 1), run('b', 1), run('c', 2)];
  const row = (commit: Run, batch: number, duration_s: number | null): Batch => ({
    commit_sha: commit.commit_sha, committed_at: commit.committed_at, engine: 'spark', batch, status: 'succeeded', duration_s,
  });
  const result = batchHistory([c, b, a], [row(a, 1, 200), row(c, 1, 300), row(b, 2, 0), row(c, 2, null), row(a, 3, 5)], () => true, '');
  assert.deepEqual(result.domain.map(r => r.commit_sha), ['a', 'b', 'c']);
  assert.deepEqual(result.charts.map(chart => chart.series[0].durations), [
    [200, undefined, 300], [undefined, 0, undefined], [5, undefined, undefined],
  ]);
});

test('records coincident failures without treating failed or unrun rows as timings', () => {
  const run: Run = { commit_sha: 'a', committed_at: 1, subject: '', branch: 'main', workload: 'standard' };
  const batch = { commit_sha: 'a', committed_at: 1, batch: 2, duration_s: 999 };
  const rows: Batch[] = [
    { ...batch, engine: 'spark', status: 'succeeded', duration_s: 3 },
    { ...batch, engine: 'feldera', status: 'failed', error_message: 'Startup: worker exited' },
    { ...batch, engine: 'risingwave', status: 'failed' },
    { ...batch, engine: 'duckdb', status: 'not_run' },
  ];
  const { engines, charts } = batchHistory([run], rows, () => true, '');
  assert.deepEqual(engines, ['spark', 'feldera', 'risingwave']);
  assert.deepEqual(charts[1].series.map(s => [s.durations[0], s.failures[0]]), [
    [3, undefined], [undefined, 'Startup: worker exited'], [undefined, 'Error details were not published.'],
  ]);
  assert.equal(batchScaleMax(charts[1].series, [], false), 3);
});

test('batch insert percentages come from each run and stay unavailable for legacy or invalid data', () => {
  const run: Run = { commit_sha: 'a', committed_at: 1, subject: '', branch: 'main', workload: 'standard' };
  const withData = { ...run, batch_insert_pct_json: '{"1":100,"2":0,"3":2.5,"4":101}' };
  assert.deepEqual([1, 2, 3, 4].map(batch => batchInsertPercent(withData, batch)), [100, 0, 2.5, undefined]);
  assert.equal(batchInsertPercent(run, 2), undefined);
  assert.equal(batchInsertPercent({ ...run, batch_insert_pct_json: '{' }, 2), undefined);
  const later = { ...run, commit_sha: 'b', committed_at: 2, batch_insert_pct_json: '{"3":1}' };
  assert.deepEqual(batchHistory([withData, later], [], () => true, '').charts[2].insert, [2.5, 1]);
});

test('refresh baseline excludes current, other-workload, and incomplete batches', () => {
  const runs: Run[] = Array.from({ length: 7 }, (_, i) => ({
    commit_sha: `${i}`, committed_at: i, subject: 'Test fixture', branch: 'main', workload: i === 4 ? 'other' : 'standard',
  }));
  const rows: Batch[] = runs.flatMap((run, i) => (i === 5 ? [1, 2] : [1, 2, 3]).map(batch => ({
    commit_sha: run.commit_sha, committed_at: run.committed_at, engine: 'spark', batch, status: 'succeeded',
    duration_s: batch === 1 ? 3000 : [5, 7, 4, 6, 500, 300, 11][i],
  })));
  const last = summarize(runs, rows)[0].points.at(-1)!;
  assert.equal(last.value, 22);
  assert.equal(last.expected, 11);
  assert.equal(last.delta, 100);
  assert.equal(findings(runs, rows, '6')[0]?.level, 'High');
});

test('All views keep repeated executions of one SHA separate from legacy rows', () => {
  const run: Run = { commit_sha: 'a', committed_at: 1, subject: '', branch: 'main', workload: 'standard' };
  const runs = [run, { ...run, execution_id: '42.1.sf100' }, { ...run, execution_id: '42.2.sf100' }];
  const rows: Batch[] = runs.flatMap((run, index) => [1, 2, 3].map(batch => ({
    ...run, engine: 'spark', batch, status: 'succeeded', duration_s: (index + 1) * 10 + batch,
  })));
  assert.deepEqual(batchHistory(runs, rows, () => true, '').charts[1].series[0].durations, [12, 22, 32]);
  assert.deepEqual(summarize(runs, rows)[0].points.map(point => point.value), [25, 45, 65]);
});

const twoBatches = JSON.stringify({ batches: [1, 2] });
const history = (count: number, skips: (i: number) => boolean, batches: (i: number) => number[] = i => skips(i) ? [1, 2] : [1, 2, 3]) => {
  const runs: Run[] = Array.from({ length: count }, (_, i) => ({
    commit_sha: `${i}`, committed_at: i, subject: '', branch: 'main', workload: 'standard', ...(skips(i) ? { engine_config_json: twoBatches } : {}),
  }));
  const rows: Batch[] = runs.flatMap((run, i) => batches(i).map(batch => ({
    commit_sha: run.commit_sha, committed_at: run.committed_at, engine: 'spark', batch, status: 'succeeded',
    duration_s: batch === 1 ? 100 : 10 + i, peak_memory_mb: 50 * batch,
  })));
  return { runs, rows };
};

test('a history where no run plans Batch 3 reads as two batches with Batch 2 as the refresh', () => {
  const { runs, rows } = history(4, () => true);
  const { charts, refresh } = batchHistory(runs, rows, () => true, '');
  assert.deepEqual([charts.map(chart => chart.batch), refresh, batchLabel(refresh)], [[1, 2], [2], 'Batch 2']);
  assert.deepEqual(summarize(runs, rows)[0].points.map(point => point.value), [10, 11, 12, 13]);
  assert.deepEqual(summarize(runs, rows, 'memory')[0].points.map(point => point.value), [100, 100, 100, 100]);
});

test('a run that skipped Batch 3 by request has no combined refresh and stays out of comparable baselines', () => {
  const { runs, rows } = history(14, i => i >= 3 && i < 13);
  const third = batchHistory(runs, rows, () => true, '').charts.find(chart => chart.batch === 3)!;
  assert.deepEqual([third.skipped[3], third.series[0].durations[3], third.series[0].failures[3]], [true, undefined, undefined]);
  const points = summarize(runs, rows)[0].points;
  assert.deepEqual(points.map(point => [point.run.commit_sha, point.value]), [['0', 20], ['1', 22], ['2', 24], ['13', 46]]);
  assert.equal(points.at(-1)!.expected, 22);
  assert.deepEqual(summarize(runs, rows, 'memory')[0].points.map(point => point.run.commit_sha), ['0', '1', '2', '13']);
});

test('runs without a recorded request and no Batch 3 rows stay missing rather than skipped', () => {
  const { runs, rows } = history(2, () => false, () => [1, 2]);
  const { charts, refresh } = batchHistory(runs, rows, () => true, '');
  assert.deepEqual([charts.map(chart => chart.batch), refresh, charts[2].skipped], [[1, 2, 3], [2, 3], [false, false]]);
  assert.deepEqual(summarize(runs, rows)[0].points, []);
});
