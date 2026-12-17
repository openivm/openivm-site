import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import AllEngines, { Icon } from './main';
import OpenIVM from './openivm/app/App';
import { benchmarkHref, benchmarkRoute } from './benchmark-routing';
import { BenchmarkExplainer } from './benchmark-explainer';
import type { BenchmarkRenderState } from './render-state';
import './benchmark.css';

function ExportPngButton({ route, identity, disabled }: { route: ReturnType<typeof benchmarkRoute>; identity?: BenchmarkRenderState; disabled: boolean }) {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function download() {
    if (pending.current) return;
    pending.current = true;
    setExporting(true);
    setError('');
    const href = location.href;
    try {
      const { exportBenchmarkPng } = await import('./export-png');
      const view = `${route.area}-${route.page || 'sources'}${identity?.layout === 'compact' ? '-compact' : ''}`.replace(/[^a-z0-9-]+/gi, '-');
      const selected = identity?.view === 'diff' && identity.a && identity.b
        ? `-a-${identity.a.sha.slice(0, 12)}-b-${identity.b.sha.slice(0, 12)}`
        : identity?.role && identity.sha ? `-${identity.role}-${identity.sha.slice(0, 12)}` : '';
      await exportBenchmarkPng(`openivm-benchmark-${view}-sf${route.scale}${selected}-${new Date().toISOString().slice(0, 10)}.png`, href);
    } catch (cause) {
      setError(`PNG export failed. ${cause instanceof Error ? cause.message : 'The browser could not capture this view.'}`);
    } finally {
      pending.current = false;
      setExporting(false);
    }
  }
  return <>
    <button class="export-png" type="button" disabled={exporting || disabled} aria-busy={exporting} onClick={download} data-export-ignore>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" /></svg>
      <span>{exporting ? 'Exporting...' : 'Export to PNG'}</span>
    </button>
    {error && <p class="export-error" role="alert" data-export-ignore>{error}</p>}
  </>;
}

const dataSources = () => new URLSearchParams(location.search).getAll('data').filter(Boolean);

