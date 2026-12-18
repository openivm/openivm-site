import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { loadSparkHistory, position } from './spark-history.ts';
import type { Row, Run } from './data.ts';
import { move, runDiff } from './diff.ts';
import { toSnapshot } from './openivm/data/api.ts';
import { pairedComparison } from './comparison.ts';

const engine = 'spark-openivm';
const run = (role: string, batches?: number[]): Run => ({
  commit_sha: 'a'.repeat(40), committed_at: 1, subject: '', branch: 'main', workload: 'tpc-di', scale_factor: 10, runner: 'runner-a',
  comparison_id: '7.1', comparison_role: role, execution_id: `7.1.${role}`, execution_order: role === 'main' ? 1 : 2,
  input_id: `sha256:${'b'.repeat(64)}`, config_id: `sha256:${'c'.repeat(64)}`,
  ...batches && { engine_config_json: JSON.stringify({ dbt_threads: 4, batches }) },
});
const rowsFor = (r: Run, batches: number[], seconds: (batch: number) => number) => ({
  batch: batches.map((batch): Row => ({ commit_sha: r.commit_sha, committed_at: r.committed_at, execution_id: r.execution_id, comparison_role: r.comparison_role,
    engine, batch, status: 'succeeded', duration_s: seconds(batch) })),
  model: batches.map((batch): Row => ({ commit_sha: r.commit_sha, committed_at: r.committed_at, execution_id: r.execution_id, comparison_role: r.comparison_role,
    engine, batch, model_id: 'model.q', model_name: 'q', status: 'success', execution_time_s: seconds(batch) / 10 })),
});
const diffOf = (a: Run, aBatches: number[], b: Run, bBatches: number[]) => {
  const x = rowsFor(a, aBatches, batch => batch * 10), y = rowsFor(b, bBatches, batch => batch * 10 + 1);
  return runDiff([a, b], [...x.batch, ...y.batch], [...x.model, ...y.model], a, b, engine);
};

test('a recorded two-batch plan reads as a two-batch benchmark with no Batch 3 shells', () => {
  const diff = diffOf(run('main', [1, 2]), [1, 2], run('pr', [1, 2]), [1, 2]);
  assert.deepEqual(diff.batches, [1, 2]);
  assert.deepEqual(diff.scopes.map(scope => scope.label), ['Batch 1', 'Batch 2']);
  assert.deepEqual([diff.e2e.label, diff.e2e.a.value, diff.e2e.b.value], ['Timed E2E · Batch 1 + 2', 30, 32]);
  assert.equal(diff.note, 'Batch 3 skipped by request in both runs.');
  assert.deepEqual(diff.queries.map(query => query.batch), [1, 2]);
});

test('a run that skipped Batch 3 by request is compared over the shared scope and says so', () => {
  const diff = diffOf(run('main'), [1, 2, 3], run('pr', [1, 2]), [1, 2]);
  assert.deepEqual([diff.plans.a, diff.plans.b, diff.batches], [[1, 2, 3], [1, 2], [1, 2]]);
  assert.deepEqual([diff.e2e.label, diff.e2e.direction, diff.e2e.delta], ['Shared-scope total · Batch 1 + 2', 'slower', 2]);
  const b3 = diff.scopes.find(scope => scope.batch === 3)!;
  assert.deepEqual([b3.only, b3.direction, b3.a.value, b3.note], ['a', 'unpaired', 30, 'Batch 3 skipped by request in run B; not compared']);
  assert.match(diff.note!, /cover only Batch 1 \+ 2/);
  assert.ok(diff.queries.every(query => query.batch !== 3));
});

test('Batch 3 absent without a recorded request stays missing and never shortens E2E', () => {
  const diff = diffOf(run('main'), [1, 2, 3], run('pr'), [1, 2]);
  assert.deepEqual(diff.batches, [1, 2, 3]);
  assert.equal(diff.e2e.label, 'Timed E2E · Batch 1 + 2 + 3');
  assert.deepEqual([diff.e2e.direction, diff.e2e.b.state], ['unpaired', 'missing']);
  const b3 = diff.scopes.find(scope => scope.batch === 3)!;
  assert.deepEqual([b3.only, b3.direction, b3.b.state], [undefined, 'unpaired', 'missing']);
  const requested = diffOf(run('main', [1, 2]), [1, 2], run('pr', [1, 2]), [1]);
  assert.deepEqual([requested.e2e.direction, requested.scopes[1].b.state], ['unpaired', 'missing'], 'A requested batch with no rows is incomplete');
});

test('moves report every nonzero difference and keep zero baselines without a percentage', () => {
  const ok = (value: number) => ({ state: 'ok' as const, value, note: '' });
  assert.deepEqual(move(ok(10), ok(10.001)).direction, 'slower');
  assert.deepEqual(move(ok(10), ok(10)).direction, 'unchanged');
  const zero = move(ok(0), ok(1));
  assert.deepEqual([zero.direction, zero.delta, zero.percent, zero.zeroBaseline], ['slower', 1, undefined, true]);
});

