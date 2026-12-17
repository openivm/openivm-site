import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { epoch, openDataset, runIdentity } from '../../data';
import type { Dataset, Meter, Row, Run } from '../../data';
import { defaultSources } from '../../source';
import { pairedComparison } from '../../comparison';
import { engineInfo } from '../../metrics';
import type { Comparison } from '../../comparison';
import type { BenchmarkRenderState } from '../../render-state';
import { loadSparkHistory } from '../../spark-history';
import type { HistoryState } from '../../spark-history';
import { FamilyContext } from '../labels';
import { toSnapshot } from '../data/api';
import { CommitMatrix, MachineBadge } from '../heatmap/CommitMatrix';
import type { MachineBadgeData } from '../heatmap/CommitMatrix';
import { WallClock, PairedWallClock, ModelExplorer } from '../views/overview';
import { pairedKeys, seriesKeys } from '../heatmap/metrics';
import type { SeriesKey } from '../heatmap/metrics';
import { HeatmapPage, ProjectView, QueryView } from '../views/trend';
import { RunDock } from '../views/run-metadata';
import { CommitRef, DiffView } from '../views/diff';
import type { DiffSource } from '../views/diff';
import { href, readLocation } from './routes';
import { windowCommits } from './trend-scope';
import '../site.css';
import './adaptations.css';

interface Loaded { dataset: Dataset; runs: Run[]; batches: Row[]; models: Row[]; comparison?: Comparison; files: DiffSource[]; hasModels: boolean }
const emptyMeter = (): Meter => ({ bytes: 0, size: 0, requests: 0 });
const utc = (value: unknown) => Number.isFinite(epoch(value)) ? new Date(epoch(value)).toISOString().replace('T', ' ').replace('Z', ' UTC') : 'Data not available yet';

