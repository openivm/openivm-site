import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { CSSProperties } from 'preact/compat';
import type { Row, Run } from '../../data';
import { epoch, runIdentity } from '../../data';
import { batchList, directions, directionText, runDiff } from '../../diff';
import type { Direction, Move, QueryMove, ScopeMove } from '../../diff';
import { position } from '../../spark-history';
import type { HistoryState, SparkHistory } from '../../spark-history';
import { batchRequest, isObject, recordedJson, recordedObject, recordedRuntime, validationText } from '../../runtime-metadata';
import { signed, timing } from '../heatmap/timing-matrix.js';
import './diff.css';

const unavailable = 'Data not available yet';
type Order = 'a' | 'change' | 'name';
type Hover = { model: string; key: string } | undefined;
export interface DiffSource { tag?: string; source: string; paired: boolean }
export interface DiffProps {
  mainHistory?: HistoryState;
  runs: Run[]; batches: Row[]; models: Row[]; engine: string; engineLabel: string;
  a?: Run; b?: Run; candidates: Run[]; describe: (run: Run) => string; pairedRun: (run: Run) => boolean;
  files: DiffSource[]; params: URLSearchParams; setParams: (next: URLSearchParams) => void;
}

const utc = (value: unknown) => Number.isFinite(epoch(value)) ? new Date(epoch(value)).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : unavailable;
const text = (value: unknown) => value === null || value === undefined || value === '' ? unavailable : Array.isArray(value) ? value.join(', ') : String(value);
const repoUrl = (repo: unknown, sha: unknown) => typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) && typeof sha === 'string' && /^[a-f0-9]{40}$/i.test(sha)
  ? `https://github.com/${repo}/commit/${sha}` : undefined;
const runUrl = (run: Run) => typeof run.run_url === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(?:\/attempts\/\d+)?$/.test(run.run_url) ? run.run_url : undefined;
const dirClass = (direction: Direction) => `is-${direction}`;
const legacyOnly: Record<string, Direction> = { shorter: 'faster', longer: 'slower', equal: 'unchanged' };
const commitRepo = (run: Run) => run.source_repo ?? runUrl(run)?.split('/').slice(3, 5).join('/');

/** Short commit SHA with the full SHA as tooltip, linked to GitHub when the run records its repository. */
export function CommitRef({ run }: { run: Run }) {
  const url = repoUrl(commitRepo(run), run.commit_sha), short = <code>{run.commit_sha.slice(0, 7)}</code>;
  return url ? <a class="commit-ref" href={url} title={run.commit_sha}>{short}</a> : <span class="commit-ref" title={run.commit_sha}>{short}</span>;
}

function useWidth<T extends HTMLElement>() {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!node) return;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, width] as const;
}

function scaleFor(values: number[], log: boolean, top: number, bottom: number) {
  const positive = values.filter(value => value > 0);
  if (log && positive.length) {
    const lo = Math.min(...positive) / 1.35, hi = Math.max(...positive) * 1.35;
    const [l0, l1] = [Math.log10(lo), Math.log10(hi)];
    const at = (value: number) => bottom - (bottom - top) * (Math.log10(Math.max(value, lo)) - l0) / (l1 - l0);
    let ticks: number[] = [];
    for (let e = Math.floor(l0); e <= Math.ceil(l1); e++) ticks.push(10 ** e);
    if (ticks.filter(t => t >= lo && t <= hi).length < 4) ticks = ticks.flatMap(t => [t, 2 * t, 5 * t]);
    return { at, ticks: ticks.filter(t => t >= lo && t <= hi) };
  }
  const max = Math.max(0, ...values) || 1, raw = max / 4, magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(s => s * magnitude).find(s => s >= raw) ?? raw;
  const hi = Math.ceil(max * 1.04 / step) * step;
  return { at: (value: number) => bottom - (bottom - top) * value / hi, ticks: Array.from({ length: Math.round(hi / step) + 1 }, (_, i) => i * step) };
}
const tickLabel = (value: number) => value >= 1000 ? `${(value / 1000).toLocaleString('en')}k s` : `${value.toLocaleString('en', { maximumFractionDigits: 3 })} s`;

function ordered(moves: QueryMove[], order: Order) {
  const rank = (move: QueryMove) => move.a.value ?? -1;
  return [...moves].sort(order === 'name' ? (x, y) => x.name.localeCompare(y.name)
    : order === 'change' ? (x, y) => (x.delta ?? Infinity) - (y.delta ?? Infinity) || x.name.localeCompare(y.name)
      : (x, y) => rank(y) - rank(x) || (y.b.value ?? -1) - (x.b.value ?? -1) || x.name.localeCompare(y.name));
}

const percentText = (move: Move) => move.percent !== undefined ? signed(move.percent, '%') : move.zeroBaseline ? '% n/a, A is 0 s' : '% n/a';

function MoveText({ move, unit = ' s' }: { move: Move; unit?: string }) {
  return move.delta === undefined ? <span class="diff-na">Not comparable</span> : <>
    <strong class={dirClass(move.direction)}>{signed(move.delta, unit)}</strong>
    <span class="diff-pct">{percentText(move)}</span>
  </>;
}

function RunCard({ side, run, describe, file }: { side: 'A' | 'B'; run?: Run; describe: (run: Run) => string; file?: DiffSource }) {
  if (!run) return <div class={`diff-run diff-run-${side.toLowerCase()}`}><span class="diff-side">{side}</span><p>Select a run.</p></div>;
  const url = runUrl(run);
  return <div class={`diff-run diff-run-${side.toLowerCase()}`}>
    <span class="diff-side" aria-hidden="true">{side}</span>
    <div class="diff-run-body">
      <p class="diff-run-label"><span class="overview-sr">Run {side}: </span>{describe(run)}</p>
      <h3><CommitRef run={run} /> <span>{text(run.subject)}</span></h3>
      <p class="diff-run-meta">{utc(run.started_at)} · <code>{text(run.runner)}</code>{url ? <> · <a href={url}>run {text(run.run_id)}</a></> : ''}{file?.tag ? <> · file {file.tag.toUpperCase()}</> : ''}</p>
    </div>
  </div>;
}

