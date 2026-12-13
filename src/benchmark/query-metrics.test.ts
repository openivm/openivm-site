import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row, Run } from './data.ts';
import { difference, historical, measurement, pairModels, timingIndex } from './query-metrics.ts';

const run = (id: string, time = 1, other: Partial<Run> = {}): Run => ({
  commit_sha: id, committed_at: time, subject: '', branch: 'main', workload: 'tpc-di', scale_factor: 10, runner: 'runner-a', ...other,
});
const model = (r: Run, engine: string, value: number | null, extra: Row = {}): Row => ({
  commit_sha: r.commit_sha, committed_at: r.committed_at, engine, batch: 2, model_id: 'model.a',
  model_name: 'same display name', status: 'success', execution_time_s: value, ...extra,
});

test('pairs exact identities in the same scope, not names, batches, workloads or scales', () => {
  const current = run('a'), other = run('b', 2, { workload: 'other' }), scaled = run('c', 3, { scale_factor: 100 });
  const runs = [current, other, scaled];
  const rows = [model(current, 'spark', 10), model(current, 'spark-openivm', 4),
    model(current, 'spark', 20, { model_id: 'model.b' }),
    model(current, 'spark-openivm', 999, { model_id: 'model.c', batch: 3 }),
    model(other, 'spark-openivm', 99, { model_id: 'other' }), model(scaled, 'spark', 99, { model_id: 'scaled' })];
  const index = timingIndex(rows, runs, 'model');
  const pairs = pairModels(index, rows, runs, current, 'spark', 'spark-openivm', 2);
  assert.deepEqual(pairs.map(p => [p.id, p.delta, p.percent, p.candidate.state]), [
    ['model.a', -6, -60, 'ok'], ['model.b', undefined, undefined, 'missing'],
  ]);
  assert.equal(measurement(index, { ...current, scale_factor: 100 }, 'spark', 2, 'model.a').state, 'missing');
});

test('keeps measured zeros, unsuccessful rows and missing observations distinct', () => {
  const r = run('a');
  const rows = [
    model(r, 'zero', 0), model(r, 'fast', 2), model(r, 'failed', 100, { status: 'error' }),
    model(r, 'skipped', 5, { status: 'skipped' }), model(r, 'not-run', 5, { status: 'not_run' }),
    model(r, 'null', null), model(r, 'negative', -1), model(r, 'wrong-status', 4, { status: 'succeeded' }),
  ];
  const index = timingIndex(rows, [r], 'model');
  const get = (engine: string) => measurement(index, r, engine, 2, 'model.a');
  assert.deepEqual(difference(get('fast'), get('zero')), { delta: 2, percent: undefined });
  assert.deepEqual(difference(get('zero'), get('fast')), { delta: -2, percent: -100 });
  assert.deepEqual(['failed', 'skipped', 'not-run', 'null', 'negative', 'absent', 'wrong-status'].map(e => [get(e).state, get(e).value]),
    [['failed', undefined], ['skipped', undefined], ['not_run', undefined], ['unavailable', undefined], ['unavailable', undefined], ['missing', undefined], ['unavailable', undefined]]);
});

test('does not choose a measurement when run attempts or measurement identities are ambiguous', () => {
  const r = run('a'), row = model(r, 'spark', 1);
  assert.equal(measurement(timingIndex([row, { ...row, execution_time_s: 2 }], [r], 'model'), r, 'spark', 2, 'model.a').state, 'ambiguous');
  assert.equal(measurement(timingIndex([row], [r, { ...r, runner: 'runner-b' }], 'model'), r, 'spark', 2, 'model.a').state, 'ambiguous');
  assert.equal(measurement(timingIndex([{ ...row, committed_at: 999 }], [r], 'model'), r, 'spark', 2, 'model.a').state, 'ambiguous');
});

test('history preserves failed previous baselines and excludes current/failed/other scope from trailing median', () => {
  const runs = [run('a', 1), run('b', 2), run('c', 3, { workload: 'other' }), run('d', 4), run('e', 5), run('f', 6, { scale_factor: 100 }), run('g', 7)];
  const rows = runs.map((r, i) => model(r, 'spark', [2, 4, 999, 0, 100, 999, 8][i], i === 4 ? { status: 'error' } : {}));
  const index = timingIndex(rows, runs, 'model');
  const previous = historical(index, runs, runs[6], 'spark', '', 2, 'model.a', 'previous');
  assert.equal(previous.baseline?.state, 'failed');
  assert.equal(previous.percent, undefined);
  const trailing = historical(index, runs, runs[6], 'spark', '', 2, 'model.a', 'median');
  assert.equal(trailing.baseline?.value, 2);
  assert.equal(trailing.delta, 6);
  assert.equal(trailing.percent, 300);
  assert.equal(historical(index, [runs[6]], runs[6], 'spark', '', 2, 'model.a', 'median').baseline, undefined);
});

test('batch wall time and failures are independent of model observations', () => {
  const r = run('a');
  const rows: Row[] = [{ commit_sha: 'a', committed_at: 1, engine: 'spark', batch: 2, status: 'succeeded', duration_s: 20 },
    { commit_sha: 'a', committed_at: 1, engine: 'spark-openivm', batch: 2, status: 'failed', duration_s: 900, error_message: 'Worker exited' }];
  const index = timingIndex(rows, [r], 'batch');
  assert.equal(measurement(index, r, 'spark', 2).value, 20);
  assert.deepEqual(measurement(index, r, 'spark-openivm', 2), { state: 'failed', row: rows[1], note: 'failed: Worker exited' });
  assert.deepEqual(difference(measurement(index, r, 'spark-openivm', 2), measurement(index, r, 'spark', 2)), {});
});
