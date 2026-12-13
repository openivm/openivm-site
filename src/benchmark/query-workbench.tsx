import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Batch, Dataset, Row, Run } from './data.ts';
import { epoch } from './data.ts';
import { batchInsertPercent, date, engineInfo } from './metrics.ts';
import { EngineIcon } from './engine-icon.tsx';
import { human, versions } from './details.tsx';
import type { Nav } from './details.tsx';
import { deltaText, difference, durationText, historical, measurement, pairModels, sameWorkload, stateLabel, timingIndex } from './query-metrics.ts';
import type { HeatMetric, Measurement, ModelPair, TimingIndex } from './query-metrics.ts';

type Change = (values: Record<string, string>, replace?: boolean) => void;
const unavailable = 'Data not available yet';
const label = (id: string) => engineInfo(id)[0];
const short = (sha: string) => sha.slice(0, 7);
const tone = (delta?: number) => delta === undefined ? 'q-missing' : delta < 0 ? 'q-faster' : delta > 0 ? 'q-slower' : 'q-neutral';
const stamp = (value: Row[string] | undefined) => {
  const time = epoch(value);
  return Number.isFinite(time) ? new Date(time).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : unavailable;
};
const valueText = (value: Row[string] | undefined) => value === null || value === undefined || value === '' ? unavailable : String(value);
function safeLink(value: Row[string] | undefined) {
  if (typeof value !== 'string') return undefined;
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
function Measure({ value }: { value: Measurement }) {
  return <span class={`q-measure q-${value.state}`} title={value.value === undefined ? value.note : `${value.value} s · ${value.note}`}>{durationText(value)}</span>;
}
function Delta({ delta, percent, zero = false }: { delta?: number; percent?: number; zero?: boolean }) {
  return <span class={`q-delta ${tone(delta)}`}>{deltaText(delta)} <small>{percent !== undefined ? `(${deltaText(percent, '%')})` : zero ? '(zero reference: % unavailable)' : '(no comparable baseline)'}</small></span>;
}
function Title({ title, note }: { title: string; note: string }) {
  return <div class="q-panel-head"><h2>{title}</h2><p>{note}</p></div>;
}
function Field({ name, value, options, change }: { name: string; value: string; options: [string, string][]; change: (value: string) => void }) {
  return <label class="q-field"><span>{name}</span><select aria-label={name} value={value} onChange={e => change(e.currentTarget.value)}>{options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>;
}
function revealCell(container: HTMLDivElement, cell: HTMLElement, vertical = false) {
  const bounds = container.getBoundingClientRect(), target = cell.getBoundingClientRect();
  const frozenWidth = container.querySelector('th')?.getBoundingClientRect().width ?? 0;
  container.scrollLeft += target.left - bounds.left - frozenWidth - Math.max(0, (bounds.width - frozenWidth - target.width) / 2);
  if (vertical && (target.top < bounds.top + 50 || target.bottom > bounds.bottom)) container.scrollTop += target.top - bounds.top - 55;
}

function BatchMatrix({ index, runs, engines, selected, batch, mode, change }: {
  index: TimingIndex; runs: Run[]; engines: string[]; selected: Run; batch: number; mode: string; change: Change;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = scroll.current;
    if (!container) return;
    const reveal = () => { const cell = container.querySelector<HTMLElement>('[aria-pressed="true"]'); if (cell) revealCell(container, cell); };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected.commit_sha, batch]);
  return <section class="panel q-matrix">
    <div class="q-panel-toolbar"><Title title="Every batch, every commit" note="Batch wall time · engines stay separate · select a cell to inspect" />
      <div class="segments" aria-label="Batch matrix coloring">
        <button aria-pressed={mode !== 'change'} onClick={() => change({ matrix: '' })}>Duration</button>
        <button aria-pressed={mode === 'change'} onClick={() => change({ matrix: 'change' })}>Change</button>
      </div>
    </div>
    <div class="q-scroll" ref={scroll} tabIndex={0} role="region" aria-label="Batch by commit matrix">
      <table class="q-heat-table"><thead><tr><th scope="col">Engine / batch</th>{runs.map((run, i) => <th key={`${run.commit_sha}:${i}`} scope="col" title={run.subject}><span>{date(run.committed_at)}</span><code>{short(run.commit_sha)}</code></th>)}</tr></thead>
        <tbody>{engines.flatMap(engine => [1, 2, 3].map(n => <tr key={`${engine}:${n}`}><th scope="row"><EngineIcon id={engine} /><span>{label(engine)}<small>Batch {n}</small></span></th>
          {runs.map((run, i) => {
            const result = historical(index, runs, run, engine, '', n, '', mode === 'change' ? 'previous' : 'absolute');
            const selectedCell = run.commit_sha === selected.commit_sha && n === batch;
            const detail = `${label(engine)} · Batch ${n} · ${short(run.commit_sha)} · ${durationText(result.current)} · ${result.current.note}${mode === 'change' ? ` · ${deltaText(result.percent, '%')} · ${result.label}` : ''}`;
            return <td key={`${run.commit_sha}:${i}`}><button class={`q-cell ${result.current.state === 'failed' ? 'q-failed' : tone(mode === 'change' ? result.percent : result.current.value === undefined ? undefined : 0)}`}
              aria-pressed={selectedCell} aria-label={detail} title={detail} onClick={() => change({ commit: run.commit_sha, batch: String(n) })}
              style={{ '--q-strength': `${mode === 'change' ? Math.min(35, 10 + Math.log1p(Math.abs(result.percent ?? 0)) * 4) : Math.min(45, 8 + Math.log1p(result.current.value ?? 0) * 6)}%` }}>
              {result.current.value === undefined ? stateLabel(result.current) : mode === 'change' ? result.percent === undefined ? 'No baseline' : deltaText(result.percent, '%') : durationText(result.current)}
            </button></td>;
          })}</tr>))}</tbody></table>
    </div>
    <p class="q-caption">{mode === 'change' ? 'Change from the previous observed comparable commit for this engine and batch; failed baselines are not skipped.' : 'Raw engine_batch.duration_s, never a sum of model observations. Darker = shorter (log color scale).'} Gaps are not zero.</p>
  </section>;
}

function Matchup({ reference, candidate, a, b }: { reference: string; candidate: string; a: Measurement; b: Measurement }) {
  const { delta, percent } = difference(b, a);
  const maximum = Math.max(a.value ?? 0, b.value ?? 0, .01) * 1.12;
  return <section class="panel q-matchup">
    <Title title="The engine matchup" note="Same commit. Same batch. Shared zero baseline." />
    <div class="q-bars">{([[reference, a], [candidate, b]] as const).map(([id, result], i) => {
      return <div class="q-bar-row" key={i}><div class="q-bar-label"><span><EngineIcon id={id} />{id ? label(id) : 'No reference selected'}</span><Measure value={result} /></div>
        <div class="q-bar-track" aria-hidden="true">
          {a.value !== undefined && <span class="q-reference-outline" style={{ width: `${100 * a.value / maximum}%` }} />}
          {result.value !== undefined && <span class={`q-bar-fill ${i ? 'candidate' : 'reference'}`} style={{ width: `${100 * result.value / maximum}%` }} />}
        </div>
        {result.value === undefined && <p class="q-status-note">{result.note}</p>}
      </div>;
    })}</div>
    <div class="q-matchup-result"><span>Candidate − reference</span><Delta delta={delta} percent={percent} zero={a.value === 0 && b.value !== undefined} /></div>
    <p class="q-caption"><i class="q-dotted-key" /> Dotted outline: reference wall time. Negative means the candidate took less time.</p>
  </section>;
}

function Distribution({ pairs, selected, reference, candidate, select }: {
  pairs: ModelPair[]; selected: string; reference: string; candidate: string; select: (id: string) => void;
}) {
  const [active, setActive] = useState<string>();
  const [plotWidth, setPlotWidth] = useState(600);
  const plot = useRef<HTMLDivElement>(null);
  const points = pairs.filter(p => p.delta !== undefined).sort((a, b) => a.delta! - b.delta!);
  useEffect(() => {
    if (!plot.current) return;
    const observer = new ResizeObserver(([entry]) => setPlotWidth(entry.contentRect.width));
    observer.observe(plot.current);
    return () => observer.disconnect();
  }, [points.length > 0]);
  const limit = Math.max(.01, ...points.map(p => Math.abs(p.delta!))) * 1.08;
  const lanes: number[] = [];
  const dots = points.map(pair => {
    const x = 50 + 47 * pair.delta! / limit;
    let lane = lanes.findIndex(last => x - last > 1800 / Math.max(1, plotWidth));
    if (lane < 0) lane = lanes.length;
    lanes[lane] = x;
    return { pair, x, lane };
  });
  const focused = pairs.find(p => p.id === active);
  const height = Math.max(92, lanes.length * 17 + 30);
  return <section class="panel q-distribution">
    <Title title="Where the difference lives" note="Each dot is one paired query · candidate − reference, in seconds" />
    {points.length ? <><div ref={plot} class="q-dot-plot" style={{ height: `${height}px` }}>
      <span class="q-dot-zero" aria-hidden="true" />
      {dots.map(({ pair, x, lane }) => {
        const detail = `${pair.name} · ${label(reference)} ${durationText(pair.reference)} · ${label(candidate)} ${durationText(pair.candidate)} · difference ${deltaText(pair.delta)}`;
        return <button key={pair.id} class={`q-dot ${tone(pair.delta)}`} style={{ left: `${x}%`, bottom: `${20 + lane * 17}px` }} aria-label={detail} title={detail}
          aria-pressed={selected === pair.id} onMouseEnter={() => setActive(pair.id)} onMouseLeave={() => setActive(undefined)} onFocus={() => setActive(pair.id)} onBlur={() => setActive(undefined)} onClick={() => select(pair.id)} />;
      })}
    </div><div class="q-dot-axis"><span>{deltaText(-limit)} · faster</span><span>0</span><span>{deltaText(limit)} · slower</span></div></>
      : <p class="empty">No successful exact-ID pairs for this scope. Missing and unsuccessful observations are not plotted as zero.</p>}
    <div class="q-dot-readout" aria-live="polite">{focused ? <><strong>{focused.name}</strong><span>{durationText(focused.reference)} → {durationText(focused.candidate)}</span><Delta {...focused} zero={focused.reference.value === 0} /></> : <span>Hover or focus a dot to inspect. Activate it to open query detail. The table below includes every state.</span>}</div>
  </section>;
}

function HeatCell({ index, runs, run, engine, reference, batch, id, metric, selected, select, mini = false }: {
  index: TimingIndex; runs: Run[]; run: Run; engine: string; reference: string; batch: number; id: string;
  metric: HeatMetric; selected: boolean; select: () => void; mini?: boolean;
}) {
  const result = historical(index, runs, run, engine, reference, batch, id, metric);
  const value = result.current;
  const color = value.state === 'failed' ? 'q-failed' : tone(metric === 'absolute' ? value.value === undefined ? undefined : 0 : result.percent);
  const display = value.value === undefined ? stateLabel(value) : metric === 'absolute' ? durationText(value) : result.percent === undefined ? 'No baseline' : deltaText(result.percent, '%');
  const title = `${short(run.commit_sha)} · ${id} · ${label(engine)} · ${durationText(value)} · ${value.note} · ${result.label}${metric !== 'absolute' ? ` · ${deltaText(result.delta)} · ${deltaText(result.percent, '%')}${result.baseline?.value === 0 ? ' (zero reference)' : ''}` : ''}`;
  return <button class={`q-cell ${mini ? 'q-mini-cell' : ''} ${color}`} data-commit={run.commit_sha} aria-label={title} title={title} aria-pressed={selected} onClick={select}
    style={{ '--q-strength': `${metric === 'absolute' ? Math.min(45, 12 + Math.log1p(value.value ?? 0) * 9) : Math.min(35, 10 + Math.log1p(Math.abs(result.percent ?? 0)) * 4)}%` }}>{mini ? null : display}</button>;
}

function QueryDetail({ pair, index, runs, run, reference, candidate, batch, nav, change }: {
  pair: ModelPair; index: TimingIndex; runs: Run[]; run: Run; reference: string; candidate: string; batch: number; nav: Nav; change: Change;
}) {
  return <section class="panel q-query-detail" id="selected-query" aria-label="Selected query detail">
    <div class="q-panel-toolbar"><Title title={pair.name} note={`${pair.id} · Batch ${batch} · ${short(run.commit_sha)}`} /><a class="control" href={nav('queries', { model: pair.id })}>Query explorer →</a></div>
    <div class="q-detail-top"><div><span class="eyebrow">MEASURED QUERY DIFFERENCE</span><Delta {...pair} zero={pair.reference.value === 0 && pair.candidate.value !== undefined} /></div><span class="q-subtle">Model observations are not batch wall time.</span></div>
    <div class="q-detail-engines">{([[reference, pair.reference], [candidate, pair.candidate]] as const).map(([id, result], i) => {
      const row = result.row;
      return <div key={i}><h3><EngineIcon id={id} />{id ? label(id) : 'No reference selected'} <Measure value={result} /></h3>
        <dl class="q-facts"><div><dt>Status</dt><dd>{valueText(row?.status)} · {result.note}</dd></div>
          <div><dt>Layer / resource type</dt><dd>{valueText(row?.layer)} / {valueText(row?.resource_type)}</dd></div>
          <div><dt>Execution mode</dt><dd>{row?.incremental === true ? 'Recorded incremental' : row?.incremental === false ? 'Recorded non-incremental' : 'Unknown · no recorded flag'}</dd></div>
          <div><dt>Mode evidence</dt><dd>{valueText(row?.incremental_reason)}</dd></div>
          <div><dt>Rows affected</dt><dd>{valueText(row?.rows_affected)} <small>(not input rows)</small></dd></div></dl>
      </div>;
    })}</div>
    <details class="q-history"><summary>Query history · {runs.length} commits · measured durations</summary>
      <div class="q-scroll"><table class="q-table"><thead><tr><th>Commit (UTC)</th><th>{reference ? label(reference) : 'No reference'}</th><th>{label(candidate)}</th><th>Difference</th></tr></thead><tbody>
        {[...runs].reverse().map((r, i) => {
          const a = measurement(index, r, reference, batch, pair.id), b = measurement(index, r, candidate, batch, pair.id);
          return <tr key={`${r.commit_sha}:${i}`}><th><button class="q-text-button" onClick={() => change({ commit: r.commit_sha })}>{short(r.commit_sha)}</button> <small>{date(r.committed_at)}</small></th><td><Measure value={a} /></td><td><Measure value={b} /></td><td><Delta {...difference(b, a)} zero={a.value === 0 && b.value !== undefined} /></td></tr>;
        })}</tbody></table></div>
    </details>
    <p class="q-caption">SQL text, compile timing, dbt materialization, input footprint and parity evidence: {unavailable}. This is a timing comparison, not a SQL diff.</p>
  </section>;
}

function Reproducibility({ dataset, run, batch, reference, candidate, a, b, nav }: {
  dataset: Dataset; run: Run; batch: number; reference: string; candidate: string; a: Measurement; b: Measurement; nav: Nav;
}) {
  const insert = batchInsertPercent(run, batch);
  const source = typeof dataset.source === 'string' ? dataset.source : dataset.source.name;
  const workflow = safeLink(run.run_url);
  const engineVersions = versions(run);
  return <details class="panel q-repro">
    <summary><span><strong>Reproducibility & run evidence</strong><small>{valueText(run.runner)} · {short(run.commit_sha)} · Batch {batch}</small></span><span class="q-subtle">Expand recorded provenance</span></summary>
    <div class="q-repro-body"><dl class="q-facts">
      <div><dt>Benchmark commit</dt><dd><a href={`https://github.com/openivm/ivm-bench/commit/${run.commit_sha}`} target="_blank" rel="noreferrer">{run.commit_sha}</a><small>{run.subject}</small></dd></div>
      <div><dt>Workflow / attempt</dt><dd>{workflow ? <a href={workflow} target="_blank" rel="noreferrer">{valueText(run.workflow)} · {valueText(run.run_id)}</a> : valueText(run.workflow)} / {valueText(run.run_attempt)}</dd></div>
      <div><dt>Runner</dt><dd>{valueText(run.runner)}</dd></div>
      <div><dt>Committed (UTC)</dt><dd>{stamp(run.committed_at)}</dd></div>
      <div><dt>Started (UTC)</dt><dd>{stamp(run.started_at)}</dd></div>
      <div><dt>Finished (UTC)</dt><dd>{stamp(run.finished_at)}</dd></div>
      <div><dt>Workload / scale</dt><dd>{run.workload} / SF{valueText(run.scale_factor)}</dd></div>
      <div><dt>Batch / recorded insert</dt><dd>Batch {batch} / {insert === undefined ? unavailable : `${insert}%`}</dd></div>
      <div><dt>Mode / experiments file</dt><dd>{valueText(run.mode)} / {valueText(run.experiments_file)}</dd></div>
      <div><dt>Source</dt><dd>{safeLink(source) ? <a href={source} target="_blank" rel="noreferrer">{source}</a> : source}</dd></div>
      <div><dt>Generated (UTC)</dt><dd>{stamp(dataset.report.generatedAt)}</dd></div>
      <div><dt>Pinned ETag</dt><dd><code>{dataset.etag ?? 'Local file · no HTTP ETag'}</code></dd></div>
      <div><dt>Engine versions</dt><dd>{engineVersions.size ? [...engineVersions].map(([name, version]) => `${name}: ${version}`).join(' · ') : unavailable}</dd></div>
      <div><dt>Hardware / OS / installed RAM</dt><dd>{unavailable}</dd></div>
      <div><dt>Runtime configuration / container image</dt><dd>{unavailable}</dd></div>
      <div><dt>Upstream source revisions</dt><dd>{unavailable}</dd></div>
    </dl>
    <h3>Selected batch resource observations</h3><div class="q-detail-engines">{([[reference, a], [candidate, b]] as const).map(([id, result], i) => {
      return <div key={i}><h3>{id ? label(id) : 'No reference selected'}</h3><dl class="q-facts">
        <div><dt>Batch status</dt><dd>{result.note}</dd></div>
        <div><dt>Peak container memory</dt><dd>{result.row?.peak_memory_mb == null ? unavailable : human(result.row.peak_memory_mb, 'MB')}</dd></div>
        <div><dt>Compute CPU time</dt><dd>{result.row?.compute_cpu_time_s == null ? unavailable : human(result.row.compute_cpu_time_s, 's')}</dd></div>
      </dl></div>;
    })}</div>
    <p class="q-caption">Container memory is observed usage, not installed host RAM. Runner names do not establish equivalent hardware. <a href={nav('commits', { commit: run.commit_sha, batch: String(batch), engine: candidate })}>Open detailed diagnostics</a> · <a href={nav('data')}>Inspect source & validation</a></p></div>
  </details>;
}

export function QueryWorkbench({ dataset, runs, batches, from, filters, explorer, change, nav }: {
  dataset: Dataset; runs: Run[]; batches: Batch[]; from: number; filters: URLSearchParams; explorer: boolean; change: Change; nav: Nav;
}) {
  const requested = filters.get('commit');
  const runner = filters.get('runner') ?? '';
  const workload = filters.get('workload') ?? runs.find(r => r.commit_sha === requested)?.workload ?? runs.at(-1)?.workload ?? '';
  const eligible = runs.filter(r => r.workload === workload && (!runner || r.runner === runner));
  const run = requested ? eligible.find(r => r.commit_sha === requested) : eligible.at(-1);
  const batch = ['1', '2', '3'].includes(filters.get('batch') ?? '') ? Number(filters.get('batch')) : 2;
  const candidate = filters.get('candidate') ?? filters.get('engine') ?? 'spark-openivm';
  const reference = filters.get('reference') === 'none' ? '' : filters.get('reference') ?? (candidate === 'spark-openivm' ? 'spark' : candidate === 'duckdb-openivm' ? 'duckdb' : '');
  const selected = filters.get('model') ?? '';
  const query = filters.get('q') ?? '';
  const layer = filters.get('layer') ?? '';
  const type = filters.get('type') ?? '';
  const sort = filters.get('sort') ?? 'delta';
  const metric: HeatMetric = filters.get('metric') === 'previous' ? 'previous' : filters.get('metric') === 'median' ? 'median' : filters.get('metric') === 'reference' ? 'reference' : 'absolute';
  const since = Math.min(from, run?.committed_at ?? from);
  const [read, setRead] = useState<{ dataset: Dataset; since: number; rows: Row[]; error?: string }>();
  const [retry, setRetry] = useState(0);
  const [shown, setShown] = useState(60);
  const search = useRef<HTMLInputElement>(null);
  const queryScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    setRead(undefined);
    dataset.read('model', { since }).then(rows => { if (active) setRead({ dataset, since, rows }); })
      .catch((error: Error) => { if (active) setRead({ dataset, since, rows: [], error: error.message }); });
    return () => { active = false; };
  }, [dataset, since, retry]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.current?.focus(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => setShown(60), [query, layer, type, candidate, reference, batch, explorer]);
  const current = read?.dataset === dataset && read.since === since ? read : undefined;
  useEffect(() => {
    const container = queryScroll.current;
    if (!explorer || !container) return;
    const reveal = () => {
      const cells = [...container.querySelectorAll<HTMLElement>('.q-cell')];
      const cell = cells.find(c => c.getAttribute('aria-pressed') === 'true') ?? cells.find(c => c.dataset.commit === run?.commit_sha);
      if (cell) revealCell(container, cell, !!selected);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    return () => observer.disconnect();
  }, [explorer, selected, run?.commit_sha, current, query, layer, type, shown]);
  const rows = current?.rows ?? [];
  const modelIndex = useMemo(() => timingIndex(rows, runs, 'model'), [rows, runs]);
  const batchIndex = useMemo(() => timingIndex(batches, runs, 'batch'), [batches, runs]);
  const history = eligible.filter(r => (!run || sameWorkload(r, run)) && (r.committed_at >= from || r.commit_sha === run?.commit_sha));
  const pairs = useMemo(() => run ? pairModels(modelIndex, rows, history, run, reference, candidate, batch) : [], [modelIndex, run, reference, candidate, batch, history]);
  const engineIds = new Set(batches.map(b => b.engine));
  const engines = [...engineIds].sort((a, b) => label(a).localeCompare(label(b)));
  const engineOptions: [string, string][] = [...new Set([...engines, candidate, reference].filter(Boolean))].map(id => [id, `${label(id)}${engineIds.has(id) ? '' : ' (not published)'}`]);
  const filtered = pairs.filter(p => (!query || `${p.id} ${p.name}`.toLowerCase().includes(query.toLowerCase().trim())) && (!layer || p.layer === layer) && (!type || p.type === type)).sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    const av = sort === 'duration' ? a.candidate.value : sort === 'percent' ? a.percent : a.delta;
    const bv = sort === 'duration' ? b.candidate.value : sort === 'percent' ? b.percent : b.delta;
    return av === undefined ? bv === undefined ? a.id.localeCompare(b.id) : 1 : bv === undefined ? -1 : bv - av || a.id.localeCompare(b.id);
  });
  const selectedPair = pairs.find(p => p.id === selected);
  const exact = pairs.filter(p => p.reference.row && p.candidate.row).length;
  const paired = pairs.filter(p => p.delta !== undefined).length;
  const a = run ? measurement(batchIndex, run, reference, batch) : undefined;
  const b = run ? measurement(batchIndex, run, candidate, batch) : undefined;
  const chooseModel = (id: string) => change({ model: id });
  const selectDot = (id: string) => {
    chooseModel(id);
    requestAnimationFrame(() => document.getElementById('selected-query')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };
  const modelAvailable = dataset.report.panels.has('model');
  const ambiguousIds = rows.filter(r => typeof r.model_id !== 'string' || !r.model_id).length;
  return <div class="q-workbench">
    <div class="q-scope-controls">
      <Field name="Workload" value={workload} options={[...new Set(runs.map(r => r.workload))].map(id => [id, id])} change={value => change({ workload: value, runner: '', commit: '' })} />
      <Field name="Runner" value={runner} options={[['', 'All recorded runners'], ...[...new Set(runs.filter(r => r.workload === workload).map(r => String(r.runner ?? '')).filter(Boolean))].map(id => [id, id] as [string, string])]} change={value => change({ runner: value, commit: '' })} />
      <Field name="Selected commit" value={run?.commit_sha ?? requested ?? ''} options={[...(requested && !run ? [[requested, `${short(requested)} (outside scope)`] as [string, string]] : []), ...[...eligible].reverse().map((r, i) => [r.commit_sha, `${short(r.commit_sha)} · ${date(r.committed_at)}${i === 0 ? ' · latest' : ''}`] as [string, string])]} change={value => change({ commit: value })} />
      <Field name="Batch" value={String(batch)} options={[1, 2, 3].map(n => [String(n), `Batch ${n}`])} change={value => change({ batch: value })} />
    </div>
    <div class="q-comparison-controls">
      <span class="eyebrow">COMPARE</span><div class="segments" aria-label="Engine comparison preset">
        <button aria-pressed={reference === 'spark' && candidate === 'spark-openivm'} onClick={() => change({ candidate: 'spark-openivm', reference: 'spark', engine: '' })}>Spark + OpenIVM</button>
        <button aria-pressed={reference === 'duckdb' && candidate === 'duckdb-openivm'} onClick={() => change({ candidate: 'duckdb-openivm', reference: 'duckdb', engine: '' })}>DuckDB + OpenIVM</button>
      </div>
      <Field name="Reference" value={reference} options={[['', 'No reference'], ...engineOptions]} change={value => change({ reference: value || 'none' })} />
      <span class="q-versus">vs</span><Field name="Candidate" value={candidate} options={engineOptions} change={value => change({ candidate: value, reference: 'none', engine: '' })} />
    </div>
    <div class="q-context"><span>{history.length} commits in view · {runner || 'All-runner history (not hardware-controlled)'} · UTC</span><span>Negative Δ = candidate faster</span></div>
    {run && <p class="q-commit-subject"><code>{short(run.commit_sha)}</code> {run.subject}{run.committed_at < from && <strong> · selected commit outside date window</strong>}</p>}
    {!run || !a || !b ? <section class="panel state"><h2>No run in this scope</h2><p>The requested commit is not available for this workload and runner. Select a commit or reset the filters; an older successful run will not be substituted.</p></section> : <>
      {!['spark-openivm', 'duckdb-openivm'].includes(candidate) && <p class="q-notice">Engine timing semantics may differ (for example, Feldera output-completion observations). Exact model IDs do not establish equivalent execution semantics. Choose any reference explicitly.</p>}
      {!explorer && <>
        <BatchMatrix index={batchIndex} runs={history} engines={[...new Set([reference, candidate].filter(Boolean))]} selected={run} batch={batch} mode={filters.get('matrix') ?? ''} change={change} />
        <div class="q-overview-panels"><Matchup reference={reference} candidate={candidate} a={a} b={b} /><Distribution pairs={filtered} selected={selected} reference={reference} candidate={candidate} select={selectDot} /></div>
      </>}
      <section class="panel q-queries">
        <div class="q-panel-toolbar"><Title title={explorer ? 'Query explorer' : 'Query observations'} note={`${paired} comparable pairs · ${exact} exact-ID matches · ${pairs.length - exact} unpaired or missing · ${exact - paired} paired without usable timings`} />
          <a class="q-text-button" href={nav(explorer ? 'overview' : 'queries')}>{explorer ? '← Overview' : 'Explore history →'}</a></div>
        <div class="q-query-controls"><label class="q-search"><span class="q-sr-only">Search queries</span><input ref={search} aria-label="Search queries" placeholder="Find a query or model ID…" value={query} onInput={e => change({ q: e.currentTarget.value }, true)} /><kbd>Ctrl K</kbd></label>
          <Field name="Layer" value={layer} options={[['', 'All layers'], ...[...new Set(pairs.map(p => p.layer).filter(Boolean))].sort().map(v => [v, v] as [string, string])]} change={value => change({ layer: value })} />
          <Field name="Resource type" value={type} options={[['', 'All types'], ...[...new Set(pairs.map(p => p.type).filter(Boolean))].sort().map(v => [v, v] as [string, string])]} change={value => change({ type: value })} />
          <Field name="Sort queries" value={sort} options={[['delta', 'Difference (largest first)'], ['percent', 'Percent change (largest first)'], ['duration', 'Candidate duration'], ['name', 'Query name']]} change={value => change({ sort: value })} />
          {explorer && <Field name="Heatmap metric" value={metric} options={[['absolute', 'Absolute seconds'], ['reference', 'Same-commit reference %'], ['previous', 'Previous observed commit %'], ['median', 'Trailing median %']]} change={value => change({ metric: value })} />}
        </div>
        {!modelAvailable ? <p class="empty">{unavailable}: model section {dataset.report.unavailable.get('model') ?? 'was not published'}.</p>
          : !current ? <p class="empty" role="status">Reading query observations from Parquet…</p>
          : current.error ? <div class="empty" role="alert">{current.error} <button class="control" onClick={() => setRetry(n => n + 1)}>Retry model read</button></div>
          : !filtered.length ? <p class="empty">No query observations match this scope and search.</p>
          : <><div class="q-scroll" ref={queryScroll} role="region" aria-label={explorer ? 'Query by commit heatmap' : 'Query comparison table'} tabIndex={0}>
            <table class={`q-table ${explorer ? 'q-explorer-table' : ''}`}><thead><tr><th scope="col">Query / model</th>
              {explorer ? history.map((r, i) => <th key={`${r.commit_sha}:${i}`} scope="col"><span>{date(r.committed_at)}</span><code>{short(r.commit_sha)}</code></th>) : <><th scope="col">{reference ? label(reference) : 'No reference'}</th><th scope="col">{label(candidate)}</th><th scope="col">Difference</th><th scope="col">Candidate history</th></>}
            </tr></thead><tbody>{filtered.slice(0, shown).map(pair => <tr key={pair.id} class={selected === pair.id ? 'q-selected-row' : ''}>
              <th scope="row"><button class="q-query-name" aria-pressed={selected === pair.id} onClick={() => chooseModel(pair.id)} title={pair.id}>{pair.name}<small>{pair.layer || 'Unknown layer'} · {pair.type || 'Unknown type'}</small></button></th>
              {explorer ? history.map((r, i) => <td key={`${r.commit_sha}:${i}`}><HeatCell index={modelIndex} runs={history} run={r} engine={candidate} reference={reference} batch={batch} id={pair.id} metric={metric} selected={selected === pair.id && r.commit_sha === run.commit_sha} select={() => change({ model: pair.id, commit: r.commit_sha })} /></td>)
                : <><td><Measure value={pair.reference} /></td><td><Measure value={pair.candidate} /></td><td><Delta {...pair} zero={pair.reference.value === 0 && pair.candidate.value !== undefined} /></td><td><div class="q-mini-history">{history.slice(-12).map((r, i) => <HeatCell key={`${r.commit_sha}:${i}`} index={modelIndex} runs={history} run={r} engine={candidate} reference={reference} batch={batch} id={pair.id} metric="reference" selected={selected === pair.id && r.commit_sha === run.commit_sha} select={() => change({ model: pair.id, commit: r.commit_sha })} mini />)}</div></td></>}
            </tr>)}</tbody></table></div>
            <div class="q-table-foot"><span>{Math.min(shown, filtered.length)} of {filtered.length} queries shown{selected && !filtered.some(p => p.id === selected) ? ' · selected query is outside the current search' : ''}</span>
              {shown < filtered.length && <button class="control" onClick={() => setShown(n => n + 60)}>Show 60 more</button>}
              <span>{explorer ? `${label(candidate)} · ${metric === 'absolute' ? 'Lighter = longer duration (log color scale)' : metric === 'reference' ? `vs ${reference ? label(reference) : 'no reference selected'}` : metric === 'previous' ? 'vs previous observed comparable commit' : 'vs successful values in prior 10 comparable commits'}` : 'Mini history: latest 12 visible commits, candidate vs reference'}</span></div>
          </>}
        <p class="q-caption">Pairing uses exact model_id within this source, workload, scale, commit and batch. Failed, skipped, missing and ambiguous records never become zero. A zero reference has no percentage change.{ambiguousIds > 0 && ` ${ambiguousIds} records lack a usable model ID and cannot be paired.`}</p>
      </section>
      {selectedPair ? <QueryDetail pair={selectedPair} index={modelIndex} runs={history} run={run} reference={reference} candidate={candidate} batch={batch} nav={nav} change={change} />
        : selected ? <section class="panel q-selection-empty"><h2>Selected query unavailable in this scope</h2><code>{selected}</code><p>The selection is preserved. Choose another query or restore its scope.</p></section>
        : <div class="q-selection-hint">Select a query, dot or history cell to inspect its measurements and recorded execution mode.</div>}
      <Reproducibility dataset={dataset} run={run} batch={batch} reference={reference} candidate={candidate} a={a} b={b} nav={nav} />
    </>}
  </div>;
}