function ScopeBars({ scopes }: { scopes: ScopeMove[] }) {
  return <div class="diff-scopes" role="list">{scopes.map(scope => {
    const a = scope.a.value, b = scope.b.value, max = Math.max(a ?? 0, b ?? 0) || 1;
    const pct = (value: number) => `${100 * value / max}%`;
    const lo = Math.min(a ?? 0, b ?? 0), hi = Math.max(a ?? 0, b ?? 0);
    const [head, ...rest] = scope.label.split(' · ');
    if (scope.only) {
      const side = scope.only === 'a' ? scope.a : scope.b;
      return <div class="diff-scope is-one-sided is-unpaired" role="listitem" key={scope.label}>
        <span class="diff-scope-label">{head}<small>Run {scope.only.toUpperCase()} only</small></span>
        <span class="diff-scope-values"><span>{scope.only === 'a' ? side.state === 'ok' ? timing(side.value) : side.state : '—'}</span><span class="diff-scope-to" aria-label="to">→</span><span>{scope.only === 'b' ? side.state === 'ok' ? timing(side.value) : side.state : '—'}</span></span>
        <span class="diff-scope-track" aria-hidden="true">{side.value !== undefined && <i class={`diff-scope-${scope.only}`} style={{ width: '100%' }} />}</span>
        <span class="diff-scope-only">{scope.note}</span>
      </div>;
    }
    return <div class={`diff-scope ${dirClass(scope.direction)}`} role="listitem" key={scope.label}>
      <span class="diff-scope-label">{head}{!!rest.length && <small>{rest.join(' · ')}</small>}</span>
      <span class="diff-scope-values"><span>{timing(a)}</span><span class="diff-scope-to" aria-label="to">→</span><span>{timing(b)}</span></span>
      <span class="diff-scope-track" aria-hidden="true">
        {a !== undefined && <i class="diff-scope-a" style={{ width: pct(a) }} />}
        {b !== undefined && <i class="diff-scope-b" style={{ width: pct(b) }} />}
        {a !== undefined && b !== undefined && hi > lo && <i class={`diff-scope-arrow ${b < a ? 'is-left' : 'is-right'}`} style={{ left: pct(lo), width: `calc(${pct(hi)} - ${pct(lo)})` }} />}
      </span>
      <span class="diff-scope-delta"><MoveText move={scope} /></span>
      {scope.direction === 'unpaired' && <small class="diff-na">{scope.a.state !== 'ok' ? `A: ${scope.a.note}` : `B: ${scope.b.note}`}</small>}
    </div>;
  })}</div>;
}

function HistoryChart({ history, batch }: { history: SparkHistory; batch: 1 | 2 }) {
  const [ref, measured] = useWidth<HTMLElement>();
  const key = batch === 1 ? 'b1' : 'b2';
  const { samples, main, pr } = history, limits = history.bounds[key];
  const first = samples[0]?.at, last = samples.at(-1)?.at;
  const roles = (status: 'high' | 'fast') => [position(main[key], limits) === status && 'main', position(pr[key], limits) === status && 'PR'].filter(Boolean).join(' and ');
  const high = roles('high'), fast = roles('fast');
  const result = [high && `Warning: ${high} above upper bound`, fast && `Fast: ${fast} below lower bound`].filter(Boolean).join(' · ') || 'Both within bounds';

  const width = measured || 640, top = 12, bottom = 128, left = 64, right = width - 4;
  const lane = width < 420 ? 68 : 84, end = right - 2 * lane;
  const x = (at: number) => first === last || last === undefined ? (left + end) / 2
    : left + 4 + (end - left - 8) * (at - first) / (last - first);
  let min = Math.min(main[key], pr[key], limits?.lower ?? Infinity), max = Math.max(main[key], pr[key], limits?.upper ?? 0);
  for (const sample of samples) { min = Math.min(min, sample[key]); max = Math.max(max, sample[key]); }
  const pad = Math.max((max - min) * .16, max * .002, .02);
  min = Math.max(0, min - pad);
  max += pad;
  const y = (value: number) => bottom - (bottom - top) * (value - min) / (max - min);
  const stamp = (at: number) => {
    const iso = new Date(at).toISOString();
    return last !== undefined && last - first < 86_400_000 ? iso.slice(11, 16) : iso.slice(5, 10);
  };
  return <figure ref={ref} class="history-chart">
    <figcaption><strong>Batch {batch}</strong>
      {limits && <strong class={high ? 'is-slower' : fast ? 'is-faster' : 'is-unchanged'}>{result}</strong>}
    </figcaption>
    <svg viewBox={`0 0 ${width} 157`} role="img"
      aria-label={`Batch ${batch}, ${samples.length} prior main executions by start time. Current main ${timing(main[key])}, PR ${timing(pr[key])}.`}>
      <rect x={end} y="2" width={2 * lane} height="152" rx="6" fill="var(--field)" />
      {[min, (min + max) / 2, max].map(value => <g key={value}>
        <line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke="var(--line)" />
        <text x={left - 7} y={y(value) + 4} text-anchor="end">{timing(value)}</text>
      </g>)}
      {limits && <>
        <rect x={left} width={right - left} y={y(limits.upper)} height={y(limits.lower) - y(limits.upper)} fill="var(--blue)" opacity=".07" />
        {[limits.lower, limits.upper].map(value => <line x1={left} x2={right} y1={y(value)} y2={y(value)}
          stroke="var(--blue)" stroke-width="1.6" stroke-dasharray="1 5" stroke-linecap="round" />)}
        <polyline points={samples.map(sample => `${x(sample.at)},${y(sample[key])}`).join(' ')} fill="none" stroke="var(--muted)" stroke-width="1.5" />
      </>}
      {samples.map(sample => <circle key={sample.id} cx={x(sample.at)} cy={y(sample[key])} r={samples.length > 50 ? 2 : 3.5} fill="var(--ink)">
        <title>{utc(sample.at)} · {sample.sha} · {timing(sample[key])}</title>
      </circle>)}
      {last !== undefined && (first === last ? <text x={x(first)} y="147" text-anchor="middle">{stamp(first)}</text> : <>
        {end - left >= 84 && <text x={left} y="147">{stamp(first)}</text>}
        <text x={end - 6} y="147" text-anchor="end">{stamp(last)}</text>
      </>)}
      {[main, pr].map((point, i) => {
        const cx = end + lane * (i + .5), cy = y(point[key]), status = position(point[key], limits);
        const color = status === 'high' ? 'var(--slow)' : status === 'fast' ? 'var(--fast)' : i ? 'var(--blue)' : 'var(--ink)';
        return <g key={point.id} text-anchor="middle">
          {i ? <path d={`M${cx} ${cy - 7}l7 7-7 7-7-7Z`} fill={color} />
            : <circle cx={cx} cy={cy} r="5.5" fill="var(--field)" stroke={color} stroke-width="2.5" />}
          <text x={cx} y={cy < 34 ? cy + 23 : cy - 13} style={{ fill: color }} font-weight="700">{timing(point[key])}</text>
          <text x={cx} y="147" font-weight="700">{i ? 'PR' : 'Main'}</text>
        </g>;
      })}
    </svg>
    {limits && <p>Mean {timing(limits.mean)} · Bounds {timing(limits.lower)} – {timing(limits.upper)}</p>}
  </figure>;
}

