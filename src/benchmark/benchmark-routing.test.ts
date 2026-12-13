import assert from 'node:assert/strict';
import test from 'node:test';
import { benchmarkHref, benchmarkRoute } from './benchmark-routing.ts';

test('legacy All routes retain filters and candidate links stay on All overview', () => {
  assert.equal(benchmarkRoute('/benchmark/', '#commits?scale=100&commit=abc&batch=2').hash, '#all/commits?scale=100&commit=abc&batch=2');
  assert.equal(benchmarkRoute('/benchmark/', '#overview?candidate=feldera&reference=spark&scale=100').hash, '#all/overview?scale=100');
});

test('legacy OpenIVM query paths preserve escaped workload and query identities', () => {
  const hash = '#/query/tpc-di%2Fstandard%2Fsf100/model.tpcdi.fact_trade?sf=100&family=duckdb';
  const route = benchmarkRoute('/benchmark/openivm/', hash);
  assert.equal(route.hash, '#openivm/query/tpc-di%2Fstandard%2Fsf100/model.tpcdi.fact_trade?sf=100&family=duckdb');
  assert.equal(benchmarkRoute('/benchmark/', route.hash).hash, route.hash);
});

test('engine switches and shared Data translate scale without losing view-specific parameters', () => {
  assert.equal(benchmarkHref('openivm', 'heatmap', new URLSearchParams('scale=100&family=duckdb'), 100), '#openivm/heatmap?family=duckdb&sf=100');
  assert.equal(benchmarkHref('all', 'engines', new URLSearchParams('sf=100&engine=spark'), 100), '#all/engines?engine=spark&scale=100');
  assert.equal(benchmarkHref('data', '', new URLSearchParams('view=openivm'), 100), '#data?view=openivm&scale=100');
  assert.equal(benchmarkHref('all', 'overview', new URLSearchParams('sf=100'), 10), '#all/overview');
});
