import { useLabels } from '../../labels';
import { useState } from 'preact/hooks';
import { commitPath, href } from '../../app/routes';
import { windowCommits } from '../../app/trend-scope';
import { HeatmapView } from '../../heatmap/HeatmapView';
import { commitLabel, comparisonText, latestIndex, median, observed, pairedKeys, rankedModels, secondsOf, seriesLabels, time } from '../../heatmap/metrics';
import { directionLabel, measuredDirection } from '../../../comparison';
import type { ModelSample, SeriesKey, TrendCommit } from '../../heatmap/metrics';
import { useTrendData } from './data';
import type { TrendScope } from './data';
import { actualMode, ModeRibbon, TrendPlot } from './plots';
import type { PlotSeries } from './plots';
import { ModelParity } from '../parity';

const plotKeys = ['incremental', 'spark', 'create'] as const;
const plotColors: Record<SeriesKey, string> = { incremental: '#1864a8', spark: '#a45227', create: '#168272', batch3: '#a886bd' };
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const exact = new Intl.NumberFormat('en');
const rowsLabel = (rows: number) => `${compact.format(rows)} rows`;
const bytesLabel = (bytes: number) => {
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : bytes >= 1024 ? 1 : 0;
  return `${Number((bytes / 1024 ** unit).toPrecision(3)).toLocaleString('en')} ${['B', 'KiB', 'MiB', 'GiB'][unit]}`;
};

function seriesFor(commits: TrendCommit[], value: (commit: TrendCommit, key: SeriesKey) => number | undefined, labels = seriesLabels, keys: readonly SeriesKey[] = plotKeys): PlotSeries[] {
  return keys.map(key => ({ label: labels[key], color: plotColors[key], dashed: key === 'spark', values: commits.map(commit => value(commit, key)) }));
}

function TrendStatus({ error, waiting = false, children }: { error?: string; waiting?: boolean; children?: string }) {
  return <section className="trend-panel"><p className="trend-empty" role={error ? 'alert' : 'status'}>
    {error ? `Could not load trend history: ${error}` : waiting ? 'Loading commit history…' : children}
  </p></section>;
}

function LocalComparison({ commits, values }: { commits: TrendCommit[]; values: PlotSeries[] }) {
  const [enabled, setEnabled] = useState(false);
  const localIndex = latestIndex(commits, 'local');
  const baseline = latestIndex(commits, 'cloud');
  if (localIndex < 0 || baseline < 0) return null;
  const local = commits[localIndex], cloud = commits[baseline];
  return <section className="trend-panel">
    <header className="trend-head"><div><h2>Local run comparison</h2><p>{commitLabel(local)}</p></div>
      <label className="heat-local-toggle"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.currentTarget.checked)} /> vs latest cloud commit</label>
    </header>
    {enabled && <div className="trend-comparison">Baseline: <strong>{commitLabel(cloud)}</strong>
      <ul>{values.map(series => {
        const candidate = series.values[localIndex], reference = series.values[baseline];
        if (candidate === undefined && reference === undefined) return null;
        return <li key={series.label}>{series.label}: {time(candidate)} vs {time(reference)} · {comparisonText({
          score: candidate !== undefined && reference ? Math.log2(candidate / reference) : undefined,
        }, 'previous')}</li>;
      })}</ul>
    </div>}
  </section>;
}

export function HeatmapPage(scope: TrendScope) {
  const result = useTrendData(scope);
  if (!result?.data) return <TrendStatus error={result?.error} waiting={!result} />;
  const { commits, models, runs } = result.data;
  return <HeatmapView sf={scope.sf} commits={commits} limit={scope.limit} models={models} runs={runs} fleet={scope.fleet}
    localOverlay={scope.localOverlay} params={scope.params} comparison={result.data.comparison} batches={result.data.batches}
    onSelectCell={(_, __, commit) => scope.selectRun?.(commit.id)} />;
}