function MainHistory({ history }: { history: SparkHistory }) {
  const { samples, main, pr } = history;
  return <section class="panel diff-history" aria-labelledby="main-history-title">
    <header class="diff-section-head">
      <div><h2 id="main-history-title">Main history</h2>
        <p class="overview-note">{samples.length} prior {samples.length === 1 ? 'execution' : 'executions'}
          {!!samples.length && ` · ${utc(samples[0].at)}${samples.length > 1 ? ` – ${utc(samples[samples.length - 1].at)}` : ''}`}</p>
      </div>
      <div class="history-key">
        <span><i class="diff-legend-a" /> Current main <code>{main.sha.slice(0, 7)}</code></span>
        <span><i class="history-diamond" /> PR <code>{pr.sha.slice(0, 7)}</code></span>
        {history.bounds.b1 && <span><i class="history-dots" /> Mean ± 2 sample SD · lower bound ≥ 0 s</span>}
      </div>
    </header>
    <div class="history-charts"><HistoryChart history={history} batch={1} /><HistoryChart history={history} batch={2} /></div>
    <details class="history-details">
      <summary>Measurement times, commits and durations</summary>
      <div class="table-scroll"><table>
        <thead><tr><th>Execution</th><th>Started (UTC)</th><th>Commit</th><th>Batch 1 (s)</th><th>Batch 2 (s)</th></tr></thead>
        <tbody>{[...samples, main, pr].map(point => <tr key={point.id}>
          <th scope="row">{point.id}</th><td>{new Date(point.at).toISOString()}</td><td><code>{point.sha}</code></td>
          <td>{point.b1}</td><td>{point.b2}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
  </section>;
}

function MovementPanel({ batch, moves, width, log, order, hover, setHover, pin, setPin, only }: {
  batch: number; moves: QueryMove[]; width: number; log: boolean; order: Order; hover: Hover; setHover: (hover: Hover) => void;
  pin?: string; setPin: (key?: string) => void; only?: Direction;
}) {
  const [cursor, setCursor] = useState<number>();
  const height = 268, top = 22, bottom = height - 26, left = 62, right = 14;
  const list = ordered(moves, order);
  const values = list.flatMap(move => [move.a.value, move.b.value]).filter((value): value is number => value !== undefined);
  const { at, ticks } = scaleFor(values, log, top, bottom);
  const plot = Math.max(0, width - left - right), step = list.length ? plot / list.length : 0;
  const capsule = Math.max(6, Math.min(16, step * .64)), r = capsule / 2;
  const significant = list.filter(move => move.direction === 'faster' || move.direction === 'slower');
  const labelled = new Set(significant.slice().sort((x, y) => Math.abs(y.delta ?? 0) - Math.abs(x.delta ?? 0)).slice(0, 3).map(move => move.key));
  const ratio = (move: QueryMove) => move.a.value && move.b.value ? Math.abs(Math.log(move.b.value / move.a.value)) : 0;
  const relative = significant.slice().sort((x, y) => ratio(y) - ratio(x))[0];
  if (log && relative && ratio(relative) > 0) labelled.add(relative.key);
  if (pin) labelled.add(pin);
  const tip = hover && list.findIndex(move => move.key === hover.key);
  const tipMove = tip !== undefined && tip >= 0 ? list[tip] : undefined;
  const placed = new Map<string, { x: number; y: number; end: boolean }>();
  {
    const boxes: { x0: number; x1: number; y: number }[] = [];
    list.forEach((move, index) => {
      if (!labelled.has(move.key) || move.b.value === undefined) return;
      const cx = left + step * (index + .5), w = (move.name.length + signed(move.delta, ' s').length + 1) * 6.6;
      const fitsRight = cx + r + 5 + w <= width - 2, fitsLeft = cx - r - 5 - w >= 2, end = !fitsRight && fitsLeft;
      const x0 = fitsRight ? cx + r + 5 : fitsLeft ? cx - r - 5 - w : Math.max(2, width - 2 - w), x1 = x0 + w;
      let y = at(move.b.value) + 4;
      for (let tries = 0; tries < 8 && boxes.some(box => box.x0 < x1 && x0 < box.x1 && Math.abs(box.y - y) < 13); tries++) y += y > bottom - 20 ? -14 : 14;
      boxes.push({ x0, x1, y });
      placed.set(move.key, { x: end ? x1 : x0, y, end });
    });
  }
  function focus(index: number) {
    const next = Math.max(0, Math.min(list.length - 1, index));
    setCursor(next);
    setHover({ model: list[next].model, key: list[next].key });
  }
  const count = (direction: Direction) => moves.filter(move => move.direction === direction).length;
  const tally = (['faster', 'slower', 'unchanged', 'unpaired'] as const).filter(count).map(direction => `${count(direction)} ${directionText[direction]}`).join(' · ');
  return <figure class="diff-movement-panel">
    <figcaption><strong>Batch {batch}</strong><span>{moves.length} queries{tally ? ` · ${tally}` : ''} · own {log ? 'log' : 'linear'} scale</span></figcaption>
    <div class="diff-movement-plot">
      {width > 0 && <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} tabIndex={0} role="group"
        class={`${hover ? 'has-hover' : ''}${only ? ' has-filter' : ''}`}
        aria-label={`Batch ${batch}: ${moves.length} queries drawn from run A to run B. Use left and right arrow keys to inspect a query; Enter pins it.`}
        onKeyDown={event => {
          if (!list.length) return;
          if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); focus((cursor ?? -1) + (event.key === 'ArrowRight' ? 1 : -1)); }
          else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); focus(event.key === 'Home' ? 0 : list.length - 1); }
          else if ((event.key === 'Enter' || event.key === ' ') && cursor !== undefined) { event.preventDefault(); setPin(pin === list[cursor].key ? undefined : list[cursor].key); }
          else if (event.key === 'Escape') { setHover(undefined); setCursor(undefined); }
        }}
        onBlur={() => { setCursor(undefined); setHover(undefined); }}>
        <g class="diff-axis" aria-hidden="true">
          {ticks.map(tick => <g key={tick}><line x1={left} x2={width - right} y1={at(tick)} y2={at(tick)} /><text x={left - 8} y={at(tick) + 4}>{tickLabel(tick)}</text></g>)}
          <line class="diff-baseline" x1={left} x2={width - right} y1={bottom} y2={bottom} />
        </g>
        {list.map((move, index) => {
          const cx = left + step * (index + .5), a = move.a.value, b = move.b.value;
          const ya = a === undefined ? undefined : at(a), yb = b === undefined ? undefined : at(b);
          const hot = hover?.model === move.model || pin === move.key;
          const muted = only !== undefined && move.direction !== only;
          const head = Math.max(5, Math.min(8, capsule * .62)), half = head * .66;
          const distance = ya !== undefined && yb !== undefined ? Math.abs(ya - yb) : 0;
          const dir = ya !== undefined && yb !== undefined && yb < ya ? -1 : 1;
          return <g key={move.key} class={`diff-pair ${dirClass(move.direction)}${hot ? ' is-hot' : ''}${muted ? ' is-muted' : ''}${pin === move.key ? ' is-pinned' : ''}`}
            style={{ '--i': index } as CSSProperties}
            onPointerEnter={() => setHover({ model: move.model, key: move.key })} onPointerLeave={() => setHover(undefined)}
            onClick={() => setPin(pin === move.key ? undefined : move.key)}>
            <rect class="diff-hit" x={cx - step / 2} y={top - 8} width={step} height={bottom - top + 16} />
            {ya !== undefined && yb !== undefined && <rect class="diff-capsule" x={cx - r} y={Math.min(ya, yb) - r} width={capsule} height={distance + capsule} rx={r} />}
            {ya !== undefined && <circle class="diff-a" cx={cx} cy={ya} r={Math.max(2.4, r * .58)} />}
            {ya !== undefined && yb !== undefined && distance > head + 2 && <line class="diff-shaft" pathLength={1} x1={cx} y1={ya + dir * Math.max(2.4, r * .58)} x2={cx} y2={yb - dir * (head - 1)} />}
            {yb !== undefined && (ya === undefined || distance > 2.5
              ? <path class="diff-head" d={`M${cx - half} ${yb - dir * head}L${cx} ${yb}L${cx + half} ${yb - dir * head}Z`} />
              : <circle class="diff-b-dot" cx={cx} cy={yb} r={Math.max(1.6, r * .32)} />)}
          </g>;
        })}
        <g class="diff-labels" aria-hidden="true">
          {list.map(move => {
            const label = placed.get(move.key);
            if (!label) return null;
            const hot = hover?.model === move.model || pin === move.key;
            return <text key={move.key} class={`diff-label${hot ? ' is-hot' : ''}${only !== undefined && move.direction !== only ? ' is-muted' : ''}`}
              x={label.x} y={label.y} text-anchor={label.end ? 'end' : 'start'}>{move.name} <tspan class={dirClass(move.direction)}>{signed(move.delta, ' s')}</tspan></text>;
          })}
        </g>
      </svg>}
      {tipMove && <div class={`diff-tip ${dirClass(tipMove.direction)}`} role="status" style={{
        left: `${Math.min(Math.max(left + step * ((tip as number) + .5), 120), width - 120)}px`,
        top: `${Math.max(0, Math.min(tipMove.a.value === undefined ? bottom : at(tipMove.a.value), tipMove.b.value === undefined ? bottom : at(tipMove.b.value)) - 12)}px`,
      }}>
        <strong>{tipMove.name}</strong><small>Batch {tipMove.batch}{tipMove.kind ? ` · ${tipMove.kind}` : ''}</small>
        <span class="diff-tip-values"><span><b>A</b> {tipMove.a.state === 'ok' ? timing(tipMove.a.value) : tipMove.a.note}</span><span><b>B</b> {tipMove.b.state === 'ok' ? timing(tipMove.b.value) : tipMove.b.note}</span></span>
        <span class="diff-tip-move"><MoveText move={tipMove} /></span>
      </div>}
    </div>
  </figure>;
}

