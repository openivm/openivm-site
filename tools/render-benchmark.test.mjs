import test from 'node:test';
import assert from 'node:assert/strict';
import { exportRequest, verifyIdentity } from './render-benchmark.mjs';

const main = 'a'.repeat(40), pr = 'b'.repeat(40), renderer = 'c'.repeat(40);
const etag = '"snapshot-1"';
const flags = {
  view: 'diff',
  url: 'https://openivm.org/benchmark/?data=https%3A%2F%2Fexample.com%2Fpair.parquet#openivm/diff?a=execution%3A42.1.main&b=execution%3A42.1.pr&sf=100',
  'expected-main-execution-id': '42.1.main', 'expected-main-sha': main,
  'expected-pr-execution-id': '42.1.pr', 'expected-pr-sha': pr,
  'expected-parquet-sha256': 'd'.repeat(64), output: '/tmp/diff.png', receipt: '/tmp/diff.json',
};
const state = {
  status: 'ready', view: 'diff', layout: 'full', 'a-role': 'main', 'a-execution-id': '42.1.main', 'a-sha': main,
  'b-role': 'pr', 'b-execution-id': '42.1.pr', 'b-sha': pr, 'comparison-id': '42.1', etag, 'renderer-sha': renderer,
};

test('diff attests both selected executions, including distinct runs of the same commit', () => {
  const request = exportRequest(flags);
  verifyIdentity(request, state, flags.url, etag, renderer);
  const sameCommit = exportRequest({ ...flags, 'expected-pr-sha': main });
  verifyIdentity(sameCommit, { ...state, 'b-sha': main }, flags.url, etag, renderer);
  for (const [field, value] of [
    ['a-role', 'pr'], ['a-execution-id', 'other'], ['a-sha', pr],
    ['b-role', 'main'], ['b-execution-id', 'other'], ['b-sha', main],
    ['view', 'overview'], ['comparison-id', ''], ['etag', '"changed"'],
    ['renderer-sha', main], ['status', 'loading'],
  ]) {
    assert.throws(() => verifyIdentity(request, { ...state, [field]: value }, flags.url, etag, renderer), undefined, field);
  }
});

test('history requires matching CLI, document query and verified shell identity throughout export', () => {
  const hash = 'e'.repeat(64);
  const url = flags.url.replace('#openivm', `&history=${hash}#openivm`);
  const values = { ...flags, url, 'expected-history-sha256': hash };
  const request = exportRequest(values);
  const verified = { ...state, 'history-sha256': hash };
  verifyIdentity(request, verified, url, etag, renderer);
  assert.throws(() => exportRequest({ ...flags, url }), /history/);
  assert.throws(() => exportRequest({ ...values, url: flags.url }), /history/);
  assert.throws(() => exportRequest({ ...values, url: url.replace('#openivm', `&history=${hash}#openivm`) }), /history/);
  assert.throws(() => exportRequest({ ...values, 'expected-history-sha256': hash.toUpperCase() }), /history/);
  assert.throws(() => verifyIdentity(request, state, url, etag, renderer), /history/);
  assert.throws(() => verifyIdentity(request, { ...verified, 'comparison-id': '42.2' }, url, etag, renderer), /history/);
  assert.throws(() => verifyIdentity(request, verified, url.replace(hash, 'f'.repeat(64)), etag, renderer), /history/);
  assert.throws(() => verifyIdentity(exportRequest(flags), verified, flags.url, etag, renderer), /history/);
});

test('compact diff scope must agree in CLI, route and native selection', () => {
  const url = flags.url + '&layout=compact';
  const compact = exportRequest({ ...flags, layout: 'compact', url });
  verifyIdentity(compact, { ...state, layout: 'compact' }, url, etag, renderer);
  assert.throws(() => exportRequest({ ...flags, layout: 'compact' }));
  assert.throws(() => exportRequest({ ...flags, url }));
  assert.throws(() => exportRequest({ ...flags, layout: 'compact', url: url + '&layout=full' }));
  assert.throws(() => verifyIdentity(compact, state, url, etag, renderer), /layout/);
});

test('diff rejects ambiguous selection and route/source changes before or after download', () => {
  for (const patch of [
    { 'expected-main-sha': 'short' }, { 'expected-pr-execution-id': '42.1.main' },
    { 'expected-role': 'pr' }, { view: 'unknown' },
    { url: flags.url.replace('a=execution%3A42.1.main', 'a=execution%3A42.1.pr') },
    { url: flags.url.replace('#openivm/diff', '#openivm/overview') },
    { url: flags.url + '&b=execution%3A42.1.pr' },
    { url: flags.url.replace('#openivm', '&data=https://example.com/other.parquet#openivm') },
  ]) assert.throws(() => exportRequest({ ...flags, ...patch }));
  const request = exportRequest(flags);
  for (const url of [
    flags.url.replace('pair.parquet', 'other.parquet'),
    flags.url.replace('#openivm', '&data=https://example.com/other.parquet#openivm'),
    flags.url.replace('sf=100', 'sf=10'), flags.url.replace('#openivm/diff', '#openivm/overview'),
  ]) assert.throws(() => verifyIdentity(request, state, url, etag, renderer));
});

test('legacy Overview invocation retains single-role identity checks', () => {
  const { view, 'expected-main-execution-id': _mi, 'expected-main-sha': _ms,
    'expected-pr-execution-id': _pi, 'expected-pr-sha': _ps, ...common } = flags;
  const values = { ...common, url: flags.url.split('#')[0] + '#openivm/overview?sf=100&role=pr',
    'expected-role': 'pr', 'expected-execution-id': '42.1.pr', 'expected-sha': pr };
  const request = exportRequest(values);
  const legacy = { status: 'ready', role: 'pr', 'execution-id': '42.1.pr', sha: pr,
    'comparison-id': '42.1', etag, 'renderer-sha': renderer };
  verifyIdentity(request, legacy, values.url, etag, renderer);
  assert.throws(() => verifyIdentity(request, { ...legacy, role: 'main' }, values.url, etag, renderer));
});
