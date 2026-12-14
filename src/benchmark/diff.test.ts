import assert from 'node:assert/strict';
import { test } from 'node:test';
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
