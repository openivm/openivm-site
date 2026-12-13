import type { RunRow } from '../data/api';
import { useLabels } from '../labels';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { CSSProperties, KeyboardEvent } from 'preact/compat';
import { href } from '../app/routes.js';
import { CommitMatrix } from '../heatmap/CommitMatrix.js';
import type { MachineBadgeData } from '../heatmap/CommitMatrix.js';
import { commitStamp, signed, timing, tone } from '../heatmap/timing-matrix.js';
import { durationChange, heatStrength, medianRow, percentHeatCap, secondsOf, seriesKeys } from '../heatmap/metrics.js';
import type { SeriesKey, TrendData, TrendModel } from '../heatmap/metrics.js';
import { ModelParity, RunParity } from './parity.js';
import './overview.css';


const phaseRoles = { create: 'Context', incremental: 'OpenIVM', spark: 'Without OpenIVM' };

const phaseValue = (value: string): SeriesKey => seriesKeys.find(phase => phase === value) ?? 'incremental';

export function WallClock({ run, phases }: { run: RunRow; phases: Partial<Record<SeriesKey, number>> }) {
  const { phaseLabels, family } = useLabels();
  const { change, percent } = durationChange(
    phases.spark, phases.incremental,
  );
  const values = Object.values(phases);
  const max = Math.max(0, ...values), min = values.length ? Math.min(...values) : 0;
  const barWidth = (seconds: number) => `${max ? 100 * seconds / max : 0}%`;
  const bar = (phase: SeriesKey) => {
    const value = phases[phase];
    const reference = phase === 'incremental' && change !== undefined ? phases.spark : undefined;
    const hasGap = reference !== undefined && value !== undefined && !!change;
    return <div className="overview-wall-contender"><small>{phaseRoles[phase]}</small><span>{phaseLabels[phase]}</span>
      {(phase === 'create' || value === undefined) && <strong>{timing(value)}</strong>}
      {value !== undefined && <span className="overview-track" aria-hidden={phase === 'create' || undefined}
        title={reference === undefined ? undefined : `Dotted outline: engine without OpenIVM, ${timing(reference)}`}>
        <i style={{ width: barWidth(value), background: `color-mix(in srgb, var(--slow) ${max === min ? 50 : 100 * (value - min) / (max - min)}%, var(--fast))` }}>
          {phase !== 'create' && <strong>{timing(value)}</strong>}
        </i>
        {reference !== undefined && <span className="overview-wall-reference" aria-hidden="true" style={{ width: barWidth(reference) }} />}
        {hasGap && <span className={`overview-wall-gap-range${tone(change)}`} aria-hidden="true"
          style={{ insetInlineStart: barWidth(Math.min(value, reference)), width: barWidth(Math.abs(change)) }} />}
      </span>}
      {reference !== undefined && <p className="overview-wall-caption">
        <span>Dotted: engine without OpenIVM</span>
        {hasGap && <span className={`overview-wall-gap${tone(change)}`}>
          <strong>{signed(change, ' s')}</strong> {change < 0 ? 'OpenIVM lead' : 'gap to close'}
        </span>}
      </p>}
    </div>;
  };
  return <section className="panel overview-wall" aria-labelledby="wall-title">
    <div className="overview-wall-header"><p className="eyebrow">Batch 2 / Batch wall clock</p>
      <RunParity status={run.parity_status} />
    </div>
    <h2 id="wall-title">{family} with and without OpenIVM</h2>
    <strong className="overview-wall-change" aria-live="polite">{change === undefined ? 'Batch 2 comparison unavailable' : <>
      <u className={tone(change).trim()}>{signed(change, ' s')}</u> · <u className={tone(percent).trim()}>{percent === undefined ? 'Percentage unavailable' : signed(percent, '%')}</u>
      {' · '}{change < 0 ? 'OpenIVM faster' : change > 0 ? 'OpenIVM slower' : 'Unchanged'}
    </>}</strong>
    <p className="overview-note">OpenIVM minus the same engine without OpenIVM, at the same commit and Batch 2. Recorded engine-batch wall time, not summed model time.</p>
    <div className="overview-wall-phases">
      {bar('create')}
      <fieldset className="overview-wall-versus">
        <legend>Versus</legend>
        <div className="overview-wall-matchup">
          {bar('incremental')}
          <span className="overview-wall-vs" aria-hidden="true">VS</span>
          {bar('spark')}
        </div>
      </fieldset>
    </div>
    <p className="overview-note">Bars share a zero baseline. Green is shorter; red is longer. Execution order and cache policy: Data not available yet.</p>
  </section>;
}

