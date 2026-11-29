import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { asyncBufferFromFile, parquetMetadataAsync } from 'hyparquet';
import { epoch, openDataset, parquetLayout, planGroups, scopeDataset, validate } from './data.ts';
import type { Run } from './data.ts';

const read = async (name: string) => parquetMetadataAsync(await asyncBufferFromFile(`.benchmark-fixtures/${name}`));

test('validates fixture and rejects incompatible version and physical types', async () => {
  const good = await read('one-commit.parquet');
  assert.equal(validate(good).panels.size, 7);
  const optional = structuredClone(good);
  optional.schema.find(f => f.name === 'window_functions')!.type = 'DOUBLE';
  assert.equal(validate(optional).panels.has('operator'), false);
  const invalid = await read('incompatible.parquet');
  assert.throws(() => validate(invalid), /expected Parquet contract v1/);
  good.schema.find(f => f.name === 'duration_s')!.type = 'INT32';
  assert.throws(() => validate(good), /engine_batch.duration_s must be DOUBLE/);
});

test('prunes by section and commit date but keeps groups without usable statistics', async () => {
  const meta = await read('_server.parquet');
  const bounds = planGroups(meta, 'engine_batch', { since: Date.UTC(2026, 10, 12) });
  const runRows = validate(meta).counts.get('run');
  assert.deepEqual(bounds, [{ start: runRows, end: runRows! + 24 * 24 }]);
  assert.equal(planGroups(meta, 'model', { at: Date.UTC(2025, 0, 1) }).length, 0);
  const section = meta.row_groups[0].columns.find(c => c.meta_data?.path_in_schema[0] === 'section')!;
  section.meta_data!.statistics = undefined;
  assert.equal(planGroups(meta, 'model')[0].start, 0);
  assert.equal(epoch(new Date(12345)), epoch(12345n));
  assert.ok(Number.isNaN(epoch(2n ** 55n)));
});

test('Parquet map counts compressed data, not index or footer gaps', async () => {
  const file = await asyncBufferFromFile('.benchmark-fixtures/one-commit.parquet');
  const metadata = await parquetMetadataAsync(file);
  const layout = parquetLayout(metadata, file.byteLength);
  const batch = layout.groups.find(group => group.section === 'engine_batch')!;
  const group = metadata.row_groups[batch.id - 1];
  assert.equal(batch.bytes, group.columns.reduce((sum,c) => sum + Number(c.meta_data?.total_compressed_size ?? 0), 0));
  assert.ok(batch.spans.every(span => span.end <= layout.footer.start));
  assert.equal(layout.footer.end, file.byteLength);
});

test('optional failure messages load from real Parquet while legacy files remain supported', async () => {
  const fixture = new File([await readFile('.benchmark-fixtures/failures.parquet')], 'failures.parquet');
  const data = await openDataset(fixture, () => {});
  const rows = await data.read('engine_batch', {}, ['status', 'duration_s', 'error_message']);
  const failure = rows.find(row => row.status === 'failed');
  assert.equal(failure?.duration_s, null);
  assert.equal(failure?.error_message, 'Connection refused while opening the source snapshot.');

  const legacy = new File([await readFile('.benchmark-fixtures/one-commit.parquet')], 'one-commit.parquet');
  const legacyData = await openDataset(legacy, () => {});
  const legacyRows = await legacyData.read('engine_batch', {}, ['status', 'duration_s', 'error_message']);
  assert.equal(legacyRows.some(row => row.error_message !== undefined), false);
});

test('scale scoping isolates duplicate commit SHAs and rejects ambiguous run identities', async () => {
  const fixture = new File([await readFile('.benchmark-fixtures/multi-scale.parquet')], 'multi-scale.parquet');
  const data = await openDataset(fixture, () => {});
  const runs = await data.read('run') as Run[];
  const sf100 = runs.find(run => run.scale_factor === 100)!;
  const scoped = scopeDataset(data, runs, 100);
  const rows = await scoped.read('engine_batch');
  assert.ok(rows.length > 0);
  assert.ok(rows.every(row => row.commit_sha === sf100.commit_sha && row.committed_at === sf100.committed_at));
  assert.throws(() => scopeDataset(data, runs.map(run => ({ ...run, committed_at: sf100.committed_at })), 100), /same commit and timestamp/);
});