export default function App({ active, customSource, extraSources, onRenderState }: {
  active: boolean; customSource?: string | File; extraSources?: string[]; onRenderState?: (state: BenchmarkRenderState) => void;
}) {
  const [route, setRoute] = useState(readLocation);
  const { page, params, segments } = route;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ request: object; data?: Loaded; error?: string }>();
  const [meter, setMeter] = useState<Meter>({ bytes: 0, size: 0, requests: 0 });
  const sf = params.get('sf') === '100' ? 100 : 10;
  const custom = customSource;
  const source = custom ?? defaultSources[sf];
  const extras = extraSources ?? [];
  const multi = !!custom && extras.length > 0;
  const request = useMemo(() => ({ source, extras: multi ? extras : [], revision }), [source, multi, extras.join('\n'), revision]);
  const current = result?.request === request ? result : undefined;
  const data = current?.data;
  const comparison = data?.comparison;
  const family = !comparison && params.get('family') === 'duckdb' ? 'duckdb' : 'spark';
  const overview = page === 'overview', commitPage = page === 'commit', diffPage = page === 'diff';
  const compactDiff = diffPage && params.get('layout') === 'compact';
  const trend = ['heatmap', 'project', 'query'].includes(page);
  const showDock = overview || commitPage;
  useEffect(() => {
    const update = () => { if (location.hash.startsWith('#openivm/')) setRoute(readLocation()); };
    window.addEventListener('hashchange', update); window.addEventListener('popstate', update);
    return () => { window.removeEventListener('hashchange', update); window.removeEventListener('popstate', update); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const list = [request.source, ...request.extras];
    const meters = list.map(emptyMeter);
    setMeter(emptyMeter());
    // Several files are unioned with a per-file source_tag so identical commits stay distinct runs.
    void Promise.all(list.map((item, index) => openDataset(item, value => {
      meters[index] = value;
      if (!controller.signal.aborted) setMeter(meters.reduce((sum, next) => ({ bytes: sum.bytes + next.bytes, size: sum.size + next.size, requests: sum.requests + next.requests }), emptyMeter()));
    }, controller.signal).then(async dataset => {
      const [runs, batches, models] = await Promise.all([
        dataset.read('run'), dataset.read('engine_batch', {}, ['status', 'duration_s', 'error_message']),
        dataset.report.panels.has('model') ? dataset.read('model') : Promise.resolve([]),
      ]);
      const comparison = pairedComparison(runs as Run[], dataset.report.kind, dataset.report.comparisonId);
      const tag = list.length > 1 ? `f${index + 1}` : undefined;
      const label = (rows: Row[]) => tag ? rows.map(row => ({ ...row, source_tag: tag })) : rows;
      const file: DiffSource = { tag, source: typeof item === 'string' ? item : item.name, paired: !!comparison };
      return { dataset, runs: label(runs) as Run[], batches: label(batches), models: label(models), comparison, file };
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(list.length > 1 ? `File ${index + 1}: ${message}` : message);
    }))).then(parts => {
      if (controller.signal.aborted) return;
      const runs = parts.flatMap(part => part.runs).sort((a, b) => a.committed_at - b.committed_at || a.commit_sha.localeCompare(b.commit_sha));
      setResult({ request, data: {
        dataset: parts[0].dataset, runs, batches: parts.flatMap(part => part.batches), models: parts.flatMap(part => part.models),
        comparison: parts.length === 1 ? parts[0].comparison : undefined, files: parts.map(part => part.file),
        hasModels: parts.some(part => part.dataset.report.panels.has('model')),
      } });
    }).catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ request, error: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [request]);
  function update(key: string, value: string, replace = false) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key === 'role') next.delete('commit');
    if (key === 'sf' || key === 'project' || key === 'runner') next.delete('commit');
    if (key === 'sf' || key === 'project') { next.delete('a'); next.delete('b'); next.delete('pin'); }
    const path = page === 'commit' && (key === 'sf' || key === 'project' || key === 'runner') ? 'overview' : segments.map(encodeURIComponent).join('/');
    const nextHash = href(path, next);
    if (nextHash === location.hash) return;
    if (replace) history.replaceState(history.state, '', nextHash); else history.pushState(history.state, '', nextHash);
    window.dispatchEvent(new Event('hashchange'));
  }
  useEffect(() => {
    if (!active || !comparison) return;
    const next = new URLSearchParams(params);
    next.set('sf', String(comparison.main.scale_factor));
    next.delete('family'); next.delete('runner');
    const candidates = [comparison.main, comparison.pr];
    const bySha = candidates.filter(run => run.commit_sha === segments[1]);
    const explicit = commitPage ? candidates.find(run => runIdentity(run) === segments[1]) ?? (bySha.length === 1 ? bySha[0] : undefined) : undefined;
    if (explicit) next.set('role', explicit === comparison.main ? 'main' : 'pr');
    else if (!diffPage && !['main', 'pr'].includes(next.get('role') ?? '')) next.set('role', 'pr');
    const hash = href(segments.map(encodeURIComponent).join('/'), next);
    if (hash !== location.hash) {
      history.replaceState(history.state, '', hash);
      window.dispatchEvent(new Event('hashchange'));
    }
  }, [active, comparison, params, commitPage, diffPage, segments]);
  useEffect(() => {
    if (!active || !data || !(diffPage || multi) || data.runs.some(run => run.scale_factor === sf)) return;
    const other = data.runs.find(run => run.scale_factor === 10 || run.scale_factor === 100)?.scale_factor;
    if (other) update('sf', String(other), true);
  }, [active, data, sf, diffPage, multi]);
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
  const runner = comparison ? '' : params.get('runner') ?? '';
  const windowValue = ['10', '30', '90', 'all'].includes(params.get('window') ?? '') ? params.get('window')! : '30';
  const limit = windowValue === 'all' ? undefined : Number(windowValue);
  const runners = [...new Set(data?.runs.filter(run => run.workload === project && run.scale_factor === sf).map(run => String(run.runner ?? 'Not recorded')) ?? [])].sort();
  const fleet = useMemo(() => new Map(runners.map((name, i) => [name, { number: i + 1, color: ['#7dc9ff', '#e9da72', '#ff7a91', '#77c7a8'][i % 4] }])), [runners.join('\0')]);
  const snapshot = useMemo(() => data ? toSnapshot(data.runs, data.batches, data.models, family, project, sf, runner, comparison) : undefined, [data, family, project, sf, runner, comparison]);
  const commits = snapshot ? windowCommits(snapshot.commits, limit) : [];
  const wanted = commitPage ? segments[1] : snapshot?.comparison
    ? snapshot.comparison[params.get('role') === 'main' ? 'main' : 'pr'] : params.get('commit');
  const selectionDomain = commitPage ? snapshot?.commits ?? [] : commits;
  const legacyMatches = selectionDomain.filter(commit => commit.sha === wanted);
  const exact = selectionDomain.find(commit => commit.id === wanted);
  const ambiguousSelection = !exact && legacyMatches.length > 1;
  const selected = exact ?? (legacyMatches.length === 1 ? legacyMatches[0] : undefined)
    ?? (commitPage || ambiguousSelection ? undefined : commits.at(-1));
  const run = snapshot?.runs.find(run => run.id === selected?.id);
  const times = snapshot?.phases.get(project);
  const machinesByRun = new Map<string, MachineBadgeData>();
  const runLinks = new Map<string, { href: string; runner: string; host: string }>();
  for (const run of snapshot?.runs ?? []) {
    const badge = !run.ambiguous && fleet.get(run.runner_name);
    if (badge) machinesByRun.set(run.id, badge);
    const next = new URLSearchParams(params);
    if (run.raw.comparison_role === 'main' || run.raw.comparison_role === 'pr') next.set('role', run.raw.comparison_role);
    runLinks.set(run.id, { href: href(`commit/${encodeURIComponent(run.id)}`, next), runner: run.runner_name, host: 'unknown' });
  }
  const stateFor = (id: string, phase: SeriesKey) => snapshot?.states.get(id)?.[phase].state ?? 'missing';
  const visiblePhases = comparison ? pairedKeys(snapshot) : seriesKeys;
  function selectRun(id: string, shift = false) {
    const next = new URLSearchParams(params);
    if (shift && selected && selected.id !== id) {
      for (const key of ['commit', 'role', 'pin']) next.delete(key);
      next.set('a', selected.id); next.set('b', id);
      location.hash = href('diff', next);
      return;
    }
    if (snapshot?.comparison) {
      next.set('role', id === snapshot.comparison.main ? 'main' : 'pr');
      next.delete('commit');
    } else next.set('commit', id);
    location.hash = href(commitPage ? `commit/${encodeURIComponent(id)}` : segments.map(encodeURIComponent).join('/'), next);
  }
  const engine = family === 'duckdb' ? 'duckdb-openivm' : 'spark-openivm';
  const candidates = useMemo(() => (data?.runs ?? []).filter(run => run.scale_factor === sf && run.workload === project)
    .sort((x, y) => (epoch(x.started_at) || x.committed_at) - (epoch(y.started_at) || y.committed_at)), [data, sf, project]);
  const byIdentity = new Map(candidates.map(run => [runIdentity(run), run]));
  const runA = byIdentity.get(params.get('a') ?? ''), runB = byIdentity.get(params.get('b') ?? '');
  const selectedPair = !!comparison && runA === comparison.main && runB === comparison.pr
    && params.getAll('a').length === 1 && params.getAll('b').length === 1;
  const historyRequest = useMemo(() => {
    const query = new URLSearchParams(route.search);
    if (active && diffPage && data && query.has('history'))
      return { query, dataset: data.dataset, pair: data.comparison, batches: data.batches, selectedPair };
  }, [active, diffPage, data, route.search, selectedPair]);
  const [historyResult, setHistoryResult] = useState<{ request: object; state: HistoryState }>();
  useEffect(() => {
    if (!historyRequest?.pair || !historyRequest.selectedPair) return;
    const controller = new AbortController();
    const { query, dataset, pair, batches } = historyRequest;
    const finish = (state: HistoryState) => {
      if (!controller.signal.aborted) setHistoryResult({ request: historyRequest, state });
    };
    void loadSparkHistory(query, dataset, pair, batches, controller.signal).then(history => finish({ status: 'ready', history }),
      (error: unknown) => finish({ status: 'error', message: error instanceof Error ? error.message : String(error) }));
    return () => controller.abort();
  }, [historyRequest]);
  const mainHistory: HistoryState | undefined = !historyRequest ? undefined
    : !historyRequest.pair ? { status: 'error', message: 'Choose one paired Spark source or remove the history parameter.' }
    : !selectedPair ? { status: 'error', message: 'Select main as A and PR as B to view this history.' }
    : historyResult?.request === historyRequest ? historyResult.state : { status: 'loading' };
  const historySha256 = mainHistory?.status === 'ready' ? mainHistory.history.sha256 : undefined;
  const pairedRun = useCallback((run: Run) => !!data?.files.find(file => file.tag === (typeof run.source_tag === 'string' ? run.source_tag : undefined))?.paired, [data]);
  const describe = useCallback((run: Run) => {
    const role = run.comparison_role === 'main' ? 'Main' : run.comparison_role === 'pr' ? `PR${run.pr_number == null ? '' : ` #${run.pr_number}`}` : undefined;
    const started = Number.isFinite(epoch(run.started_at)) ? new Date(epoch(run.started_at)).toISOString().slice(0, 16).replace('T', ' ') : undefined;
    return [role ?? started ?? run.commit_sha.slice(0, 7), multi && run.run_id != null ? `run ${run.run_id}` : undefined].filter(Boolean).join(' · ');
  }, [multi]);
  useEffect(() => {
    if (!active || !diffPage || !data || (runA && runB && runA !== runB) || candidates.length < 2) return;
    if (historyRequest && (params.has('a') || params.has('b'))) return;
    const role = (tag: string | undefined, name: string) => candidates.find(run => run.comparison_role === name && (tag === undefined || run.source_tag === tag));
    const files = data.files.filter(file => candidates.some(run => run.source_tag === file.tag));
    const [a, b] = files.length && files.every(file => file.paired)
      ? files.length === 1 ? [role(undefined, 'main'), role(undefined, 'pr')] : [role(files[0].tag, 'pr'), role(files.at(-1)!.tag, 'pr')]
      : [candidates.at(-2), candidates.at(-1)];
    const first = runA ?? (a !== runB ? a : b), second = runB && runB !== first ? runB : [b, a, ...candidates].find(run => run && run !== first);
    if (!first || !second) return;
    const next = new URLSearchParams(params);
    next.set('a', runIdentity(first)); next.set('b', runIdentity(second));
    const hash = href('diff', next);
    if (hash !== location.hash) { history.replaceState(history.state, '', hash); window.dispatchEvent(new Event('hashchange')); }
  }, [active, diffPage, data, runA, runB, candidates, params, historyRequest]);
  const setDiffParams = (next: URLSearchParams) => {
    const hash = href('diff', next);
    if (hash === location.hash) return;
    if (next.get('a') !== params.get('a') || next.get('b') !== params.get('b')) history.pushState(history.state, '', hash);
    else history.replaceState(history.state, '', hash);
    window.dispatchEvent(new Event('hashchange'));
  };
  useEffect(() => {
    if (!active) return;
    const identity = (selected?: Run) => selected && typeof selected.comparison_role === 'string' && typeof selected.execution_id === 'string'
      ? { role: selected.comparison_role, executionId: selected.execution_id, sha: selected.commit_sha } : undefined;
    onRenderState?.({
      source: customSource, search: route.search, hash: location.hash, historySha256,
      status: !current ? 'loading' : current.error || (diffPage ? !runA || !runB : !run) ? 'error' : mainHistory?.status ?? 'ready',
      view: page, layout: diffPage ? compactDiff ? 'compact' : 'full' : undefined,
      a: diffPage ? identity(runA) : undefined, b: diffPage ? identity(runB) : undefined,
      kind: data?.dataset.report.kind,
      role: comparison && (run?.raw.comparison_role === 'main' || run?.raw.comparison_role === 'pr') ? run.raw.comparison_role : undefined,
      executionId: typeof run?.raw.execution_id === 'string' ? run.raw.execution_id : undefined,
      sha: run?.commit_sha, comparisonId: comparison?.id, etag: data?.dataset.etag,
    });
  }, [active, customSource, current, data, comparison, run, route, onRenderState, diffPage, runA, runB, mainHistory?.status, historySha256]);
  const scope = snapshot ? { data: snapshot, sf, limit, params, fleet, localOverlay: false, selectRun } : undefined;
  const title = diffPage ? runA && runB ? <><CommitRef run={runA} /><span class="title-arrow" aria-label="to"> → </span><CommitRef run={runB} /></> : 'Commit diff' : overview ? comparison ? 'Main vs PR performance' : 'Performance by commit' : commitPage ? 'Commit detail' : page === 'query' ? 'Query performance' : page === 'project' ? 'Project performance' : 'Query performance over time';
  const description = diffPage ? 'See where every query moved from commit A to commit B. Click a run to make it A; Shift+click makes it B.' : overview ? 'Select a run to inspect its timings, runner, and code versions.' : commitPage ? 'Inspect the recorded model and batch timings for a benchmark commit.' : 'Explore model timings across commits, workloads, and input scale factors.';
  const sourceParams = new URLSearchParams(params);
  sourceParams.set('view', 'openivm'); sourceParams.delete('sf');
  if (sf === 100) sourceParams.set('scale', '100'); else sourceParams.delete('scale');
  const sourceHref = `#data?${sourceParams}`;
  return <FamilyContext.Provider value={family}><div class="openivm-benchmark" data-active={active} data-theme="dark" inert={!active} aria-hidden={!active}>
    <a class="skip-link" href="#benchmark-content" onClick={event => { event.preventDefault(); document.getElementById('benchmark-content')?.focus(); }}>Skip to benchmark</a>
    <div class={`frame${compactDiff ? ' diff-compact' : ''}`} id="benchmark-content" tabIndex={-1}>
      <div class="page-head"><div><div class="eyebrow">PERFORMANCE TELEMETRY · OPENIVM ENGINES</div><h1>{title}</h1><p>{description}</p></div>
        <div class="source-labels"><span class="pill"><i class={`dot ${data ? 'online' : ''}`} />{data ? data.dataset.report.dataset === 'synthetic' ? 'Synthetic fixture' : multi ? `${data.files.length} Parquet files` : comparison ? 'Main / PR comparison' : custom ? 'Custom history' : 'Published history' : current?.error ? 'No published history' : 'Connecting'}</span>
          {comparison && selected && !diffPage && <span class="pill">{selected.label} · <code>{selected.sha.slice(0, 7)}</code></span>}
        </div>
      </div>
      <section class={`panel filters${overview ? ' filters-overview' : ''}`} aria-label="Benchmark filters">
        <h2 class="filters-title"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12l-4.5 5.2v4.3l-3 1V8.2Z" /></svg>Filters</h2>
        <fieldset><legend>Scale factor</legend><div class="segmented">{([10, 100] as const).map(value => <button type="button" disabled={!!comparison && value !== comparison.main.scale_factor} aria-pressed={sf === value} onClick={() => update('sf', String(value))}>SF{value}</button>)}</div></fieldset>
        <label class="field">Project<select aria-label="Project" value={project} disabled={page === 'project' || page === 'query' || !projects.length} onChange={event => update('project', event.currentTarget.value)}>
          {project && !projects.includes(project) && <option>{project}</option>}
          {projects.map(name => <option key={name}>{name}</option>)}{!projects.length && !project && <option value="">No workload at this scale</option>}
        </select></label>
        <fieldset><legend>Engine family</legend><div class="segmented">
          <button aria-label="Spark with OpenIVM" aria-pressed={family === 'spark'} onClick={() => update('family', '')}><img class="family-icon" src="/icons/apachespark.svg" alt="" />Spark</button>
          <button aria-label="DuckDB with OpenIVM" disabled={!!comparison} aria-pressed={family === 'duckdb'} onClick={() => update('family', 'duckdb')}><img class="family-icon" src="/icons/duckdb.svg" alt="" />DuckDB</button>
        </div></fieldset>
        {!diffPage && <label class="field">Run window<select aria-label="Run window" value={windowValue} onChange={event => update('window', event.currentTarget.value)}>{['10', '30', '90', 'all'].map(value => <option key={value} value={value}>{value === 'all' ? 'All runs' : `Last ${value}`}</option>)}</select></label>}
        {!diffPage && !!runners.length && <fieldset><legend>Runner <span title="Recorded runner identity. Hardware and runtime details are in run metadata.">(recorded)</span></legend><div class="segmented heat-machines">
          <button aria-pressed={!runner} onClick={() => update('runner', '')}>All runners</button>
          {runners.map(name => <button key={name} disabled={!!comparison} aria-pressed={runner === name} title={name} aria-label={`Runner ${fleet.get(name)!.number}: ${name}`} onClick={() => update('runner', runner === name ? '' : name)}><MachineBadge {...fleet.get(name)!} decorative /></button>)}
        </div></fieldset>}
        {trend && <label class="field search">Find a model<input type="search" placeholder="Search models" value={params.get('q') ?? ''} onInput={event => update('q', event.currentTarget.value, true)} /></label>}
        {overview && !!commits.length && <div class="filters-matrix-slot"><CommitMatrix byMachine embedded diffTip title="Batch wall clock"
          baseline={`${comparison ? 'Each row compares the same Spark OpenIVM batch against main. Main and PR are distinct measured executions, even when their SHAs match.' : "Each row's baseline is the median successful batch duration across the displayed commits. All runners are not a hardware-controlled comparison."}`}
          phases={comparison ? pairedKeys(snapshot) : undefined} referenceId={snapshot?.comparison?.main}
          commits={commits} selected={selected?.id} select={selectRun} duration={(id, phase) => times?.get(id)?.[phase]}
          state={stateFor} machinesByRun={machinesByRun} runLinks={runLinks} /></div>}
      </section>
      {mainHistory?.status === 'error' && <section class="panel status status-error" role="alert">Main history unavailable: {mainHistory.message}</section>}
      {!current ? <section class="panel status" role="status">Loading benchmark history…</section>
        : current.error ? <section class="panel status status-error" role="alert">{current.error} <button onClick={() => setRevision(value => value + 1)}>Retry</button> <a href={sourceHref}>Data source</a></section>
        : !snapshot?.commits.length ? <section class="panel empty"><h2>No matching runs</h2><p>No published workload and runner matches SF{sf} in this source.</p></section>
        : ambiguousSelection && !diffPage ? <section class="panel status status-error" role="alert">This SHA identifies multiple executions. Select a specific run from the batch matrix.</section>
        : <>
          {!data?.hasModels && <section class="panel status" role="status">Model timings: Data not available yet. {data?.dataset.report.unavailable.get('model')}</section>}
          {diffPage && data ? <DiffView mainHistory={mainHistory} runs={data.runs} batches={data.batches} models={data.models} engine={engine} engineLabel={engineInfo(engine)[0]}
            a={runA} b={runB} candidates={candidates} describe={describe} pairedRun={pairedRun} files={data.files} params={params} setParams={setDiffParams} />
          : (overview || commitPage) && run && selected ? <div class="overview">
            {commitPage && <CommitMatrix title="Batch wall clock" baseline="Successful engine-batch duration; not a sum of model timings." commits={commits}
              phases={comparison ? pairedKeys(snapshot) : undefined} referenceId={snapshot.comparison?.main}
              selected={selected.id} select={selectRun} duration={(id, phase) => times?.get(id)?.[phase]}
              state={stateFor} machinesByRun={machinesByRun} runLinks={runLinks} />}
            <section aria-labelledby="overview-selected-run"><header class="overview-run-line">
              <h2 id="overview-selected-run">Selected run {selected.label && `${selected.label} · `}<a href={href(`commit/${encodeURIComponent(selected.id)}`, params)}><code>{selected.sha.slice(0, 7)}</code></a></h2>
              <p class="overview-note" aria-live="polite">Started {utc(run.raw.started_at)} · Runner <code>{run.ambiguous ? 'Ambiguous' : run.runner_name}</code> · {run.raw.subject}</p>
            </header>{comparison ? <PairedWallClock data={snapshot} /> : <WallClock run={run} phases={times?.get(selected.id) ?? {}} />}
              {visiblePhases.some(phase => stateFor(selected.id, phase) !== 'ok') && <p class="overview-note" role="status">Comparison availability: {visiblePhases.filter(phase => stateFor(selected.id, phase) !== 'ok').map(phase => {
                const value = snapshot.states.get(selected.id)?.[phase];
                return `${phase === 'create' ? 'OpenIVM Batch 1' : phase === 'spark' ? 'Without OpenIVM Batch 2' : phase === 'batch3' ? 'OpenIVM Batch 3' : 'OpenIVM Batch 2'}: ${value?.state} (${value?.note})`;
              }).join(' · ')}</p>}
              <ModelExplorer key={`${family}:${project}:${runner}:${comparison?.id ?? ''}`} data={{ ...snapshot, commits }} selected={selected.id} select={selectRun} machinesByRun={machinesByRun} />
            </section>
          </div> : scope && page === 'heatmap' ? <HeatmapPage {...scope} /> : scope && page === 'project' ? <ProjectView {...scope} name={project} />
            : scope && page === 'query' ? <QueryView {...scope} project={project} model={segments[2] ?? ''} />
              : <section class="panel empty">No matching page or commit. <a href={href('overview', params)}>Overview</a></section>}
        </>}
    </div>
    {!compactDiff && <>
      <footer class="frame footer"><span>OpenIVM · Benchmark telemetry · <a href={sourceHref}>Data source</a></span><span>UTC · {data ? `${meter.requests} range requests · ${(meter.bytes / 1024).toFixed(1)} KiB` : 'Connecting'}</span></footer>
      <RunDock visible={active && showDock} run={run} machine={run && !run.ambiguous ? fleet.get(run.runner_name) : undefined} loading={!current} />
    </>}
  </div></FamilyContext.Provider>;
}