function MiniHistory({ commits, model, phase, selected }: {
  commits: TrendData['commits']; model: TrendModel; phase: SeriesKey; selected: string;
}) {
  const { phaseLabels } = useLabels();
  const { cells } = medianRow(commits.map(commit => secondsOf(model.samples.get(commit.id)?.[phase])));
  const faster = cells.filter(cell => (cell.percent ?? 0) < 0).length;
  const slower = cells.filter(cell => (cell.percent ?? 0) > 0).length;
  const missing = cells.filter(cell => cell.percent === undefined).length;
  return <span className="overview-mini-history">
    <span className="overview-sr">{phaseLabels[phase]} history: {faster} faster, {slower} slower, {missing} not comparable, versus this model’s phase median.</span>
    {commits.map((commit, i) => {
      const { seconds, percent } = cells[i];
      const active = commit.id === selected;
      const details = `${commit.sha.slice(0, 7)} · ${commitStamp(commit)} · ${phaseLabels[phase]} · ${seconds === undefined ? 'Not measured' : timing(seconds)} · ${percent === undefined ? 'Not comparable' : `${signed(percent, '%')} vs median`}${active ? ' · Selected commit' : ''}`;
      return <span key={commit.id} aria-hidden="true" className={`overview-mini-commit${tone(percent)}${active ? ' is-current' : ''}${seconds === undefined ? ' is-missing' : ''}`}
        title={details} style={{ '--heat': `${heatStrength(percent, percentHeatCap)}%` } as CSSProperties} />;
    })}
  </span>;
}