export function ProjectView({ name, ...scope }: TrendScope & { name: string }) {
  const { seriesLabels } = useLabels();
  const result = useTrendData(scope, name);
  if (!result?.data) return <TrendStatus error={result?.error} waiting={!result} />;
  const { commits: history, phases, projects, models, runs, comparison } = result.data;
  const paired = pairedKeys(result.data);
  const commits = windowCommits(history, scope.limit);
  if (!projects.includes(name)) return <TrendStatus>No project runs match this scale factor and source.</TrendStatus>;
  const timings = phases.get(name);
  const plot = seriesFor(commits, (commit, key) => timings?.get(commit.id)?.[key], seriesLabels, comparison ? paired : plotKeys);
  const regressions = rankedModels(models, history, 'regression', 'incremental', 'desc', comparison?.main).flatMap(({ model, latest }) =>
    latest?.score !== undefined && latest.score > 0 ? [{ model, latest }] : []).slice(0, 5);
  const reference = commits[latestIndex(commits, 'cloud')] ?? commits.at(-1);
  return <div className="trend-stack">
    <header className="trend-heading"><a href={href('heatmap', scope.params)}>← All project heatmaps</a><p className="trend-kicker">WORKLOAD · SF{scope.sf}</p><h1>{name}</h1><p>{models.length} models · {commits.length} {comparison ? 'executions' : 'commits'}</p></header>
    <TrendPlot title="Project wall time" description={comparison ? 'Recorded engine-batch wall time for main and PR. Each line is a separate batch, not summed model time.' : 'Recorded engine-batch wall time, not summed model timings. Batch 2 compares the same engine with and without OpenIVM.'} commits={commits} series={plot} />
    <LocalComparison commits={commits} values={plot} />
    <ModeRibbon commits={commits} samples={commits.map(commit => models.map(model => model.samples.get(commit.id)?.incremental))} />
    <section className="trend-panel"><header className="trend-head"><div><h2>{comparison ? 'Largest PR increases' : 'Top regressions'}</h2><p>{comparison ? 'Batch 2 · Raw changes vs main, not a significance test.' : reference ? `Batch 2 · ${commitLabel(reference)} vs each model’s trailing median` : 'Batch 2 vs each model’s trailing median'}</p></div></header>
      {regressions.length ? <ol className="trend-regressions">{regressions.map(({ model, latest }) => <li key={model.id}>
        <a href={href(`query/${encodeURIComponent(name)}/${encodeURIComponent(model.id)}`, scope.params)}>{model.name}</a>
        <small>{time(latest.seconds)} · {comparisonText(latest, 'history')}</small>
      </li>)}</ol> : <p className="trend-empty">No slower Batch 2 models with a comparable baseline.</p>}
    </section>
    <HeatmapView sf={scope.sf} project={name} commits={history} limit={scope.limit} models={models} runs={runs} fleet={scope.fleet}
      localOverlay={scope.localOverlay} params={scope.params} comparison={comparison} batches={result.data.batches}
      onSelectCell={(_, __, commit) => scope.selectRun?.(commit.id)} />
  </div>;
}

function available(value: number | bigint | null | undefined) {
  return value == null ? undefined : observed(Number(value)) ? Number(value) : undefined;
}

function statusTime(sample: ModelSample | undefined) {
  return sample ? successfulText(sample) : '—';
}

function successfulText(sample: ModelSample) {
  const seconds = secondsOf(sample);
  return seconds !== undefined ? time(seconds) : sample.status === 'success' ? 'Not recorded' : sample.status;
}