test('paired snapshot drops Batch 3 series and sums only planned batches', () => {
  const main = run('main', [1, 2]), pr = run('pr', [1, 2]);
  const x = rowsFor(main, [1, 2], batch => batch * 10), y = rowsFor(pr, [1, 2], batch => batch * 10 + 1);
  const comparison = pairedComparison([main, pr], 'paired-comparison', '7.1')!;
  const snapshot = toSnapshot([main, pr], [...x.batch, ...y.batch], [...x.model, ...y.model], 'spark', main.workload, 10, '', comparison);
  assert.deepEqual([snapshot.batches, snapshot.totalBatches], [[1, 2], [1, 2]]);
  assert.deepEqual([...snapshot.totals.values()].map(total => total.value), [30, 32]);
  assert.equal(snapshot.states.get(snapshot.commits[0].id)?.batch3.state, 'skipped');
  assert.equal(snapshot.models[0].samples.get(snapshot.commits[0].id)?.batch3?.status, 'skipped');
});

test('history is pinned to the exact public pair and bytes, not just the shared commit SHA', async t => {
  const current = (role: string) => ({ ...run(role, [1, 2]), source_repo: 'openivm/openivm-spark', started_at: Date.parse('2026-01-06T12:00:00Z') });
  const main = current('main'), pr = current('pr');
  const pair = pairedComparison([main, pr], 'paired-comparison')!;
  const batches = [...rowsFor(main, [1, 2], () => 12).batch, ...rowsFor(pr, [1, 2], () => 14).batch];
  const root = 'https://ivmbench.blob.core.windows.net/parquet-openivm-spark';
  const dataset = { source: `${root}/${pr.commit_sha}.parquet`, digest: async () => 'd'.repeat(64) };
  const sample = (day: number) => ({ execution_id: `${day}.1.main`, commit_sha: main.commit_sha,
    started_at: `2026-01-0${day}T12:00:00Z`, b1_s: 10, b2_s: day === 1 ? 10 : 0 });
  const base = { schema: 'openivm.spark-main-history/1', comparison_id: pair.id, main_sha: main.commit_sha,
    pr_sha: pr.commit_sha, parquet_sha256: await dataset.digest(), samples: [sample(2), sample(1)], bounds: { b1: null, b2: null } };
  let text = '';
  const requests = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, `${root}/${pr.commit_sha}.7.1.history.json`);
    assert.equal(init.credentials, 'omit');
    return new Response(text);
  });
  function load(changes = {}, data = dataset.source, expected?: string) {
    text = JSON.stringify({ ...base, ...changes }) + '\n';
    const history = expected ?? createHash('sha256').update(text).digest('hex');
    return loadSparkHistory(new URLSearchParams({ data, history }), { ...dataset, source: data }, pair, batches, new AbortController().signal);
  }
  await assert.rejects(load({}, 'https://example.org/other.parquet'), /published Spark/);
  await assert.rejects(load({}, dataset.source, 'https://example.org/history.json'), /digest/);
  assert.equal(requests.mock.callCount(), 0);
  const history = await load();
  assert.deepEqual(history.samples.map(point => point.id), ['1.1.main', '2.1.main']);
  assert.deepEqual([history.main.b1, history.pr.b1, position(history.pr.b1, history.bounds.b1)], [12, 14, undefined]);
  await assert.rejects(load({}, dataset.source, createHash('sha256').update(text.trim()).digest('hex')), /SHA-256 mismatch/);
  await assert.rejects(load({ comparison_id: '7.2' }), /executions/);
  await assert.rejects(load({ parquet_sha256: 'e'.repeat(64) }), /Parquet bytes/);
  await assert.rejects(load({ samples: [sample(1), sample(1)] }), /repeated/);
  await assert.rejects(load({ samples: [{ ...sample(2), b2_s: '10' }] }), /Invalid/);
  await assert.rejects(load({ samples: [sample(6)] }), /prior/);

  const samples = [1, 2, 3, 4, 5].map(sample);
  const limits = { b1: { lower_s: 10, mean_s: 10, upper_s: 10 }, b2: { lower_s: 0, mean_s: 2, upper_s: 2 + 2 * Math.sqrt(20) } };
  await assert.rejects(load({ samples }), /bounds/);
  await assert.rejects(load({ bounds: limits }), /bounds/);
  await assert.rejects(load({ samples, bounds: { ...limits, b1: { lower_s: 100, mean_s: 100, upper_s: 100 } } }), /B1 bounds/);
  await assert.rejects(load({ samples, bounds: { ...limits, b2: { ...limits.b2, upper_s: 10 } } }), /B2 bounds/);
  const { bounds } = await load({ samples, bounds: limits });
  assert.deepEqual([9, 10, 11].map(value => position(value, bounds.b1)), ['fast', 'within', 'high']);
  assert.deepEqual([0, 10.5, limits.b2.upper_s, 11].map(value => position(value, bounds.b2)), ['within', 'within', 'within', 'high']);
});