export function ModelExplorer({ data, selected, select, machinesByRun }: {
  data: TrendData; selected: string; select: (id: string) => void; machinesByRun: ReadonlyMap<string, MachineBadgeData>;
}) {
  const { phaseLabels } = useLabels();
  const phaseOptions = seriesKeys.map(phase => <option key={phase} value={phase}>{phaseLabels[phase]}</option>);
  const [query, setQuery] = useState('');
  const [material, setMaterial] = useState('');
  const [first, setFirst] = useState<SeriesKey>('spark');
  const [second, setSecond] = useState<SeriesKey>('incremental');
  const [inspect, setInspect] = useState<SeriesKey>('incremental');
  const [sort, setSort] = useState('elapsed');
  const [descending, setDescending] = useState(true);
  const [percent, setPercent] = useState(true);
  const [wide, setWide] = useState(false);
  const [activePoint, setActivePoint] = useState<string>();
  const [modelName, setModelName] = useState<string>();
  const detailHeading = useRef<HTMLHeadingElement>(null);

  const current = data.models.filter(model => model.samples.has(selected));
  const materials = [...new Set(current.flatMap(model =>
    Object.values(model.samples.get(selected) ?? {}).flatMap(sample => sample.kind ? [sample.kind] : [])))].sort();
  const filterMaterial = materials.includes(material) ? material : '';
  const models = current.filter(model => model.name.toLowerCase().includes(query.trim().toLowerCase())
    && (!filterMaterial || Object.values(model.samples.get(selected) ?? {}).some(sample => sample.kind === filterMaterial)))
    .map(model => {
      const sample = model.samples.get(selected);
      const a = secondsOf(sample?.[first]), b = secondsOf(sample?.[second]);
      return { model, a, b, mode: sample?.[second]?.mode, ...durationChange(a, b) };
    }).sort((a, b) => a.model.name.localeCompare(b.model.name));
  const points = models.filter(item => item.change !== undefined);
  const max = Math.max(.01, ...points.map(item => Math.abs(item.change ?? 0))) * 1.06;
  const magnitude = (item: typeof models[number]) => percent ? item.percent : item.change;
  const extent = percent ? percentHeatCap : Math.max(0, ...points.map(item => Math.abs(item.change ?? 0)));
  const score = (item: typeof models[number]) => sort === 'change' ? magnitude(item) : item.a === undefined && item.b === undefined ? undefined : Math.max(item.a ?? 0, item.b ?? 0);
  const direction = descending ? -1 : 1;
  const ranked = [...models].sort((a, b) => {
    if (sort === 'name') return direction * a.model.name.localeCompare(b.model.name);
    const left = score(a), right = score(b);
    return left === undefined ? right === undefined ? 0 : 1 : right === undefined ? -1 : direction * (left - right);
  });
  const chosen = data.models.find(model => model.id === modelName) ?? ranked[0]?.model;
  const chosenName = chosen?.id;
  useEffect(() => {
    if (chosenName !== undefined) setModelName(name => name ?? chosenName);
  }, [chosenName]);
  const measurement = chosen?.samples.get(selected)?.[inspect];
  const pointLabel = ({ model, a, b, change }: typeof models[number]) => `${model.name} · ${timing(a)} → ${timing(b)} · ${signed(change, ' s')}`;
  const focusedIndex = Math.max(0, points.findIndex(item => item.model.id === activePoint));
  const focused = points.find(item => item.model.id === activePoint);

  function choose(model: TrendModel) {
    setModelName(model.id);
    detailHeading.current?.focus({ preventScroll: true });
    detailHeading.current?.scrollIntoView({ block: 'start' });
  }
  function selectCommit(id: string) {
    setModelName(chosen?.id);
    setActivePoint(undefined);
    select(id);
  }
  function movePoint(event: KeyboardEvent<HTMLButtonElement>, i: number) {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1
      : event.key === 'ArrowLeft' ? Math.max(0, i - 1) : event.key === 'ArrowRight' ? Math.min(points.length - 1, i + 1) : undefined;
    if (next === undefined) return;
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
  }
  const seriesCell = (model: TrendModel, value: number | undefined, phase: SeriesKey) => <span>
    <small>{phaseLabels[phase]}</small>{value === undefined ? model.samples.get(selected)?.[phase]?.status ?? 'Missing' : timing(value)}
    <MiniHistory commits={data.commits} model={model} phase={phase} selected={selected} />
  </span>;

  return <section className="overview-models" aria-labelledby="overview-models-title">
    <div className="overview-model-heading">
      <div><h2 id="overview-models-title">Explore models</h2><p className="overview-legend overview-note">
        <span className="overview-engine-spark">{phaseLabels.spark}</span><span className="overview-engine-ivm">{phaseLabels.incremental}</span>
      </p></div>
      <label className="field">Find a model<input type="search" placeholder="Search model names" value={query} onInput={event => setQuery(event.currentTarget.value)} /></label>
    </div>
    <label className="field">Model layer / resource type<select value={filterMaterial} onChange={event => setMaterial(event.currentTarget.value)}>
      <option value="">All recorded kinds</option>{materials.map(value => <option key={value}>{value}</option>)}
    </select></label>
    <div className="overview-model-batches">
      <label className="field">First batch<select value={first} onChange={event => setFirst(phaseValue(event.currentTarget.value))}>{phaseOptions}</select></label>
      <label className="field">Second batch<select value={second} onChange={event => setSecond(phaseValue(event.currentTarget.value))}>{phaseOptions}</select></label>
    </div>
    <div className="panel overview-plot">
      <div className="overview-model-heading">
        <h3>Per-model duration change</h3>
        <button type="button" className="overview-control" aria-pressed={wide} onClick={() => setWide(!wide)}>Widen points</button>
        <label className="field">Inspect phase<select value={inspect} onChange={event => setInspect(phaseValue(event.currentTarget.value))}>{phaseOptions}</select></label>
      </div>
      <p className="overview-note">Second minus first batch in seconds, by model name. Below zero is faster. Focus or hover a point for both times; activate it to inspect the model.</p>
      {points.length ? <div className="overview-scatter">
        <div className="overview-scatter-axis" aria-hidden="true"><span>{signed(max, ' s')}</span><span>0 s</span><span>{signed(-max, ' s')}</span></div>
        <div className={`overview-points${wide ? ' is-wide' : ''}`} onMouseLeave={() => setActivePoint(undefined)}>
          {points.map((item, index) => <button key={item.model.id} type="button" className={`overview-point${tone(item.change)}`}
            tabIndex={index === focusedIndex ? 0 : -1} aria-label={pointLabel(item)} title={pointLabel(item)}
            style={{ '--position': `${50 - 50 * (item.change ?? 0) / max}%` } as CSSProperties}
            onFocus={() => setActivePoint(item.model.id)} onMouseEnter={() => setActivePoint(item.model.id)}
            onClick={() => choose(item.model)} onKeyDown={event => movePoint(event, index)} />)}
        </div>
      </div> : <p className="overview-note">No paired measurements match these filters.</p>}
      <p className="overview-note overview-point-tip">{focused ? pointLabel(focused) : `${points.length} paired models · ${phaseLabels[second]} minus ${phaseLabels[first]}`}</p>
    </div>
    <div className="overview-rank-controls">
      <label className="field">Sort by<select value={sort} onChange={event => setSort(event.currentTarget.value)}><option value="elapsed">Longest elapsed</option><option value="change">Duration change</option><option value="name">Model name</option></select></label>
      <label className="field">Order<select value={descending ? 'desc' : 'asc'} onChange={event => setDescending(event.currentTarget.value === 'desc')}><option value="desc">Descending</option><option value="asc">Ascending</option></select></label>
      <label className="field">Change heatmap<select value={percent ? 'percent' : 'seconds'} onChange={event => setPercent(event.currentTarget.value === 'percent')}><option value="percent">Percent</option><option value="seconds">Seconds</option></select></label>
      <p className="overview-note">{models.length} / {current.length} models</p>
    </div>
    <p className="overview-note">{phaseLabels[first]} → {phaseLabels[second]}. A negative change means the second run is faster.</p>
    <p className="overview-note">Mini heatmaps run oldest to newest. Green is faster than the model’s median for that phase, red is slower, and the outline marks the selected commit. Select a row to zoom in.</p>
    <div className="overview-results" aria-label="Model results">{ranked.map(item =>
      <button key={item.model.id} type="button" className="overview-model-row" aria-pressed={chosen === item.model} aria-controls="overview-model-detail" onClick={() => choose(item.model)}>
        <strong>{item.model.name}<ModelParity evidence={item.model.samples.get(selected)?.incremental ?? item.model.samples.get(selected)?.spark} /></strong>{seriesCell(item.model, item.a, first)}{seriesCell(item.model, item.b, second)}
        <span className={`overview-model-change${tone(item.change)}`} style={{ '--heat': `${heatStrength(magnitude(item), extent)}%` } as CSSProperties}>
          <small>Change</small>{signed(magnitude(item), percent ? '%' : ' s')}
        </span>
        <span><small>Second batch mode</small>{item.mode ?? 'Not recorded'}</span>
      </button>)}</div>
    <div id="overview-model-detail" className="panel overview-detail">
      <h3 ref={detailHeading} tabIndex={-1}>Selected model</h3>
      {chosen ? <>
        <strong><a href={href(`query/${encodeURIComponent(chosen.project)}/${encodeURIComponent(chosen.id)}`, new URLSearchParams(location.hash.split("?")[1]))}>{chosen.name}</a><ModelParity evidence={chosen.samples.get(selected)?.incremental ?? chosen.samples.get(selected)?.spark} /></strong>
        <p>{phaseLabels[inspect]} · {timing(secondsOf(measurement))}{measurement
          ? [measurement.kind, measurement.status, measurement.mode].filter(Boolean).map(value => ` · ${value}`).join('')
          : ' · Not recorded for this run'}</p>
        <CommitMatrix model title="Model duration by commit" baseline="Each row’s baseline is this model’s median successful duration for that phase across the displayed commits."
          commits={data.commits} selected={selected} select={selectCommit} machinesByRun={machinesByRun}
          modelName={chosen.name} batch3={id => chosen.samples.get(id)?.batch3}
          duration={(id, phase) => secondsOf(chosen.samples.get(id)?.[phase])}
          state={(id, phase) => chosen.samples.get(id)?.[phase]?.status ?? 'Missing'} />
      </> : <p>No matching model to inspect.</p>}
    </div>
  </section>;
}