function MiniMove({ move, at }: { move: QueryMove; at: (value: number) => number }) {
  const a = move.a.value, b = move.b.value;
  if (a === undefined && b === undefined) return <span class="diff-na">—</span>;
  const xa = a === undefined ? undefined : at(a), xb = b === undefined ? undefined : at(b);
  const dir = xa !== undefined && xb !== undefined && xb < xa ? -1 : 1;
  return <svg class={`diff-mini ${dirClass(move.direction)}`} viewBox="0 0 120 16" width="120" height="16" aria-hidden="true">
    <line class="diff-mini-track" x1="2" x2="118" y1="8" y2="8" />
    {xa !== undefined && xb !== undefined && Math.abs(xb - xa) > 6 && <line class="diff-mini-shaft" x1={xa} x2={xb - dir * 4} y1="8" y2="8" />}
    {xa !== undefined && <circle class="diff-a" cx={xa} cy="8" r="3" />}
    {xb !== undefined && (xa === undefined || Math.abs(xb - xa) > 2 ? <path class="diff-head" d={`M${xb - dir * 6} 4L${xb} 8L${xb - dir * 6} 12Z`} /> : <circle class="diff-b-dot" cx={xb} cy="8" r="1.6" />)}
  </svg>;
}

type SortKey = 'impact' | 'name' | 'batch' | 'a' | 'b' | 'delta' | 'percent';
function QueryTable({ queries, hover, setHover, pin, setPin, only, setOnly, batches }: {
  queries: QueryMove[]; hover: Hover; setHover: (hover: Hover) => void; pin?: string; setPin: (key?: string) => void;
  only?: Direction; setOnly: (direction?: Direction) => void; batches: number[];
}) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'impact', desc: true });
  const [batch, setBatch] = useState<number>();
  const [search, setSearch] = useState('');
  const [all, setAll] = useState(false);
  const values = queries.flatMap(move => [move.a.value, move.b.value]).filter((value): value is number => value !== undefined && value > 0);
  const lo = Math.log10(Math.min(...values, 1) / 1.2), hi = Math.log10(Math.max(...values, 1) * 1.2);
  const at = (value: number) => 4 + 112 * (Math.log10(Math.max(value, 10 ** lo)) - lo) / (hi - lo || 1);
  const term = search.trim().toLowerCase();
  const pick = (move: QueryMove): number | string => sort.key === 'name' ? move.name : sort.key === 'batch' ? move.batch
    : sort.key === 'a' ? move.a.value ?? -1 : sort.key === 'b' ? move.b.value ?? -1 : sort.key === 'delta' ? move.delta ?? -Infinity
      : sort.key === 'percent' ? move.percent ?? -Infinity : Math.abs(move.delta ?? 0);
  const rows = queries.filter(move => (!only || move.direction === only) && (!batch || move.batch === batch) && (!term || move.name.toLowerCase().includes(term) || move.model.toLowerCase().includes(term)))
    .sort((x, y) => {
      const [p, q] = [pick(x), pick(y)];
      const result = typeof p === 'string' ? p.localeCompare(String(q)) : p - Number(q);
      return (sort.desc ? -result : result) || x.batch - y.batch || x.name.localeCompare(y.name);
    });
  const shown = all ? rows : rows.slice(0, 20);
  const header = (key: SortKey, label: ComponentChildren, numeric = false) => <th scope="col" class={numeric ? 'is-num' : undefined}
    aria-sort={sort.key === key ? sort.desc ? 'descending' : 'ascending' : undefined}>
    <button type="button" onClick={() => setSort(previous => ({ key, desc: previous.key === key ? !previous.desc : key !== 'name' && key !== 'batch' }))}>{label}{sort.key === key ? sort.desc ? ' ↓' : ' ↑' : ''}</button>
  </th>;
  return <section class="panel diff-queries" aria-labelledby="diff-queries-title">
    <header class="diff-section-head"><div><p class="eyebrow">Every query, paired</p><h2 id="diff-queries-title">Query moves</h2></div>
      <div class="diff-table-tools">
        <div class="segmented" role="group" aria-label="Direction filter">
          <button type="button" aria-pressed={!only} onClick={() => setOnly(undefined)}>All {queries.length}</button>
          {directions.filter(direction => queries.some(move => move.direction === direction)).map(direction => <button type="button" key={direction} aria-pressed={only === direction}
            onClick={() => setOnly(only === direction ? undefined : direction)}>{queries.filter(move => move.direction === direction).length} {directionText[direction]}</button>)}
        </div>
        {batches.length > 1 && <div class="segmented" role="group" aria-label="Batch filter">
          <button type="button" aria-pressed={!batch} onClick={() => setBatch(undefined)}>All batches</button>
          {batches.map(n => <button type="button" key={n} aria-pressed={batch === n} onClick={() => setBatch(batch === n ? undefined : n)}>B{n}</button>)}
        </div>}
        <label class="field diff-search"><span class="overview-sr">Find a query</span><input type="search" placeholder="Find a query" value={search} onInput={event => setSearch(event.currentTarget.value)} /></label>
      </div>
    </header>
    <div class="diff-table-scroll"><table class="diff-table">
      <thead><tr>{header('name', 'Query')}{header('batch', 'Batch')}{header('a', 'A', true)}{header('b', 'B', true)}<th scope="col">Move (log)</th>
        {header('delta', 'B − A', true)}{header('percent', '% of A', true)}{header('impact', '|B − A|', true)}</tr></thead>
      <tbody>{shown.map(move => <tr key={move.key} class={`${dirClass(move.direction)}${hover?.model === move.model ? ' is-hot' : ''}${pin === move.key ? ' is-pinned' : ''}`}
        onPointerEnter={() => setHover({ model: move.model, key: move.key })} onPointerLeave={() => setHover(undefined)}>
        <th scope="row"><button type="button" class="diff-query-name" aria-pressed={pin === move.key} title={`${move.model}${move.kind ? ` · ${move.kind}` : ''}. Pin to highlight in the chart.`}
          onClick={() => setPin(pin === move.key ? undefined : move.key)} onFocus={() => setHover({ model: move.model, key: move.key })} onBlur={() => setHover(undefined)}>{move.name}</button></th>
        <td>B{move.batch}</td>
        <td class="is-num">{move.a.state === 'ok' ? timing(move.a.value) : <span class="diff-na" title={move.a.note}>{move.a.state}</span>}</td>
        <td class="is-num">{move.b.state === 'ok' ? timing(move.b.value) : <span class="diff-na" title={move.b.note}>{move.b.state}</span>}</td>
        <td><MiniMove move={move} at={at} /></td>
        <td class="is-num"><strong class={dirClass(move.direction)}>{signed(move.delta, ' s')}</strong></td>
        <td class="is-num">{move.percent !== undefined ? signed(move.percent, '%') : move.zeroBaseline ? <span class="diff-na" title="Run A recorded 0 s, so a percentage is undefined">A is 0 s</span> : '—'}</td>
        <td class="is-num">{move.delta === undefined ? '—' : timing(Math.abs(move.delta))}</td>
      </tr>)}</tbody>
    </table></div>
    {rows.length > 20 && <button type="button" class="diff-more" onClick={() => setAll(value => !value)}>{all ? 'Show top 20' : `Show all ${rows.length} queries`}</button>}
    {!rows.length && <p class="diff-na">No query matches these filters.</p>}
  </section>;
}

