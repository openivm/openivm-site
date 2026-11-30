import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asyncBufferFromFile, parquetMetadataAsync } from 'hyparquet';
import { readFile } from 'node:fs/promises';
import { epoch, openDataset, parquetLayout, planGroups, validate } from './data.ts';

const read = async (name: string) => parquetMetadataAsync(await asyncBufferFromFile(`.benchmark-fixtures/${name}`));

test('reads optional crash text in full and projected batch reads, including legacy files', async () => {
  for (const name of ['one-commit.parquet', 'sf100-failures.parquet']) {
    const data = await openDataset(new File([await readFile(`.benchmark-fixtures/${name}`)], name), () => {});
    for (const columns of [undefined, ['status', 'duration_s', 'error_message']]) {
      const batches = await data.read('engine_batch', {}, columns);
      if (name === 'one-commit.parquet') assert.ok(batches.length > 0 && batches.every(row => !Object.hasOwn(row, 'error_message')));
      else assert.deepEqual(batches.filter(row => row.status === 'failed').map(row => [row.duration_s, row.error_message]), [
        [null, 'Startup: <worker> exited before readiness'], [null, 'Batch 1: worker ran out of memory'], [null, 'Out-of-scope failure fixture'],
      ]);
    }
  }
});

test('drops out-of-scope rows without inventing results for missing engines or batches', async () => {
  const name = 'sf100-failures.parquet';
  const file = new File([await readFile(`.benchmark-fixtures/${name}`)], name);
  const data = await openDataset(file, () => {}, undefined, new Set(['spark', 'spark-openivm', 'duckdb', 'duckdb-openivm', 'feldera']));
  const batches = await data.read('engine_batch');
  assert.deepEqual(batches.filter(row => row.status === 'failed').map(row => row.engine), ['feldera', 'duckdb']);
  assert.deepEqual(batches.filter(row => row.engine === 'feldera').map(row => [row.batch, row.status]), [[1, 'failed'], [2, 'not_run']]);
});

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
