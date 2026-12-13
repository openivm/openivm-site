import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row, Run } from './data.ts';
import { difference, historical, measurement, pairModels, timingIndex } from './query-metrics.ts';
import { toSnapshot } from './openivm/data/api.ts';
import { durationChange, modelCells } from './openivm/heatmap/metrics.ts';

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

test('reference UI adapter keeps real engine batches, exact model identity and unknown provenance', () => {
  const r = run('a');
  const models = [model(r, 'spark', 10), model(r, 'spark-openivm', 2, { rows_affected: 9000n, layer: 'gold', resource_type: 'model' }),
    model(r, 'spark-openivm', 8, { batch: 1 }), model(r, 'spark', 999, { batch: 3 }),
    model(r, 'spark-openivm', 1.25, { batch: 3 }), model(r, 'duckdb-openivm', 55, { batch: 3 }),
    model(r, 'spark', 5, { model_id: 'model.other' })];
  const batch = (engine: string, batch: number, duration_s: number) => ({ commit_sha: r.commit_sha, committed_at: r.committed_at, engine, batch, duration_s, status: 'succeeded' });
  const data = toSnapshot([r], [batch('spark', 2, 100), batch('spark-openivm', 2, 30), batch('spark', 3, 999),
    batch('spark-openivm', 3, 12), batch('duckdb-openivm', 3, 4)], models, 'spark', r.workload, 10);
  const point = data.models.find(m => m.id === 'model.a')!.samples.get('a')!;
  assert.deepEqual([point.create?.seconds, point.incremental?.seconds, point.batch3?.seconds, point.spark?.seconds], [8, 2, 1.25, 10]);
  assert.equal(data.phases.get(r.workload)?.get('a')?.incremental, 30);
  assert.equal(data.phases.get(r.workload)?.get('a')?.spark, 100);
  assert.deepEqual(Object.keys(data.states.get('a')!), ['create', 'incremental', 'spark']);
  assert.equal(point.incremental?.kind, 'gold / model');
  for (const field of ['rows', 'bytes', 'materialization', 'compile', 'parity_status', 'mode'] as const) assert.equal(point.incremental?.[field], undefined);
  assert.equal(data.models.find(m => m.id === 'model.other')?.samples.get('a')?.incremental?.status, 'missing');
});

test('model detail Batch 3 uses exact model execution time and preserves unavailable states', () => {
  const r = run('a'), other = run('b', 2);
  const batch3 = (value: number | null, extra: Row = {}) => model(r, 'duckdb-openivm', value, { batch: 3, ...extra });
  const batches: Row[] = [{ commit_sha: r.commit_sha, committed_at: r.committed_at, engine: 'duckdb-openivm',
    batch: 3, duration_s: 999, status: 'succeeded' }];
  const context = [model(r, 'duckdb-openivm', 10), batch3(777, { model_id: 'model.other' }),
    model(other, 'duckdb-openivm', 888, { batch: 3 })];
  const cases: [Row[], string, number | undefined][] = [
    [[batch3(8, { engine: 'spark-openivm' }), batch3(2, { engine: 'duckdb' })], 'missing', undefined],
    [[batch3(0)], 'success', 0],
    [[batch3(12, { status: 'failed' })], 'failed', undefined],
    [[batch3(null)], 'unavailable', undefined],
    [[batch3(2), batch3(4)], 'ambiguous', undefined],
    [[batch3(2, { committed_at: 999 })], 'ambiguous', undefined],
  ];
  for (const [rows, state, value] of cases) {
    const data = toSnapshot([r, other], batches, [...context, ...rows], 'duckdb', r.workload, 10);
    const sample = data.models.find(model => model.id === 'model.a')!.samples;
    assert.deepEqual([sample.get('a')?.batch3?.status, sample.get('a')?.batch3?.seconds], [state, value]);
    assert.equal(sample.get('b')?.batch3?.seconds, 888);
    assert.equal(data.models.find(model => model.id === 'model.other')?.samples.get('a')?.batch3?.seconds, 777);
  }
  const rows = [batch3(2)];
  assert.equal(toSnapshot([r], batches, rows, 'duckdb', r.workload, 100).models.length, 0);
  assert.equal(toSnapshot([r], batches, rows, 'duckdb', 'other', 10).models.length, 0);
  const ambiguous = toSnapshot([r, { ...r, runner: 'another-runner' }], batches, rows, 'duckdb', r.workload, 10, 'runner-a');
  assert.equal(ambiguous.models[0].samples.get('a')?.batch3?.status, 'ambiguous');
});

test('model bar baseline is ordinary-engine Batch 2, independent of OpenIVM and batch wall time', () => {
  const r = run('a');
  const ordinary = (seconds: number, extra: Row = {}) => model(r, 'spark', seconds, extra);
  const models = [model(r, 'spark-openivm', 2, { batch: 1 }), model(r, 'spark-openivm', 1),
    model(r, 'spark-openivm', .5, { batch: 3 }), ordinary(99, { batch: 3 }),
    model(r, 'duckdb', 77), ordinary(88, { model_id: 'model.other' })];
  const batches: Row[] = [{ commit_sha: r.commit_sha, committed_at: r.committed_at,
    engine: 'spark', batch: 2, duration_s: 999, status: 'succeeded' }];
  const cases: [Row[], string, number | undefined][] = [
    [[ordinary(6)], 'success', 6], [[ordinary(0)], 'success', 0], [[], 'missing', undefined],
    [[ordinary(6, { status: 'failed' })], 'failed', undefined],
    [[ordinary(6), ordinary(7)], 'ambiguous', undefined],
  ];
  for (const [baseline, status, seconds] of cases) {
    const snapshot = toSnapshot([r], batches, [...models, ...baseline], 'spark', r.workload, 10);
    const sample = snapshot.models.find(model => model.id === 'model.a')!.samples.get(r.commit_sha)!;
    assert.deepEqual([sample.create?.seconds, sample.incremental?.seconds, sample.batch3?.seconds, sample.spark?.seconds],
      [2, 1, .5, seconds]);
    assert.equal(sample.spark?.status, status);
  }
});

test('reference UI adapter exposes ambiguous, failed, zero-reference and recorded execution states', () => {
  const r = run('a');
  const rows = [model(r, 'duckdb', 0), model(r, 'duckdb-openivm', 2, { incremental: false }),
    model(r, 'duckdb-openivm', 5, { model_id: 'failed', status: 'error' }),
    model(r, 'duckdb-openivm', 1, { model_id: 'duplicate' }), model(r, 'duckdb-openivm', 3, { model_id: 'duplicate' })];
  const data = toSnapshot([r], [], rows, 'duckdb', r.workload, 10);
  const measured = data.models.find(m => m.id === 'model.a')!;
  assert.equal(measured.samples.get('a')?.incremental?.mode, 'not_incremental');
  assert.deepEqual(durationChange(0, 2), { change: 2, percent: undefined });
  assert.equal(modelCells(measured, data.commits, 'speedup', false, 'incremental')[0].score, undefined);
  assert.deepEqual(data.models.filter(m => m.id !== 'model.a').map(m => [m.id, m.samples.get('a')?.incremental?.status, m.samples.get('a')?.incremental?.seconds]),
    [['failed', 'failed', undefined], ['duplicate', 'ambiguous', undefined]]);
  const ambiguous = toSnapshot([r, { ...r, runner: 'another-runner' }], [], rows, 'duckdb', r.workload, 10, 'runner-a');
  assert.equal(ambiguous.models[0].samples.get('a')?.incremental?.status, 'ambiguous');
  assert.equal(ambiguous.runs[0].ambiguous, true);
});
