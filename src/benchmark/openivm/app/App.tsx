import { useEffect, useMemo, useState } from 'preact/hooks';
import { epoch, openDataset } from '../../data';
import type { Dataset, Meter, Row, Run } from '../../data';
import { FamilyContext } from '../labels';
import { toSnapshot } from '../data/api';
import { CommitMatrix, MachineBadge } from '../heatmap/CommitMatrix';
import type { MachineBadgeData } from '../heatmap/CommitMatrix';
import { WallClock, ModelExplorer } from '../views/overview';
import { HeatmapPage, ProjectView, QueryView } from '../views/trend';
import { RunDock } from '../views/run-metadata';
import { href, readLocation } from './routes';
import { windowCommits } from './trend-scope';
import '../site.css';
import './adaptations.css';

const parquetRoot = 'https://ivmbench.blob.core.windows.net/parquet';
const sources = { 10: import.meta.env.VITE_PARQUET_URL ?? `${parquetRoot}/_server.parquet`, 100: `${parquetRoot}/sf100/_server.parquet` };
interface Loaded { dataset: Dataset; runs: Run[]; batches: Row[]; models: Row[] }
const utc = (value: unknown) => Number.isFinite(epoch(value)) ? new Date(epoch(value)).toISOString().replace('T', ' ').replace('Z', ' UTC') : 'Data not available yet';

