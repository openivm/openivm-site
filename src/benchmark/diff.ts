import type { Row, Run } from './data.ts';
import { runIdentity } from './data.ts';
import { engineTotal } from './comparison.ts';
import type { EngineTotal } from './comparison.ts';
import { batchPlan, measurement, sameWorkload, skippedByRequest, timingIndex } from './query-metrics.ts';
import type { Measurement } from './query-metrics.ts';

// Measured direction of B against A: faster means B's time is lower. Every nonzero difference counts; no threshold is applied.
export type Direction = 'faster' | 'slower' | 'unchanged' | 'unpaired';
export const directions: readonly Direction[] = ['faster', 'unchanged', 'slower', 'unpaired'];
export const directionText: Record<Direction, string> = { faster: 'faster', slower: 'slower', unchanged: 'unchanged', unpaired: 'not comparable' };

export interface Move {
  a: Measurement | EngineTotal;
  b: Measurement | EngineTotal;
  delta?: number;
  percent?: number;
  zeroBaseline?: boolean;
  direction: Direction;
}
export interface QueryMove extends Move { key: string; model: string; name: string; batch: number; kind?: string }
export interface ScopeMove extends Move { batch?: number; label: string; only?: 'a' | 'b'; note?: string }
export interface RunDiff {
  engine: string;
  comparable: boolean;
  reason?: string;
  plans: { a: number[]; b: number[] };
  batches: number[];
  e2e: ScopeMove;
  scopes: ScopeMove[];
  queries: QueryMove[];
  counts: Record<Direction, number>;
  note?: string;
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
export const batchList = (batches: readonly number[]) => batches.join(' + ');

export function move(a: Measurement | EngineTotal, b: Measurement | EngineTotal, comparable = true): Move {
  if (!comparable || a.state !== 'ok' || b.state !== 'ok' || a.value === undefined || b.value === undefined) return { a, b, direction: 'unpaired' };
  const delta = b.value - a.value;
  const direction: Direction = b.value < a.value ? 'faster' : b.value > a.value ? 'slower' : 'unchanged';
  return a.value > 0 ? { a, b, delta, percent: 100 * delta / a.value, direction } : { a, b, delta, zeroBaseline: true, direction };
}

export function runDiff(runs: Run[], batchRows: Row[], modelRows: Row[], a: Run, b: Run, engine: string): RunDiff {
  const batchIndex = timingIndex(batchRows, runs, 'batch'), modelIndex = timingIndex(modelRows, runs, 'model');
  const ids = new Set([runIdentity(a), runIdentity(b)]);
  const reason = ids.size < 2 ? 'Select two different runs.' : !sameWorkload(a, b) ? 'The two runs use a different workload or scale factor.' : undefined;
  const comparable = !reason;
  const plans = { a: batchPlan(a, batchIndex, modelIndex), b: batchPlan(b, batchIndex, modelIndex) };
  const batches = plans.a.filter(batch => plans.b.includes(batch));
  const absent = (run: Run, batch: number) => skippedByRequest(run, batch) ? 'skipped by request' : 'not in its batch plan';
  const scopes = [...new Set([...plans.a, ...plans.b])].sort((x, y) => x - y).map((batch): ScopeMove => {
    const scope = { batch, label: `Batch ${batch}`,
      ...move(measurement(batchIndex, a, engine, batch), measurement(batchIndex, b, engine, batch), comparable) };
    if (batches.includes(batch)) return scope;
    const only = plans.a.includes(batch) ? 'a' : 'b';
    return { ...scope, only, direction: 'unpaired', delta: undefined, percent: undefined, zeroBaseline: undefined,
      note: `Batch ${batch} ${absent(only === 'a' ? b : a, batch)} in run ${only === 'a' ? 'B' : 'A'}; not compared` };
  });
  const same = plans.a.length === plans.b.length && plans.a.every(batch => plans.b.includes(batch));
  const e2e: ScopeMove = {
    label: `${same ? 'Timed E2E' : 'Shared-scope total'} · Batch ${batchList(batches)}`,
    ...move(engineTotal(batchIndex, a, engine, batches), engineTotal(batchIndex, b, engine, batches), comparable && batches.length > 0),
  };
  const oneSided = scopes.filter(scope => scope.only);
  const bothSkipped = [1, 2, 3].filter(batch => skippedByRequest(a, batch) && skippedByRequest(b, batch));
  const note = [
    ...bothSkipped.map(batch => `Batch ${batch} skipped by request in both runs`),
    ...(oneSided.length ? [...oneSided.map(scope => scope.note), `Totals and query moves cover only Batch ${batchList(batches)}, the batches both runs ran`] : []),
  ].map(sentence => `${sentence}.`).join(' ') || undefined;
  const catalog = new Map<string, Row>();
  for (const row of modelRows) {
    if (ids.has(runIdentity(row)) && row.engine === engine && typeof row.batch === 'number' && batches.includes(row.batch) && typeof row.model_id === 'string' && row.model_id)
      catalog.set(JSON.stringify([row.batch, row.model_id]), row);
  }
  const queries = [...catalog.values()].map((row): QueryMove => {
    const model = String(row.model_id), batch = Number(row.batch);
    return {
      key: `${batch}:${model}`, model, batch, name: text(row.model_name) ?? model.replace(/^model\.[^.]+\./, ''),
      kind: [text(row.layer), text(row.resource_type)].filter(Boolean).join(' / ') || undefined,
      ...move(measurement(modelIndex, a, engine, batch, model), measurement(modelIndex, b, engine, batch, model), comparable),
    };
  }).sort((x, y) => x.batch - y.batch || x.name.localeCompare(y.name));
  const counts = Object.fromEntries(directions.map(direction => [direction, queries.filter(query => query.direction === direction).length])) as Record<Direction, number>;
  return { engine, comparable, reason, plans, batches, e2e, scopes, queries, counts, note };
}