export default function Benchmark() {
  const read = () => benchmarkRoute(location.pathname, location.hash);
  const [route, setRoute] = useState(read);
  const [source, setSource] = useState<string | File | undefined>(() => dataSources()[0]);
  const [extraSources, setExtraSources] = useState<string[]>(() => dataSources().slice(1));
  const [sourceKind, setSourceKind] = useState<{ source?: string | File; kind?: string }>();
  const [openRender, setOpenRender] = useState<BenchmarkRenderState>();
  const rememberKind = useCallback((source: string | File | undefined, kind?: string) =>
    setSourceKind(previous => previous && previous.source === source && previous.kind === kind ? previous : { source, kind }), []);
  const onRenderState = useCallback((state: BenchmarkRenderState) => {
    setOpenRender(state);
    if (state.status === 'ready') rememberKind(state.source, state.kind);
  }, [rememberKind]);
  const paired = sourceKind?.source === source && sourceKind?.kind === 'paired-comparison';
  const diffFirst = paired || extraSources.length > 0;
  const render = route.area === 'openivm' && openRender?.source === source && openRender?.hash === route.hash
    && openRender.search === location.search ? openRender : undefined;
  const search = useRef(location.search);
  const explainTrigger = useRef<HTMLButtonElement>(null);
  const [visited, setVisited] = useState({ all: route.area !== 'openivm', openivm: route.area === 'openivm' });
  const selected = diffFirst ? 'openivm' : route.area === 'data' ? route.params.get('view') === 'openivm' ? 'openivm' : 'all' : route.area;
  const remembered = useRef({ all: '#all/overview', openivm: '#openivm/overview' });
  if (route.area !== 'data') remembered.current[route.area] = route.hash;
  useEffect(() => {
    const sync = () => {
      const next = read();
      if (location.pathname !== '/benchmark/' || location.hash !== next.hash)
        history.replaceState(history.state, '', `/benchmark/${location.search}${next.hash}`);
      if (search.current !== location.search) {
        search.current = location.search;
        const all = dataSources();
        setSource(all[0]);
        setExtraSources(previous => previous.join('\n') === all.slice(1).join('\n') ? previous : all.slice(1));
      }
      setRoute(next);
      setVisited(value => ({ ...value, [next.area === 'data' ? 'all' : next.area]: true }));
    };
    sync();
    window.addEventListener('hashchange', sync); window.addEventListener('popstate', sync);
    return () => { window.removeEventListener('hashchange', sync); window.removeEventListener('popstate', sync); };
  }, []);
  useEffect(() => {
    if (!diffFirst || route.area !== 'all') return;
    const params = new URLSearchParams(route.params);
    params.delete('commit'); params.delete('family'); params.delete('runner'); params.delete('role');
    location.hash = benchmarkHref('openivm', 'diff', params, paired ? 100 : route.scale);
  }, [diffFirst, paired, route]);
  function chooseSource(next?: string | File) {
    const url = new URL(location.href);
    url.searchParams.delete('data');
    url.searchParams.delete('history');
    if (typeof next === 'string') url.searchParams.set('data', next);
    search.current = url.search;
    if (url.href !== location.href) history.pushState(null, '', url);
    setSource(next);
    setExtraSources([]);
    window.dispatchEvent(new Event('hashchange'));
  }
  const switchTo = (area: 'all' | 'openivm') => {
    const saved = benchmarkRoute('/benchmark/', remembered.current[area]);
    return benchmarkHref(area, saved.page, saved.params, route.scale);
  };
  const tabs = selected === 'all' ? ['Overview', 'Engines', 'Commits'] : ['Diff', 'Overview', 'Query heatmap'];
  const explain = (open: boolean) => {
    const params = new URLSearchParams(route.params);
    if (open) params.set('explain', '1'); else params.delete('explain');
    location.hash = benchmarkHref(route.area, route.page, params, route.scale);
  };
  const tabParams = new URLSearchParams(route.params);
  tabParams.delete('view');
  const dataParams = new URLSearchParams(tabParams);
  dataParams.set('view', selected);
  const diffPage = route.area === 'openivm' && route.page === 'diff';
  const compact = diffPage && route.params.get('layout') === 'compact';
  const historyPending = diffPage && new URLSearchParams(location.search).has('history') && (render?.status !== 'ready' || !render.historySha256);
  const layoutParams = new URLSearchParams(route.params);
  if (compact) layoutParams.delete('layout'); else layoutParams.set('layout', 'compact');
  return <div class="benchmark-shell" data-benchmark-status={render?.status ?? (route.area === 'openivm' ? 'loading' : undefined)}
    data-benchmark-view={render?.view}
    data-benchmark-layout={render?.layout}
    data-benchmark-a-role={render?.a?.role} data-benchmark-a-execution-id={render?.a?.executionId} data-benchmark-a-sha={render?.a?.sha}
    data-benchmark-b-role={render?.b?.role} data-benchmark-b-execution-id={render?.b?.executionId} data-benchmark-b-sha={render?.b?.sha}
    data-benchmark-role={render?.role} data-benchmark-execution-id={render?.executionId} data-benchmark-sha={render?.sha}
    data-benchmark-comparison-id={render?.comparisonId} data-benchmark-etag={render?.etag ?? undefined}
    data-benchmark-history-sha256={render?.historySha256}
    data-benchmark-renderer-sha={import.meta.env.PUBLIC_SITE_COMMIT}>
    <aside class="rail engine-switch" aria-label="Engine views">
      <nav aria-label="Engine view"><span class="engine-switch-label">Engines:</span>
        {!diffFirst && <a href={switchTo('all')} class={selected === 'all' ? 'active' : ''} aria-current={selected === 'all' ? 'true' : undefined}>All</a>}
        <a href={switchTo('openivm')} class={selected === 'openivm' ? 'active' : ''} aria-current={selected === 'openivm' ? 'true' : undefined}>OpenIVM</a>
      </nav>
      <div class="benchmark-actions">
        <button ref={explainTrigger} type="button" aria-haspopup="dialog" onClick={() => explain(true)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 10v7M12 6v2" /></svg>What this means</button>
        <div class="benchmark-data-actions">
          {diffPage && <a class="data-link" data-export-ignore href={benchmarkHref('openivm', 'diff', layoutParams, route.scale)}>{compact ? 'Full diff' : 'Compact diff'}</a>}
          <a class={`data-link${route.area === 'data' ? ' active' : ''}`} href={benchmarkHref('data', '', dataParams, route.scale)} aria-current={route.area === 'data' ? 'page' : undefined}>
            <span class="parquet-icon" aria-hidden="true" />Data
          </a>
          <ExportPngButton route={route} disabled={historyPending} identity={render?.kind === 'paired-comparison' ? render : undefined} />
        </div>
      </div>
    </aside>
    <aside class="rail benchmark-tabs" aria-label="Benchmark navigation"><nav>
      {tabs.map(name => {
        const page = name === 'Query heatmap' ? 'heatmap' : name.toLowerCase();
        const active = route.area !== 'data' && (route.page === page || selected === 'openivm' && page === 'heatmap' && /^(query|project)\//.test(route.page));
        return <a key={name} href={benchmarkHref(selected, page, tabParams, route.scale)} class={active ? 'active' : ''} aria-current={active ? 'page' : undefined}><Icon name={name === 'Query heatmap' ? 'Overview' : name as 'Diff' | 'Overview' | 'Engines' | 'Commits'} size={19} />{name}</a>;
      })}
    </nav></aside>
    {(visited.all || route.area !== 'openivm') && <div hidden={route.area === 'openivm'}><AllEngines customSource={source} chooseSource={chooseSource} onSourceKind={rememberKind} /></div>}
    {(visited.openivm || route.area === 'openivm') && <OpenIVM active={route.area === 'openivm'} customSource={source} extraSources={extraSources} onRenderState={onRenderState} />}
    <BenchmarkExplainer open={route.params.get('explain') === '1'} onDismiss={() => explain(false)} trigger={explainTrigger} />
  </div>;
}
