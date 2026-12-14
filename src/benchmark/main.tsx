import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { openDataset, runIdentity } from './data.ts';
import type { Batch, Dataset, Meter, Run } from './data.ts';
import type { SourceKindHandler } from './render-state';
import { batchHistory, DAY, date, engineInfo, succeeded } from './metrics.ts';
import { Commits, Engines } from './details.tsx';
import { BatchOverview } from './batch-overview.tsx';
import { DataSource } from './source.tsx';
import './style.css';

const icons = {
  logo: 'M12 2 22 7 12 12 2 7 12 2ZM2 12l10 5 10-5M2 17l10 5 10-5',
  Overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  Diff: 'M7 20V4m0 0L4 7m3-3 3 3M17 4v16m0 0-3-3m3 3 3-3',
  Engines: 'M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4',
  Commits: 'M2 12h6m8 0h6M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  Heuristics: 'M4 20v-6m5 6V7m6 13V4m5 16v-9',
  Signals: 'M12 3 2 20h20L12 3Zm0 6v5m0 2.5v.5',
  Data: 'M3 6c0-4 18-4 18 0s-18 4-18 0Zm0 0v12c0 4 18 4 18 0V6M3 12c0 4 18 4 18 0',
  moon: 'M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-6v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
  search: 'M15 15l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  pulse: 'M2 12h5l3-7 4 14 3-7h5',
  back: 'M20 12H4m7-7-7 7 7 7',
  forward: 'M4 12h16m-7-7 7 7-7 7',
};
export function Icon({ name, size = 17 }: { name: keyof typeof icons; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}
const pageNames = ['Overview', 'Engines', 'Commits', 'Data'] as const;
type Page = typeof pageNames[number];
const parquetRoot = 'https://ivmbench.blob.core.windows.net/parquet';
const sources = {
  10: import.meta.env.VITE_PARQUET_URL ?? `${parquetRoot}/_server.parquet`,
  100: `${parquetRoot}/sf100/_server.parquet`,
};
const sf100Engines = new Set(['spark', 'spark-openivm', 'duckdb', 'duckdb-openivm', 'feldera']);
function route() {
  const [name, query] = location.hash.replace(/^#\/?(?:all\/)?/, '').split('?');
  return { page: pageNames.find(p => p.toLowerCase() === name) ?? 'Overview', filters: new URLSearchParams(query) };
}
function href(page: Page, params: URLSearchParams, change: Record<string, string> = {}) {
  const next = new URLSearchParams(params);
  for (const [k, v] of Object.entries(change)) if (v) next.set(k, v); else next.delete(k);
  return `#${page === 'Data' ? 'data' : `all/${page.toLowerCase()}`}${next.size ? `?${next}` : ''}`;
}
function setFilter(page: Page, params: URLSearchParams, change: Record<string, string>, replace = false) {
  const next = href(page, params, change);
  if (next === location.hash) return;
  if (replace) { history.replaceState(history.state, '', next); window.dispatchEvent(new Event('hashchange')); }
  else location.hash = next;
}
type NavigationEntry = { trail: string; index: number };
const navigationEntry = (): NavigationEntry | undefined => history.state?.ivmNavigation;
function usePageHistory(onLocation: () => void) {
  const cursor = useRef(navigationEntry() ?? { trail: `ivm-nav-${performance.timeOrigin}`, index: 0 });
  const limit = useRef(Math.max(cursor.current.index, Number(sessionStorage.getItem(cursor.current.trail)) || 0));
  const [bounds, setBounds] = useState({ back: cursor.current.index > 0, forward: cursor.current.index < limit.current });
  function sync() {
    const entry = navigationEntry();
    if (entry?.trail === cursor.current.trail) cursor.current = entry;
    else {
      // Native hash links create entries without state. Stamp them before a traversal can revisit them.
      cursor.current = { ...cursor.current, index: cursor.current.index + 1 };
      history.replaceState({ ...history.state, ivmNavigation: cursor.current }, '');
      limit.current = cursor.current.index;
      sessionStorage.setItem(cursor.current.trail, String(limit.current));
    }
    setBounds({ back: cursor.current.index > 0, forward: cursor.current.index < limit.current });
    onLocation();
  }
  useEffect(() => {
    history.replaceState({ ...history.state, ivmNavigation: cursor.current }, '');
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => { window.removeEventListener('hashchange', sync); window.removeEventListener('popstate', sync); };
  }, []);
  return { ...bounds, sync };
}
const dateKey = (time: number) => new Date(time).toISOString().slice(0, 10);
const stamp = (time: number) => `${date(time)}, ${new Date(time).toISOString().slice(11, 16)} UTC`;

export default function App({ customSource, chooseSource, onSourceKind }: {
  customSource?: string | File; chooseSource: (source?: string | File) => void; onSourceKind?: SourceKindHandler;
}) {
  const [{ page, filters: routeFilters }, setRoute] = useState(route);
  const [storedDataset, setDataset] = useState<Dataset>();
  const [storedRuns, setRuns] = useState<Run[]>([]);
  const [storedBatches, setBatches] = useState<Batch[]>([]);
  const [storedMeter, setMeter] = useState<Meter>({ bytes: 0, requests: 0, size: 0 });
  const [storedError, setError] = useState('');
  const [storedLoaded, setLoaded] = useState(false);
  const [reload, retry] = useState(0);
  const scale = routeFilters.get('scale') === '100' ? 100 : 10;
  const sf100 = customSource === undefined && scale === 100;
  const filters = new URLSearchParams(routeFilters);
  if (sf100 && !sf100Engines.has(filters.get('engine') ?? '')) filters.delete('engine');
  const source = customSource ?? sources[scale];
  const request = useMemo(() => ({ source, reload, engineScope: sf100 ? sf100Engines : undefined }), [source, reload, sf100]);
  const [started, setStarted] = useState<typeof request>();
  const current = started === request;
  const dataset = current ? storedDataset : undefined;
  useEffect(() => { if (dataset) onSourceKind?.(customSource, dataset.report.kind); }, [dataset, customSource, onSourceKind]);
  const runs = current ? storedRuns : [];
  const batches = current ? storedBatches : [];
  const meter = current ? storedMeter : { bytes: 0, requests: 0, size: 0 };
  const loaded = current && storedLoaded;
  const error = current ? storedError : '';
  const search = useRef<HTMLInputElement>(null);
  const q = filters.get('q') ?? '';
  const range = filters.get('range') === '14' ? 14 : filters.get('range') === '60' ? 60 : 30;
  const selected = filters.get('commit') ?? undefined;
  const engine = filters.get('engine') ?? '';
  const navigation = usePageHistory(() => {
    if (!location.hash.startsWith('#openivm/')) setRoute(route());
  });
  function choose(next?: string | File) {
    if (next === source) retry(n => n + 1);
    chooseSource(next);
  }
  const latest = runs.at(-1);
  const end = latest ? Date.parse(`${dateKey(latest.committed_at)}T00:00:00Z`) + DAY - 1 : 0;
  const from = end - range * DAY + 1;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.current?.focus(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    setStarted(request);
    setLoaded(false);
    setDataset(undefined);
    setRuns([]);
    setBatches([]);
    setMeter({ bytes: 0, requests: 0, size: 0 });
    setError('');
    openDataset(request.source, value => { if (!ctrl.signal.aborted) setMeter(value); }, ctrl.signal, request.engineScope).then(async data => {
      const loaded = await data.read('run') as Run[];
      if (ctrl.signal.aborted) return;
      setDataset(data);
      setRuns(loaded.sort((a, b) => a.committed_at - b.committed_at || a.commit_sha.localeCompare(b.commit_sha)));
    }).catch(err => { if (!ctrl.signal.aborted) setError(err.message); });
    return () => ctrl.abort();
  }, [request]);
  useEffect(() => {
    if (!dataset) return;
    let active = true;
    setLoaded(false);
    setError('');
    dataset.read('engine_batch', { since: from - 24 * DAY }, [
      'status', 'duration_s', 'error_message', 'compute_cpu_time_s', 'peak_memory_mb', 'helper_over_visible', 'models_incremental',
    ]).then(rows => {
      if (active) { setBatches(rows as Batch[]); setLoaded(true); }
    }).catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [dataset, from]);
  const matches = (id: string, run?: Run) => (!engine || engine === id)
    && (!q || `${id} ${engineInfo(id)[0]} ${run ? `${run.commit_sha} ${run.subject} ${run.branch}` : ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const inWindow = useMemo(() => runs.filter(r=>r.committed_at>=from),[runs,from]);
  const observed = useMemo(() => batches.filter(row => succeeded(row) || row.status === 'failed'), [batches]);
  const engines = useMemo(() => [...new Set(observed.map(row => row.engine))], [observed]);
  const overviewHistory = page === 'Overview' ? batchHistory(inWindow, batches, matches, q.trim().toLowerCase()) : undefined;
  const selectedBatch = overviewHistory?.charts.some(chart => chart.batch === Number(filters.get('batch'))) ? Number(filters.get('batch')) : 2;
  const scopedRuns = new Map(inWindow.map(run => [runIdentity(run), run]));
  const scopedBatches = observed.filter(row => scopedRuns.has(runIdentity(row)) && matches(row.engine, scopedRuns.get(runIdentity(row))));
  const count = overviewHistory?.domain.length ?? new Set(scopedBatches.map(runIdentity)).size;
  const engineCount = overviewHistory?.engines.length ?? new Set(scopedBatches.map(row => row.engine)).size;
  const legacyMatches = runs.filter(run => run.commit_sha === selected);
  const commit = runs.find(run => runIdentity(run) === selected) ?? (legacyMatches.length === 1 ? legacyMatches[0] : undefined);
  const nav = (name: string, change?: Record<string, string>) => href(pageNames.find(p => p.toLowerCase() === name) ?? 'Overview', filters, change);
  const remove = (key: string) => setFilter(page, filters, { [key]: '' });
  return <div class="benchmark-app">
   <div class="shell">
    <div class="dashboard-main">
      <header class="topbar">
        <div class="page-heading">
          <nav class="page-history" aria-label="Page history">
            <button type="button" class="control" disabled={!navigation.back} title="Back" aria-label="Back" onClick={() => history.back()}><Icon name="back" /></button>
            <button type="button" class="control" disabled={!navigation.forward} title="Forward" aria-label="Forward" onClick={() => history.forward()}><Icon name="forward" /></button>
          </nav>
          <div><div class="eyebrow">{page === 'Data' ? 'BENCHMARK' : 'ALL ENGINES'} <span> / </span> {page.toUpperCase()}</div><h1>{page === 'Overview' ? 'Performance overview' : page}</h1></div>
        </div>
        <div class="controls">
          <div class="segments" role="group" aria-label="Benchmark scale">
            {([10, 100] as const).map(n => <button key={n} type="button" disabled={customSource !== undefined} aria-pressed={customSource === undefined && scale === n}
              onClick={() => scale !== n && setFilter(page, filters, { scale: n === 10 ? '' : String(n), engine: n === 100 && !sf100Engines.has(engine) ? '' : engine, commit: '', compare: '' })}>SF{n}</button>)}
          </div>
          {customSource !== undefined && <a class="reset" href={nav('data')}>Custom source</a>}
          {page !== 'Data' && <>
          <label class="search"><Icon name="search" size={15} /><input ref={search} aria-label="Search engines and commits" placeholder="Search engine or commit" value={q}
            onInput={e => setFilter(page, filters, { q: e.currentTarget.value }, true)} /><kbd>Ctrl K</kbd></label>
          <div class="segments" aria-label="Date window">{[14, 30, 60].map(n => <button key={n} aria-pressed={range === n} onClick={() => setFilter(page, filters, { range: n === 30 ? '' : `${n}` })}>{n} d</button>)}</div>
          <a class="reset" href={href(page, new URLSearchParams(), { scale: scale === 100 ? '100' : '' })}>Reset filters</a></>}
          <span class="asof">{latest ? <><i /> as of {stamp(latest.committed_at)}</> : 'Awaiting snapshot'}</span>
          {dataset && <span class="dataset">{dataset.report.dataset === 'synthetic' ? 'SYNTHETIC' : 'LIVE'}</span>}
        </div>
      </header>
      <div class="content">
        {sf100 && <aside class="banner scale-note" aria-label="SF100 engine coverage">
          <div><strong>SF100 engine coverage</strong>
            <p>SF100 currently covers a subset of engines. Adding support for other engines requires further development, configuration, and validation work.</p>
          </div>
        </aside>}
        {page === 'Data' ? <DataSource source={source} dataset={dataset} meter={meter} runs={runs} loading={!loaded && !error} error={error}
          choose={choose} reset={() => choose()} canReset={customSource !== undefined} />
          : error ? <section class="panel state" role="alert"><h2>{error.startsWith('No published runs') ? 'No published runs' : 'Cannot load the dataset'}</h2><p>{error}</p><div class="state-actions"><button class="control" onClick={() => retry(n => n + 1)}>Reload dataset</button><a class="control" href={nav('data')}>Change data source</a></div></section>
          : selected && !commit && legacyMatches.length > 1 ? <section class="panel state" role="alert"><h2>Ambiguous commit selection</h2><p>This SHA has multiple executions. Select a specific run from the overview.</p><a href={nav('overview', { commit: '' })}>Choose a run</a></section>
          : !loaded ? <section class="panel state" role="status"><h2>Loading benchmark history</h2><p>Reading Parquet metadata and recent engine batches.</p></section>
          : !latest || !batches.length ? <section class="panel state"><h2>No published runs</h2><p>The Parquet file has no engine results to display.</p></section>
          : <>
            <div class="scope"><span><strong>{dataset?.report.workload.split('/')[0].toUpperCase() ?? 'IVM'}</strong> <b>·</b> SF {String(latest.scale_factor ?? '—')} <b>·</b> {String(latest.mode ?? '—').toUpperCase()}</span>
              {(page === 'Overview' || page === 'Engines' || page === 'Commits') && <><span>{count} {count === 1 ? 'commit' : 'commits'} <b>·</b> {engineCount} {engineCount === 1 ? 'engine' : 'engines'}</span><span class="scope-date">{date(from)} – {date(end)} <b>·</b> UTC</span></>}
              {engine && <button class="filter-chip" onClick={() => remove('engine')}>{engineInfo(engine)[0]} ×</button>}</div>
            {page === 'Overview' && <>
              {commit && <div class="selection"><Icon name="Commits" /><code>{commit.commit_sha.slice(0, 7)}</code><strong>{commit.subject}</strong><span>{stamp(commit.committed_at)}</span><button onClick={() => setFilter(page, filters, { commit: '', batch: '' })} aria-label="Clear selected commit">×</button></div>}
              {overviewHistory?.domain.length ? <BatchOverview key={`${engine}:${from}:${q}`} history={overviewHistory} chosen={commit ? runIdentity(commit) : null} chosenBatch={selectedBatch}
                select={(sha, batch) => setFilter(page, filters, { commit: sha, batch: String(batch) })}
                detail={(sha, batch) => href('Commits', filters, { commit: sha, batch: String(batch), q: '' })} />
                : <section class="panel state"><h2>No matching commits</h2><p>Clear the search or filters to see more commits.</p></section>}
            </>}
            {dataset && (page === 'Engines' || page === 'Commits') && (() => {
              const Component = page === 'Engines' ? Engines : Commits;
              return <Component dataset={dataset} runs={runs} run={commit ?? latest} from={from} engines={engines} filters={filters} nav={nav} query={q} />;
            })()}
          </>}
      </div>
      <div class="dashboard-footer"><span><Icon name="Data" size={13} /> Timings include only successful batches.</span>{meter.size > 0 && <span class="meter" aria-label="Parquet range request meter">{meter.requests} range requests, {(meter.bytes / 1024).toFixed(1)} KB fetched, {(meter.bytes / meter.size * 100).toFixed(1)}% of file</span>}</div>
    </div>
   </div>
  </div>;
}