type Fact = { group: 'Code' | 'Runner' | 'Runtime' | 'Inputs' | 'Run identity'; label: string; a: string; b: string; link?: [string | undefined, string | undefined] };
function facts(a: Run, b: Run, engine: string, pairedRun: (run: Run) => boolean, describe: (run: Run) => string, files: DiffSource[]): Fact[] {
  const list: Fact[] = [];
  const add = (group: Fact['group'], label: string, get: (run: Run) => unknown, link?: (run: Run) => string | undefined) =>
    list.push({ group, label, a: text(get(a)), b: text(get(b)), link: link ? [link(a), link(b)] : undefined });
  const keyed = (group: Fact['group'], prefix: string, get: (run: Run) => Record<string, unknown> | undefined) => {
    const [x, y] = [get(a), get(b)];
    for (const key of [...new Set([...Object.keys(x ?? {}), ...Object.keys(y ?? {})])].sort())
      list.push({ group, label: `${prefix} · ${key}`, a: text(x?.[key]), b: text(y?.[key]) });
  };
  const runtime = (run: Run) => recordedRuntime(run, engine, pairedRun(run));
  const labels = (run: Run) => { const value = recordedJson(run.runner_labels_json).data; return Array.isArray(value) ? value.join(', ') : undefined; };
  const memory = (run: Run) => { const n = Number(run.host_memory_bytes); return Number.isSafeInteger(n) && n > 0 ? `${(n / 1024 ** 3).toFixed(2)} GiB` : undefined; };
  add('Run identity', 'Run', describe);
  if (files.length > 1) add('Run identity', 'Source file', run => files.find(file => file.tag === run.source_tag)?.source);
  add('Run identity', 'Execution ID', run => run.execution_id);
  add('Run identity', 'Comparison ID', run => run.comparison_id);
  add('Run identity', 'Workflow run', run => run.run_id, runUrl);
  add('Run identity', 'Attempt', run => run.run_attempt);
  add('Run identity', 'Started', run => utc(run.started_at));
  add('Run identity', 'Finished', run => utc(run.finished_at));
  add('Code', 'Tested commit', run => run.commit_sha, run => repoUrl(run.source_repo, run.commit_sha));
  add('Code', 'Subject', run => run.subject);
  add('Code', 'Branch', run => run.branch);
  add('Code', 'Benchmark harness', run => run.benchmark_commit_sha, run => repoUrl(run.benchmark_repo, run.benchmark_commit_sha));
  add('Code', 'Renderer pin', run => run.renderer_commit_sha, run => repoUrl('openivm/openivm-site', run.renderer_commit_sha));
  keyed('Code', 'Source pin', run => recordedObject(run.source_pins_json).data);
  add('Runner', 'Runner', run => run.runner);
  add('Runner', 'Labels', labels);
  add('Runner', 'OS / arch', run => run.runner_os == null && run.runner_arch == null ? undefined : `${text(run.runner_os)} / ${text(run.runner_arch)}`);
  add('Runner', 'VM size', run => run.vm_size);
  add('Runner', 'Region', run => run.vm_region);
  add('Runner', 'Host OS', run => run.os_description);
  add('Runner', 'Kernel', run => run.kernel_release);
  add('Runner', 'CPU model', run => run.cpu_model);
  add('Runner', 'Logical CPUs', run => run.cpu_logical_count);
  add('Runner', 'Installed RAM', memory);
  add('Runner', 'Docker', run => run.docker_version);
  keyed('Runtime', 'Version', run => runtime(run).versions);
  keyed('Runtime', 'Config', run => runtime(run).config);
  keyed('Runtime', 'Artifact', run => runtime(run).hashes);
  add('Runtime', 'Validation mode', run => runtime(run).validation?.mode);
  add('Runtime', 'Parity evidence', run => validationText(runtime(run).validation?.status));
  add('Inputs', 'Workload', run => run.workload);
  add('Inputs', 'Scale factor', run => run.scale_factor);
  add('Inputs', 'Mode', run => run.mode);
  add('Inputs', 'Batches', run => { const request = batchRequest(run); return request.recorded ? `${batchList(request.batches)} (requested)` : 'Not recorded (read as 1 + 2 + 3)'; });
  add('Inputs', 'Insert % per batch', run => run.batch_insert_pct_json);
  add('Inputs', 'Input ID', run => run.input_id);
  add('Inputs', 'Config ID', run => run.config_id);
  const protocol = (run: Run) => { const data = recordedObject(run.protocol_json).data; return isObject(data) ? data : undefined; };
  add('Inputs', 'Measured passes', run => protocol(run)?.measured_passes);
  return list;
}