export default function App({ active, customSource }: { active: boolean; customSource?: string | File }) {
  const [route, setRoute] = useState(readLocation);
  const { page, params, segments } = route;
  const [revision, setRevision] = useState(0);
  const [theme, setTheme] = useState(() => localStorage.getItem('openivm-engines-theme') ?? 'dark');
  const [result, setResult] = useState<{ request: object; data?: Loaded; error?: string }>();
  const [meter, setMeter] = useState<Meter>({ bytes: 0, size: 0, requests: 0 });
  const sf = params.get('sf') === '100' ? 100 : 10;
  const family = params.get('family') === 'duckdb' ? 'duckdb' : 'spark';
  const custom = customSource;
  const source = custom ?? sources[sf];
  const request = useMemo(() => ({ source, revision }), [source, revision]);
  const current = result?.request === request ? result : undefined;
  const data = current?.data;
  const overview = page === 'overview', commitPage = page === 'commit';
  const trend = ['heatmap', 'project', 'query'].includes(page);
  const showDock = overview || commitPage;
  const dark = theme !== 'light';
  useEffect(() => {
    const update = () => { if (location.hash.startsWith('#openivm/')) setRoute(readLocation()); };
    window.addEventListener('hashchange', update); window.addEventListener('popstate', update);
    return () => { window.removeEventListener('hashchange', update); window.removeEventListener('popstate', update); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setMeter({ bytes: 0, size: 0, requests: 0 });
    void openDataset(request.source, value => { if (!controller.signal.aborted) setMeter(value); }, controller.signal)
      .then(async dataset => {
        const [runs, batches, models] = await Promise.all([
          dataset.read('run'), dataset.read('engine_batch', {}, ['status', 'duration_s', 'error_message']),
          dataset.report.panels.has('model') ? dataset.read('model') : Promise.resolve([]),
        ]);
        if (!controller.signal.aborted) setResult({ request, data: {
          dataset, runs: (runs as Run[]).sort((a, b) => a.committed_at - b.committed_at || a.commit_sha.localeCompare(b.commit_sha)), batches, models,
        } });
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ request, error: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [request]);
  function update(key: string, value: string, replace = false) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key === 'sf' || key === 'project' || key === 'runner') next.delete('commit');
    const path = page === 'commit' && (key === 'sf' || key === 'project' || key === 'runner') ? 'overview' : segments.map(encodeURIComponent).join('/');
    const nextHash = href(path, next);
    if (nextHash === location.hash) return;
    if (replace) history.replaceState(history.state, '', nextHash); else history.pushState(history.state, '', nextHash);
    window.dispatchEvent(new Event('hashchange'));
  }
  const projects = [...new Set(data?.runs.filter(run => run.scale_factor === sf).map(run => run.workload) ?? [])];
  const fixedProject = page === 'project' || page === 'query' ? segments[1] : undefined;
  const equivalent = fixedProject && projects.filter(name => name.replace(/\/sf\d+$/, '') === fixedProject.replace(/\/sf\d+$/, ''));
  const project = fixedProject ? projects.includes(fixedProject) ? fixedProject : equivalent?.length === 1 ? equivalent[0] : fixedProject
    : projects.includes(params.get('project') ?? '') ? params.get('project')! : projects.at(-1) ?? '';
  useEffect(() => {
    if (fixedProject && project && fixedProject !== project) {
      const next = [...segments]; next[1] = project;
      history.replaceState(history.state, '', href(next.map(encodeURIComponent).join('/'), params));
      window.dispatchEvent(new Event('hashchange'));
    }
  }, [fixedProject, project]);
  const runner = params.get('runner') ?? '';
  const windowValue = ['10', '30', '90', 'all'].includes(params.get('window') ?? '') ? params.get('window')! : '30';
  const limit = windowValue === 'all' ? undefined : Number(windowValue);
  const runners = [...new Set(data?.runs.filter(run => run.workload === project && run.scale_factor === sf).map(run => String(run.runner ?? 'Not recorded')) ?? [])].sort();
  const fleet = useMemo(() => new Map(runners.map((name, i) => [name, { number: i + 1, color: ['#7dc9ff', '#e9da72', '#ff7a91', '#77c7a8'][i % 4] }])), [runners.join('\0')]);
  const snapshot = useMemo(() => data ? toSnapshot(data.runs, data.batches, data.models, family, project, sf, runner) : undefined, [data, family, project, sf, runner]);
  const commits = snapshot ? windowCommits(snapshot.commits, limit) : [];
  const wanted = commitPage ? segments[1] : params.get('commit');
  const selected = commits.find(commit => commit.id === wanted) ?? (commitPage ? snapshot?.commits.find(commit => commit.id === wanted) : commits.at(-1));
  const run = snapshot?.runs.find(run => run.commit_sha === selected?.id);
  const times = snapshot?.phases.get(project);
  const machinesByRun = new Map<string, MachineBadgeData>();
  const runLinks = new Map<string, { href: string; runner: string; host: string }>();
  for (const run of snapshot?.runs ?? []) {
    const badge = !run.ambiguous && fleet.get(run.runner_name);
    if (badge) machinesByRun.set(run.commit_sha, badge);
    runLinks.set(run.commit_sha, { href: href(`commit/${run.commit_sha}`, params), runner: run.runner_name, host: 'unknown' });
  }
  const stateFor = (id: string, phase: 'create' | 'incremental' | 'spark') => snapshot?.states.get(id)?.[phase].state ?? 'missing';
  const scope = snapshot ? { data: snapshot, sf, limit, params, fleet, localOverlay: false } : undefined;
  const title = overview ? 'Performance by commit' : commitPage ? 'Commit detail' : page === 'query' ? 'Query performance' : page === 'project' ? 'Project performance' : 'Query performance over time';
  const description = overview ? 'Select a run to inspect its timings, runner, and code versions.' : commitPage ? 'Inspect the recorded model and batch timings for a benchmark commit.' : 'Explore model timings across commits, workloads, and input scale factors.';
  const sourceHref = `#data?view=openivm${sf === 100 ? '&scale=100' : ''}`;
  return <FamilyContext.Provider value={family}><div class="openivm-benchmark" data-active={active} data-theme={dark ? 'dark' : 'light'} inert={!active} aria-hidden={!active}>
    <a class="skip-link" href="#benchmark-content" onClick={event => { event.preventDefault(); document.getElementById('benchmark-content')?.focus(); }}>Skip to benchmark</a>
    <div class="frame" id="benchmark-content" tabIndex={-1}>
      <div class="page-head"><div><div class="eyebrow">PERFORMANCE TELEMETRY · OPENIVM ENGINES</div><h1>{title}</h1><p>{description}</p></div>
        <div class="source-labels"><span class="pill"><i class={`dot ${data ? 'online' : ''}`} />{data ? data.dataset.report.dataset === 'synthetic' ? 'Synthetic fixture' : custom ? 'Custom history' : 'Published history' : current?.error ? 'No published history' : 'Connecting'}</span>
          <button type="button" class="theme-toggle" onClick={() => { const next = dark ? 'light' : 'dark'; localStorage.setItem('openivm-engines-theme', next); setTheme(next); }}>{dark ? 'Light theme' : 'Dark theme'}</button>
        </div>
      </div>
      <section class={`panel filters${overview ? ' filters-overview' : ''}`} aria-label="Benchmark filters">
        <h2 class="filters-title"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12l-4.5 5.2v4.3l-3 1V8.2Z" /></svg>Filters</h2>
        <fieldset><legend>Scale factor</legend><div class="segmented">{([10, 100] as const).map(value => <button type="button" aria-pressed={sf === value} onClick={() => update('sf', String(value))}>SF{value}</button>)}</div></fieldset>
        <label class="field">Project<select aria-label="Project" value={project} disabled={page === 'project' || page === 'query' || !projects.length} onChange={event => update('project', event.currentTarget.value)}>
          {project && !projects.includes(project) && <option>{project}</option>}
          {projects.map(name => <option key={name}>{name}</option>)}{!projects.length && !project && <option value="">No workload at this scale</option>}
        </select></label>
        <fieldset><legend>Engine family</legend><div class="segmented">
          <button aria-label="Spark with OpenIVM" aria-pressed={family === 'spark'} onClick={() => update('family', '')}><img class="family-icon" src="/icons/apachespark.svg" alt="" />Spark</button>
          <button aria-label="DuckDB with OpenIVM" aria-pressed={family === 'duckdb'} onClick={() => update('family', 'duckdb')}><img class="family-icon" src="/icons/duckdb.svg" alt="" />DuckDB</button>
        </div></fieldset>
        <label class="field">Run window<select aria-label="Run window" value={windowValue} onChange={event => update('window', event.currentTarget.value)}>{['10', '30', '90', 'all'].map(value => <option key={value} value={value}>{value === 'all' ? 'All runs' : `Last ${value}`}</option>)}</select></label>
        {!!runners.length && <fieldset><legend>Runner <span title="Published runner names; machine specifications and hardware equivalence are not available.">(recorded)</span></legend><div class="segmented heat-machines">
          <button aria-pressed={!runner} onClick={() => update('runner', '')}>All runners</button>
          {runners.map(name => <button key={name} aria-pressed={runner === name} title={name} aria-label={`Runner ${fleet.get(name)!.number}: ${name}`} onClick={() => update('runner', runner === name ? '' : name)}><MachineBadge {...fleet.get(name)!} decorative /></button>)}
        </div></fieldset>}
        {trend && <label class="field search">Find a model<input type="search" placeholder="Search models" value={params.get('q') ?? ''} onInput={event => update('q', event.currentTarget.value, true)} /></label>}
        {overview && !!commits.length && <div class="filters-matrix-slot"><CommitMatrix byMachine embedded title="Batch wall clock"
          baseline="Each row's baseline is the median successful batch duration across the displayed commits. All runners are not a hardware-controlled comparison."
          commits={commits} selected={selected?.id} select={id => update('commit', id)} duration={(id, phase) => times?.get(id)?.[phase]}
          state={stateFor} machinesByRun={machinesByRun} runLinks={runLinks} /></div>}
      </section>
      {!current ? <section class="panel status" role="status">Loading benchmark history…</section>
        : current.error ? <section class="panel status status-error" role="alert">{current.error} <button onClick={() => setRevision(value => value + 1)}>Retry</button> <a href={sourceHref}>Data source</a></section>
        : !snapshot?.commits.length ? <section class="panel empty"><h2>No matching runs</h2><p>No published workload and runner matches SF{sf} in this source.</p></section>
        : <>
          {!data?.dataset.report.panels.has('model') && <section class="panel status" role="status">Model timings: Data not available yet. {data?.dataset.report.unavailable.get('model')}</section>}
          {(overview || commitPage) && run && selected ? <div class="overview">
            {commitPage && <CommitMatrix title="Batch wall clock" baseline="Successful engine-batch duration; not a sum of model timings." commits={commits}
              selected={selected.id} select={id => { location.hash = href(`commit/${id}`, params); }} duration={(id, phase) => times?.get(id)?.[phase]}
              state={stateFor} machinesByRun={machinesByRun} runLinks={runLinks} />}
            <section aria-labelledby="overview-selected-run"><header class="overview-run-line">
              <h2 id="overview-selected-run">Selected run <a href={href(`commit/${selected.sha}`, params)}><code>{selected.sha.slice(0, 7)}</code></a></h2>
              <p class="overview-note" aria-live="polite">Started {utc(run.raw.started_at)} · Runner <code>{run.ambiguous ? 'Ambiguous' : run.runner_name}</code> · {run.raw.subject}</p>
            </header><WallClock run={run} phases={times?.get(selected.id) ?? {}} />
              {Object.entries(snapshot.states.get(selected.id) ?? {}).some(([, v]) => v.state !== 'ok') && <p class="overview-note" role="status">Comparison availability: {Object.entries(snapshot.states.get(selected.id) ?? {}).filter(([, v]) => v.state !== 'ok').map(([key, v]) => `${key === 'create' ? 'OpenIVM Batch 1' : key === 'spark' ? 'Without OpenIVM Batch 2' : 'OpenIVM Batch 2'}: ${v.state} (${v.note})`).join(' · ')}</p>}
              <ModelExplorer key={`${family}:${project}:${runner}`} data={{ ...snapshot, commits }} selected={selected.id} select={id => { if (commitPage) location.hash = href(`commit/${id}`, params); else update('commit', id); }} machinesByRun={machinesByRun} />
            </section>
          </div> : scope && page === 'heatmap' ? <HeatmapPage {...scope} /> : scope && page === 'project' ? <ProjectView {...scope} name={project} />
            : scope && page === 'query' ? <QueryView {...scope} project={project} model={segments[2] ?? ''} />
              : <section class="panel empty">No matching page or commit. <a href={href('overview', params)}>Overview</a></section>}
        </>}
    </div>
    <footer class="frame footer"><span>OpenIVM · Benchmark telemetry · <a href={sourceHref}>Data source</a></span><span>UTC · {data ? `${meter.requests} range requests · ${(meter.bytes / 1024).toFixed(1)} KiB` : 'Connecting'}</span></footer>
    <RunDock visible={active && showDock} run={run} machine={run && !run.ambiguous ? fleet.get(run.runner_name) : undefined} loading={!current} />
  </div></FamilyContext.Provider>;
}
