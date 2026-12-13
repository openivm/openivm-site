import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row, Run } from './data.ts';
import { difference, historical, measurement, pairModels, timingIndex } from './query-metrics.ts';
import { toSnapshot } from './openivm/data/api.ts';
import { durationChange, modelCells } from './openivm/heatmap/metrics.ts';
import { runIdentity } from './data.ts';
import { displayMargin, engineTotal, pairedComparison } from './comparison.ts';
import { commitPath } from './openivm/app/routes.ts';
import { recordedRuntime, validationText } from './runtime-metadata.ts';

const run = (id: string, time = 1, other: Partial<Run> = {}): Run => ({
  commit_sha: id, committed_at: time, subject: '', branch: 'main', workload: 'tpc-di', scale_factor: 10, runner: 'runner-a', ...other,
});
const model = (r: Run, engine: string, value: number | null, extra: Row = {}): Row => ({
  commit_sha: r.commit_sha, committed_at: r.committed_at, engine, batch: 2, model_id: 'model.a',
  model_name: 'same display name', status: 'success', execution_time_s: value, ...extra,
});

test('ordinary runtime follows the selected engine without filling missing facts from another engine or flat fields', () => {
  const current = run('a', 1, {
    engine_runtime_json: JSON.stringify({
      spark: { versions: { spark: '4.1.0' }, config: { dbt_threads: 2 }, artifact_hashes: { runtime_image: `sha256:${'a'.repeat(64)}` },
        validation: { mode: 'not_applicable', status: 'not_applicable' } },
      'spark-openivm': { versions: { spark: '4.1.0' }, config: { dbt_threads: 4, openivm_validate: false },
        validation: { mode: 'digest', status: 'not_run' } },
      'duckdb-openivm': { config: { dbt_threads: 8 }, validation: { mode: 'exact', status: 'passed' } },
    }),
    engine_versions_json: JSON.stringify({ spark: '3.5.7', 'duckdb-openivm': 'legacy-should-not-fill' }),
    engine_config_json: '{"dbt_threads":99}', artifact_hashes_json: JSON.stringify({ native_bundle: `sha256:${'b'.repeat(64)}` }),
    validation_status: 'failed', validation_mode: 'exact',
  });
  const plain = recordedRuntime(current, 'spark'), ivm = recordedRuntime(current, 'spark-openivm'), duck = recordedRuntime(current, 'duckdb-openivm');
  assert.equal(plain.versions?.spark, '4.1.0');
  assert.equal(plain.legacyVersion, undefined);
  assert.equal(plain.validation?.status, 'not_applicable');
  assert.equal(ivm.config?.dbt_threads, 4);
  assert.equal(ivm.config?.openivm_validate, false);
  assert.equal(ivm.hashes, undefined);
  assert.equal(duck.versions, undefined);
  assert.equal(duck.legacyVersion, undefined);
  assert.equal(duck.hashes, undefined);
  assert.equal(duck.config?.dbt_threads, 8);
  assert.equal(recordedRuntime(current, 'missing').config, undefined);
  const sparkView = toSnapshot([current], [], [], 'spark', 'tpc-di', 10).runs[0];
  const duckView = toSnapshot([current], [], [], 'duckdb', 'tpc-di', 10).runs[0];
  assert.equal(sparkView.engine, 'spark-openivm');
  assert.equal(sparkView.parity_status, 'not_checked');
  assert.equal(duckView.engine, 'duckdb-openivm');
  assert.equal(duckView.parity_status, 'passed');
  assert.equal(sparkView.raw, duckView.raw);
  assert.equal(validationText('failed'), 'Recorded validation failed');
});