function FactValue({ value, link }: { value: string; link?: string }) {
  const display = /^(sha256:)?[a-f0-9]{40,64}$/i.test(value) ? value.replace(/^(sha256:)?([a-f0-9]{12})[a-f0-9]+$/i, '$1$2…') : value;
  const body = display === value ? value : <code title={value}>{display}</code>;
  return value === unavailable ? <span class="diff-na">{value}</span> : link ? <a href={link}>{body}</a> : <span>{body}</span>;
}

function Provenance({ a, b, engine, pairedRun, describe, files }: { a: Run; b: Run; engine: string; pairedRun: (run: Run) => boolean; describe: (run: Run) => string; files: DiffSource[] }) {
  const [onlyChanged, setOnlyChanged] = useState(true);
  const list = useMemo(() => facts(a, b, engine, pairedRun, describe, files), [a, b, engine, pairedRun, describe, files]);
  const groups = ['Code', 'Runner', 'Runtime', 'Inputs', 'Run identity'] as const;
  const changed = (fact: Fact) => fact.a !== fact.b;
  const summary = groups.map(group => ({ group, total: list.filter(fact => fact.group === group).length, changed: list.filter(fact => fact.group === group && changed(fact)).length }));
  return <section class="panel diff-provenance" aria-labelledby="diff-provenance-title">
    <header class="diff-section-head"><div><p class="eyebrow">What else changed</p><h2 id="diff-provenance-title">Run provenance diff</h2>
      <p class="overview-note">Recorded facts side by side. Missing fields stay unavailable; nothing is inferred.</p></div>
      <label class="pill"><input type="checkbox" checked={onlyChanged} onChange={event => setOnlyChanged(event.currentTarget.checked)} />Only differences</label>
    </header>
    <ul class="diff-drift" aria-label="Provenance summary">{summary.map(({ group, total, changed }) =>
      <li key={group} class={changed ? group === 'Run identity' ? 'is-identity' : 'is-drift' : 'is-same'}><strong>{group}</strong><span>{changed ? `${changed} of ${total} differ` : `same (${total})`}</span></li>)}</ul>
    {groups.map(group => {
      const rows = list.filter(fact => fact.group === group && (!onlyChanged || changed(fact)));
      return !!rows.length && <table class="diff-facts" key={group}>
        <caption>{group}</caption>
        <thead><tr><th scope="col">Field</th><th scope="col"><span class="diff-side-mini">A</span></th><th scope="col"><span class="diff-side-mini is-b">B</span></th></tr></thead>
        <tbody>{rows.map(fact => <tr key={fact.label} class={changed(fact) ? 'is-changed' : undefined}>
          <th scope="row">{fact.label}</th><td><FactValue value={fact.a} link={fact.link?.[0]} /></td><td><FactValue value={fact.b} link={fact.link?.[1]} /></td>
        </tr>)}</tbody>
      </table>;
    })}
  </section>;
}