export function QueryView({ project, model, ...scope }: TrendScope & { project: string; model: string }) {
  const { seriesLabels } = useLabels();
  const result = useTrendData(scope, project);
  if (!result?.data) return <TrendStatus error={result?.error} waiting={!result} />;
  const { commits: history, models, comparison } = result.data;
  const paired = pairedKeys(result.data), withBatch3 = paired.includes('batch3');
  const commits = windowCommits(history, scope.limit);
  const entries = models.filter(entry => entry.project === project);
  const byName = entries.filter(entry => entry.name === model);
  const query = entries.find(entry => entry.id === model) ?? (byName.length === 1 ? byName[0] : undefined);
  if (!query) return <TrendStatus>No query history matches this scale factor and source.</TrendStatus>;
  const plot = seriesFor(commits, (commit, key) => secondsOf(query.samples.get(commit.id)?.[key]), seriesLabels, comparison ? paired : plotKeys);
  const batch2 = commits.map(commit => query.samples.get(commit.id)?.incremental);
  const observedTimes = batch2.map(secondsOf).filter(observed);
  const latest = observedTimes.at(-1);
  const kind = [...batch2].reverse().find(sample => sample?.kind)?.kind;
  return <div className="trend-stack">
    <header className="trend-heading"><a href={href(`project/${encodeURIComponent(project)}`, scope.params)}>← {project}</a><p className="trend-kicker">MODEL · SF{scope.sf}</p>
      <h1>{query.name}</h1><p>{kind ? `${kind} · ` : ''}{commits.length} {comparison ? 'executions' : 'commits'}</p></header>
    {comparison ? <section className="trend-panel">
      <header className="trend-head"><div><h2>Main / PR changes by batch</h2><p>One measured pass per role. PR minus main; every nonzero difference is shown, with no threshold applied.</p></div></header>
      <div className="trend-table-scroll" tabIndex={0} role="region" aria-label="Changes by batch"><table className="trend-table">
        <thead><tr>{['Batch', 'Main', 'PR', 'Difference', 'Difference %', 'PR vs main'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{paired.map(key => {
          const main = query.samples.get(comparison.main)?.[key], pr = query.samples.get(comparison.pr)?.[key];
          const a = secondsOf(main), b = secondsOf(pr), change = a !== undefined && b !== undefined ? b - a : undefined;
          const percent = change !== undefined && a !== undefined && a > 0 ? 100 * change / a : undefined;
          return <tr key={key}><th scope="row">{seriesLabels[key]}</th><td>{statusTime(main)}</td><td>{statusTime(pr)}</td>
            <td>{change === undefined ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(2)} s`}</td>
            <td>{percent === undefined ? a === 0 ? 'Zero reference' : '—' : `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`}</td>
            <td>{directionLabel(measuredDirection(a, b))}</td></tr>;
        })}</tbody>
      </table></div>
    </section> : <section className="trend-panel" aria-label="OpenIVM Batch 2 statistics">
      <header className="trend-head"><div><h2>Batch 2 timing summary</h2><p>OpenIVM · {observedTimes.length} successful observations</p></div></header>
      <dl className="trend-kpis">
        <div><dt>p50</dt><dd>{time(median(observedTimes))}</dd></div>
        <div><dt>Best</dt><dd>{observedTimes.length ? time(Math.min(...observedTimes)) : '—'}</dd></div>
        <div><dt>Worst</dt><dd>{observedTimes.length ? time(Math.max(...observedTimes)) : '—'}</dd></div>
        <div><dt>Latest observed</dt><dd>{time(latest)}</dd></div>
      </dl>
    </section>}
    <TrendPlot title="Model wall time" description={comparison ? 'Exact model ID, matched batch, main then PR. Missing or unsuccessful executions are not zero.' : 'Per-model execution across commits. Missing or unsuccessful executions are not zero.'} commits={commits} series={plot} />
    <LocalComparison commits={commits} values={plot} />
    <ModeRibbon commits={commits} samples={batch2.map(sample => [sample])} />
    <div className="trend-inputs">
      <TrendPlot title="Input rows" description="Direct input footprint · OpenIVM Batch 2" commits={commits} format={rowsLabel}
        series={[{ label: 'Rows', color: plotColors.incremental, values: batch2.map(sample => available(sample?.rows)) }]} />
      <TrendPlot title="Input size" description="Direct input bytes · OpenIVM Batch 2" commits={commits} format={bytesLabel}
        series={[{ label: 'Bytes', color: plotColors.create, values: batch2.map(sample => available(sample?.bytes)) }]} />
    </div>
    <section className="trend-panel"><header className="trend-head"><div><h2>{comparison ? 'Execution measurements' : 'Commit measurements'}</h2><p>{comparison ? 'PR first, then main' : 'Most recent commit first'}</p></div></header>
      <div className="trend-table-scroll" tabIndex={0} role="region" aria-label="Scrollable commit measurements"><table className="trend-table">
        <thead><tr>{[comparison ? 'Execution' : 'Commit', seriesLabels.create, seriesLabels.incremental, ...comparison ? withBatch3 ? [seriesLabels.batch3] : [] : [seriesLabels.spark], 'Batch 2 mode', 'Input rows', 'Input bytes'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{[...commits].reverse().map(commit => {
          const point = query.samples.get(commit.id);
          const b2 = point?.incremental;
          const params = new URLSearchParams(scope.params);
          if (comparison) params.set('role', commit.id === comparison.main ? 'main' : 'pr');
          return <tr key={commit.id} className={commit.source === 'local' ? 'is-local' : undefined}>
            <th scope="row"><a href={href(commitPath(commit), params)}>{commitLabel(commit)}</a></th>
            <td>{statusTime(point?.create)}</td><td>{statusTime(b2)}<ModelParity evidence={b2} /></td>{(!comparison || withBatch3) && <td>{statusTime(point?.[comparison ? 'batch3' : 'spark'])}<ModelParity evidence={point?.[comparison ? 'batch3' : 'spark']} /></td>}<td>{actualMode(b2)}</td>
            <td>{b2?.rows == null ? '—' : exact.format(b2.rows)}</td><td>{b2?.bytes == null ? '—' : exact.format(b2.bytes)}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>
  </div>;
}