test('legacy engine versions only fill an absent engine entry, never a paired-shaped component map', () => {
  const legacy = run('a', 1, { engine_versions_json: '{"spark":"3.5.7","spark-openivm":"legacy"}' });
  assert.equal(recordedRuntime(legacy, 'spark').legacyVersion, '3.5.7');
  assert.equal(recordedRuntime(legacy, 'duckdb').legacyVersion, undefined);
  assert.equal(recordedRuntime({ ...legacy, engine_runtime_json: '{"spark":{}}' }, 'spark').legacyVersion, undefined);
  assert.equal(recordedRuntime({ ...legacy, engine_versions_json: '{"spark":"4.1.0","scala":"2.13.17"}' }, 'spark').legacyVersion, undefined);
});

test('paired flat facts stay authoritative and cannot describe an unmeasured vanilla engine', () => {
  const paired = run('a', 1, { engine_versions_json: '{"spark":"4.1.0","java":"21"}',
    engine_config_json: '{"dbt_threads":4}', validation_mode: 'digest', validation_status: 'not_run',
    engine_runtime_json: '{"spark-openivm":{"versions":{"spark":"wrong"},"validation":{"status":"passed"}}}' });
  const runtime = recordedRuntime(paired, 'spark-openivm', true);
  assert.equal(runtime.versions?.spark, '4.1.0');
  assert.equal(runtime.config?.dbt_threads, 4);
  assert.equal(runtime.validation?.status, 'not_run');
  assert.equal(recordedRuntime(paired, 'spark', true).versions, undefined);
});