export function DiffView({ mainHistory, runs, batches, models, engine, engineLabel, a, b, candidates, describe, pairedRun, files, params, setParams }: DiffProps) {
  const compact = params.get('layout') === 'compact';
  const [hover, setHover] = useState<Hover>();
  const [ref, width] = useWidth<HTMLDivElement>();
  const diff = useMemo(() => a && b ? runDiff(runs, batches, models, a, b, engine) : undefined, [runs, batches, models, a, b, engine]);
  const set = (entries: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(entries)) if (value) next.set(key, value); else next.delete(key);
    setParams(next);
  };
  const log = params.get('scale') !== 'linear';
  const order: Order = params.get('order') === 'change' ? 'change' : params.get('order') === 'name' ? 'name' : 'a';
  const pin = params.get('pin') ?? undefined;
  const onlyParam = params.get('only');
  const only = directions.find(direction => direction === (onlyParam && legacyOnly[onlyParam] || onlyParam));
  const ids = { a: a && runIdentity(a), b: b && runIdentity(b) };
  const fileOf = (run?: Run) => run && files.find(file => file.tag === run.source_tag);
  const choose = (id: string, side: 'a' | 'b') => set(side === 'a' ? { a: id, b: ids.b === id ? ids.a : ids.b, pin: undefined } : { b: id, a: ids.a === id ? ids.b : ids.a, pin: undefined });
  const total = diff?.queries.length ?? 0;
  return <div class="diff">
    <section class="panel diff-pairing" aria-label="Runs being compared">
      <div class="diff-pair-cards">
        <RunCard side="A" run={a} describe={describe} file={fileOf(a)} />
        <div class="diff-pair-link" aria-hidden="true"><svg viewBox="0 0 120 24"><path class="diff-pair-link-line" d="M4 12H108" pathLength={1} /><path d="M104 6l10 6-10 6" /></svg></div>
        <RunCard side="B" run={b} describe={describe} file={fileOf(b)} />
        <button type="button" class="diff-swap" onClick={() => set({ a: ids.b, b: ids.a, pin: undefined })} disabled={!a || !b} title="Swap A and B">⇄ Swap</button>
      </div>
      <div class="diff-picker">
        <p class="overview-note"><strong>Click</strong> a run to make it A · <strong>Shift+click</strong> to make it B.</p>
        <div class="diff-picker-runs" role="group" aria-label="Runs">{candidates.slice(-14).map(run => {
          const id = runIdentity(run), side = id === ids.a ? 'a' : id === ids.b ? 'b' : undefined;
          return <button type="button" key={id} class={`diff-pick${side ? ` is-${side}` : ''}`} aria-pressed={!!side}
            title={`${describe(run)} · ${run.commit_sha} · ${utc(run.started_at)}. Click: set A. Shift+click: set B.`}
            onClick={event => choose(id, event.shiftKey ? 'b' : 'a')}>
            {side && <span class="diff-pick-side">{side.toUpperCase()}</span>}<span>{describe(run)}</span><code>{run.commit_sha.slice(0, 7)}</code>
          </button>;
        })}</div>
        <div class="diff-picker-selects">{(['a', 'b'] as const).map(side => <label class="field" key={side}>Run {side.toUpperCase()}
          <select value={ids[side] ?? ''} onChange={event => choose(event.currentTarget.value, side)}>
            {!ids[side] && <option value="">Select a run</option>}
            {[...candidates].reverse().map(run => <option key={runIdentity(run)} value={runIdentity(run)}>{describe(run)} · {run.commit_sha.slice(0, 7)} · {utc(run.started_at)}</option>)}
          </select></label>)}</div>
      </div>
    </section>
    {mainHistory?.status === 'error' && <section class="panel status status-error" role="alert">Main history unavailable: {mainHistory.message}</section>}
    {!diff ? <section class="panel status" role="status">Select two runs to diff. Published data has {candidates.length} run{candidates.length === 1 ? '' : 's'} in this scope.</section> : <>
      {!diff.comparable && <section class="panel status status-error" role="alert">Not comparable: {diff.reason}</section>}
      <section class="panel diff-headline" aria-labelledby="diff-headline-title">
        <div class="diff-headline-main">
          <p class="eyebrow">{engineLabel} · {diff.e2e.label}</p>
          <h2 id="diff-headline-title">{diff.e2e.direction === 'unpaired' ? `${diff.e2e.label.split(' · ')[0]} not comparable` : <>
            <span class="diff-from">{timing(diff.e2e.a.value)}</span><span class={`diff-big-arrow ${dirClass(diff.e2e.direction)}`} aria-label="to">→</span><span>{timing(diff.e2e.b.value)}</span></>}</h2>
          <p class="diff-headline-move"><MoveText move={diff.e2e} /></p>
          {diff.e2e.direction === 'unpaired' && <p class="overview-note">{!diff.batches.length ? 'The runs share no batch.' : diff.e2e.a.state !== 'ok' ? `A: ${diff.e2e.a.note}` : `B: ${diff.e2e.b.note}`}</p>}
        </div>
        <div class="diff-counts">
          <p class="diff-counts-title"><strong>{total}</strong> {total === 1 ? 'query' : 'queries'} in shared batches</p>
          <div class="diff-count-bar" role="group" aria-label="Query directions">
            {directions.filter(direction => diff.counts[direction]).map(direction => <button type="button" key={direction} class={dirClass(direction)} aria-pressed={only === direction}
              style={{ flexGrow: diff.counts[direction] } as CSSProperties} title={`Highlight queries ${direction === 'unpaired' ? 'that are not comparable' : `${directionText[direction]} in B`}`}
              onClick={() => set({ only: only === direction ? undefined : direction })}><strong>{diff.counts[direction]}</strong> {directionText[direction]}</button>)}
          </div>
          <p class="overview-note">Faster means B's recorded time is lower than A's; slower means it is higher; unchanged means the times are identical. Every nonzero difference counts.</p>
        </div>
        {diff.note && <p class="diff-scope-note" role="note">{diff.note}</p>}
        <ScopeBars scopes={[diff.e2e, ...diff.scopes]} />
      </section>
      {mainHistory?.status === 'loading' && <section class="panel status" role="status">Verifying main history…</section>}
      {mainHistory?.status === 'ready' && <MainHistory history={mainHistory.history} />}
      <section class="panel diff-movement" aria-labelledby="diff-movement-title">
        <header class="diff-section-head"><div><p class="eyebrow">Where every query moved</p><h2 id="diff-movement-title">From A <i class="diff-legend-a" aria-hidden="true" /> to B <i class="diff-legend-b" aria-hidden="true" /></h2>
          <p class="overview-note">Each dotted capsule pairs one query: the hollow circle is A and the arrowhead is B. <span class="is-faster">Green</span> arrows point to a faster time in B, <span class="is-slower">red</span> to a slower one; grey marks an unchanged time.</p></div>
          <div class="diff-controls">
            <div class="segmented" role="group" aria-label="Query order">{([['a', 'By A time'], ['change', 'By move'], ['name', 'By name']] as const).map(([value, label]) =>
              <button type="button" key={value} aria-pressed={order === value} onClick={() => set({ order: value === 'a' ? undefined : value })}>{label}</button>)}</div>
            <div class="segmented" role="group" aria-label="Duration scale">{([['log', 'Log'], ['linear', 'Linear']] as const).map(([value, label]) =>
              <button type="button" key={value} aria-pressed={(value === 'log') === log} onClick={() => set({ scale: value === 'log' ? undefined : value })}>{label}</button>)}</div>
          </div>
        </header>
        {(diff.scopes.some(scope => scope.only) || diff.batches.some(batch => !diff.queries.some(move => move.batch === batch))) && <ul class="diff-batch-notes">
          {diff.scopes.filter(scope => scope.only).map(scope => <li key={scope.label}><strong>Batch {scope.batch}</strong>: {scope.note}.</li>)}
          {diff.batches.filter(batch => !diff.queries.some(move => move.batch === batch)).map(batch => <li key={batch}><strong>Batch {batch}</strong>: model timings not recorded for these runs.</li>)}
        </ul>}
        <div class="diff-movement-panels" ref={ref}>
          {diff.batches.filter(batch => diff.queries.some(move => move.batch === batch)).map(batch => <MovementPanel key={`${batch}:${ids.a}:${ids.b}`} batch={batch} moves={diff.queries.filter(move => move.batch === batch)} width={width}
            log={log} order={order} hover={hover} setHover={setHover} pin={pin} setPin={key => set({ pin: key })} only={only} />)}
          {!diff.queries.length && <p class="status">Model timings: {unavailable}</p>}
        </div>
      </section>
      {!compact && <QueryTable queries={diff.queries} hover={hover} setHover={setHover} pin={pin} setPin={key => set({ pin: key })} only={only}
        setOnly={direction => set({ only: direction })} batches={diff.batches.filter(batch => diff.queries.some(move => move.batch === batch))} />}
      {!compact && a && b && <Provenance a={a} b={b} engine={engine} pairedRun={pairedRun} describe={describe} files={files} />}
    </>}
  </div>;
}