test('malformed runtime metadata is explicit and never falls back to apparently valid legacy values', () => {
  for (const engine_runtime_json of ['{', '[]', '{"spark":null}', '{"spark":{"versions":[]}}']) {
    const runtime = recordedRuntime(run('a', 1, { engine_runtime_json, engine_versions_json: '{"spark":"legacy"}' }), 'spark');
    assert.ok(runtime.errors.length, engine_runtime_json);
    assert.equal(runtime.versions, undefined);
    assert.equal(runtime.legacyVersion, undefined);
  }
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
  assert.deepEqual(Object.keys(data.states.get('a')!), ['create', 'incremental', 'spark', 'batch3']);
  assert.equal(data.states.get('a')?.batch3.value, 12);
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

test('paired same-SHA executions retain separate batches, exact model IDs and the explicit main baseline', () => {
  const main = run('a'.repeat(40), 1, {
    comparison_id: '42.2', comparison_role: 'main', execution_id: '42.2.main', execution_order: 1,
    source_repo: 'openivm/openivm-spark', input_id: `sha256:${'b'.repeat(64)}`, config_id: `sha256:${'c'.repeat(64)}`,
  });
  const pr = { ...main, comparison_role: 'pr', execution_id: '42.2.pr', execution_order: 2 };
  const comparison = pairedComparison([pr, main], 'paired-comparison', '42.2')!;
  const models = [main, pr].flatMap((run, i) => [
    model(run, 'spark-openivm', [2, 5][i], { execution_id: run.execution_id, comparison_role: run.comparison_role }),
    model(run, 'spark-openivm', [8, 0][i], { execution_id: run.execution_id, comparison_role: run.comparison_role, model_id: 'model.b' }),
  ]);
  const batches = [main, pr].flatMap((run, i) => [1, 2, 3].map(batch => ({
    commit_sha: run.commit_sha, committed_at: run.committed_at, execution_id: run.execution_id,
    comparison_role: run.comparison_role, engine: 'spark-openivm', batch, status: 'succeeded', duration_s: batch * 10 + i,
  })));
  const snapshot = toSnapshot([pr, main], batches, models, 'spark', main.workload, 10, '', comparison);
  assert.deepEqual(snapshot.commits.map(commit => [commit.id, commit.sha, commit.label]), [
    [runIdentity(main), main.commit_sha, 'Main'], [runIdentity(pr), pr.commit_sha, 'PR'],
  ]);
  assert.deepEqual(snapshot.commits.map(commitPath), ['commit/execution%3A42.2.main', 'commit/execution%3A42.2.pr']);
  assert.deepEqual([...snapshot.totals.values()].map(total => total.value), [60, 63]);
  const decimalBatches = batches.filter(batch => batch.execution_id === main.execution_id)
    .map((batch, i) => ({ ...batch, duration_s: [.1, .2, .3][i] }));
  const decimalTotal = engineTotal(timingIndex(decimalBatches, [main], 'batch'), main);
  assert.equal(decimalTotal.value, .6);
  assert.deepEqual(decimalTotal.durations, [.1, .2, .3]);
  assert.ok(snapshot.runs.every(run => !run.ambiguous));
  assert.ok([...snapshot.phases.get(main.workload)!.values()].every(phases => phases.spark === undefined));
  const query = snapshot.models.find(model => model.id === 'model.a')!;
  const cells = modelCells(query, snapshot.commits, 'history', false, 'incremental', snapshot.comparison!.main);
  assert.deepEqual(cells.map(cell => [cell.seconds, cell.reference]), [[2, 2], [5, 2]]);
  assert.equal(snapshot.models.find(model => model.id === 'model.b')?.samples.get(runIdentity(pr))?.incremental?.seconds, 0);
  assert.throws(() => pairedComparison([main, { ...pr, input_id: `sha256:${'d'.repeat(64)}` }], 'paired-comparison'), /input_id/);
  assert.throws(() => pairedComparison([main, { ...pr, execution_id: main.execution_id }], 'paired-comparison'), /distinct/);
});

test('execution joins never fall back to SHA for missing IDs, conflicting roles or duplicate records', () => {
  const r = run('same-sha', 1, { execution_id: '42.2.main', comparison_role: 'main' });
  const legacy = model(r, 'spark-openivm', 9);
  const valid = { ...legacy, execution_id: r.execution_id, comparison_role: r.comparison_role };
  const get = (rows: Row[]) => measurement(timingIndex(rows, [r], 'model'), r, 'spark-openivm', 2, 'model.a');
  assert.equal(get([legacy]).state, 'missing');
  assert.equal(get([{ ...valid, comparison_role: 'pr' }]).state, 'ambiguous');
  assert.equal(get([valid, valid]).state, 'ambiguous');
  assert.equal(get([{ ...valid, execution_id: '42.1.main' }]).state, 'missing');
  const batches = [1, 2].map(batch => ({ ...valid, batch, status: 'succeeded', duration_s: 0 }));
  assert.equal(engineTotal(timingIndex(batches, [r], 'batch'), r).state, 'missing');
});

test('single-pass display margins use both strict thresholds and retain zero-reference uncertainty', () => {
  assert.equal(displayMargin(5, 6), 'Within display margin');
  assert.equal(displayMargin(10, 11.5), 'Within display margin');
  assert.equal(displayMargin(5, 6.01), 'Slower beyond display margin');
  assert.equal(displayMargin(5, 3.99), 'Faster beyond display margin');
  assert.equal(displayMargin(20, 25, 5), 'Within display margin');
  assert.equal(displayMargin(20, 25.01, 5), 'Slower beyond display margin');
  assert.equal(displayMargin(0, 5), 'No comparable percentage');
  assert.equal(displayMargin(5, undefined), 'No comparable percentage');
  for (const candidate of [12.65, 9.35]) {
    const raw = difference({ state: 'ok', value: candidate, note: '' }, { state: 'ok', value: 11, note: '' });
    assert.ok(Math.abs(raw.percent!) > 15, 'Exercise binary rounding beyond the exact decimal boundary');
    assert.equal(displayMargin(11, candidate), 'Within display margin');
  }
  assert.equal(displayMargin(11, 12.650000000001), 'Slower beyond display margin');
  assert.equal(displayMargin(11, 9.349999999999), 'Faster beyond display margin');
  assert.equal(displayMargin([20, 20, 20], [23, 23, 23], 5), 'Within display margin');
  assert.equal(displayMargin([20, 20, 20], [23, 23, 23.000000000000004], 5), 'Slower beyond display margin');
  assert.equal(displayMargin([20, 20, 20], [17, 17, 16.999999999999996], 5), 'Faster beyond display margin');
});
