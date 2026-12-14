import { useLabels } from '../labels';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { KeyboardEvent, MouseEvent } from 'preact/compat';
import { commitLabel, comparisonText, heatStrength, modelCells, pairedKeys, percentChange, percentHeatCap, rankedModels, saturationNote, seriesKeys, seriesLabels, shortSha, summarize, time, trendPositions } from './metrics';
import type { ComparisonSelection } from '../../comparison';
import type { ColorMode, SeriesKey, SortMode, SortOrder, TimingCell, TrendCommit, TrendModel } from './metrics';
import { commitStamp, signed, timing } from './timing-matrix';
import { href } from '../app/routes';
import { windowCommits } from '../app/trend-scope';
import { machineKey, rowSampleKey } from '../data/api';
import type { RunRow } from '../data/api';
import { ModelParity, modelParityLabel, RunParity } from '../views/parity';
import { parityCircle, parityStrokes } from '../views/parity-icons';
import { MachineBadge } from './CommitMatrix';
import type { MachineBadgeData } from './CommitMatrix';
import './trend.css';

const cellWidth = 92, cellHeight = 32, gutter = 3;
const colWidth = cellWidth + gutter, rowHeight = cellHeight + gutter;
const colorModes: Record<ColorMode, string> = { history: 'Trailing history', previous: 'Previous commit', speedup: 'vs without OpenIVM' };
const sortModes: Record<SortMode, string> = { regression: 'Latest regression', time: 'Absolute time', name: 'Model name' };
const explanations: Record<ColorMode, string> = {
  history: 'Compared with the median of the previous 8 observed cloud commits for each model.',
  previous: 'Compared with the immediately preceding cloud commit for each model.',
  speedup: 'Compared with the same model in the engine without OpenIVM at Batch 2 at the same commit.',
};
const sortHelp: Record<SortMode, string> = {
  regression: 'Latest commit vs trailing median, regardless of Color.',
  time: 'Latest commit’s duration for the selected batch.',
  name: 'Alphabetical by model name.',
};

type Index = { row: number; col: number };
type GridRow = { project: string; model?: TrendModel; count: number; cells: TimingCell[] };
type Detail = { row: GridRow; commit: TrendCommit; cell: TimingCell };
type Paint = { field: string; ink: string; line: string; fast: string; slow: string; blue: string; local: string;
  parityPaths: Record<'passed' | 'failed', Path2D> };

export interface HeatmapProps {
  sf: number;
  project?: string;
  commits: TrendCommit[];
  limit?: number;
  models: TrendModel[];
  runs?: readonly RunRow[];
  fleet?: ReadonlyMap<string, MachineBadgeData>;
  localOverlay?: boolean;
  colorMode?: ColorMode;
  sortMode?: SortMode;
  params?: URLSearchParams;
  comparison?: ComparisonSelection;
  batches?: readonly number[];
  onSelectCell?: (project: string, model: string | undefined, commit: TrendCommit) => void;
}

function drawCell(ctx: CanvasRenderingContext2D, cell: TimingCell, x: number, y: number, paint: Paint, parity?: 'passed' | 'failed' | null) {
  const percent = percentChange(cell);
  const heat = heatStrength(percent, percentHeatCap) * .55;
  ctx.beginPath();
  ctx.roundRect(x, y, cellWidth, cellHeight, 3);
  ctx.fillStyle = heat && percent !== undefined
    ? `color-mix(in srgb, ${percent < 0 ? paint.fast : paint.slow} ${heat}%, ${paint.field})` : paint.field;
  ctx.fill();
  if (cell.failed) {
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    for (let h = -rowHeight; h < colWidth; h += 7) {
      ctx.moveTo(x + h, y + rowHeight);
      ctx.lineTo(x + h + rowHeight, y);
    }
    ctx.strokeStyle = paint.line;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = paint.ink;
  ctx.fillText(cell.seconds === undefined ? cell.state ?? 'Missing' : signed(percent, '%'), x + cellWidth / 2, y + cellHeight - 8);
  if (parity) {
    ctx.save();
    ctx.translate(x + cellWidth - 17, y + cellHeight - 16);
    ctx.beginPath();
    ctx.arc(8, 8, 6.5, 0, 2 * Math.PI);
    ctx.fillStyle = paint.field;
    ctx.fill();
    ctx.strokeStyle = parity === 'passed' ? paint.fast : paint.slow;
    ctx.lineWidth = 1.5;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.stroke(paint.parityPaths[parity]);
    ctx.restore();
  }
}

function drawTrends(ctx: CanvasRenderingContext2D, trends: (number | undefined)[][], firstCol: number,
  firstRow: number, visibleCols: number, visibleRows: number, color: string) {
  const lines = new Path2D(), markers = new Path2D();
  for (let r = 0; r < visibleRows; r++) {
    const trend = trends[firstRow + r];
    let connected = false;
    // Include a neighbor so a line continues to the edge of the virtualized canvas.
    for (let col = Math.max(0, firstCol - 1); col < Math.min(trend.length, firstCol + visibleCols + 1); col++) {
      const height = trend[col];
      if (height === undefined) {
        connected = false;
        continue;
      }
      const x = (col - firstCol) * colWidth + cellWidth / 2;
      const y = r * rowHeight + height;
      if (connected) lines.lineTo(x, y); else lines.moveTo(x, y);
      connected = true;
      if (col >= firstCol && col < firstCol + visibleCols) {
        markers.moveTo(x + 2, y);
        markers.arc(x, y, 2, 0, Math.PI * 2);
      }
    }
  }
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = 1.75;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.stroke(lines);
  ctx.fill(markers);
}

function cellLabel(row: GridRow, commit: TrendCommit, cell: TimingCell, baseline: string, series: Exclude<SeriesKey, 'spark'>) {
  const subject = row.model ? `${row.model.name} (${row.project})` : row.project;
  const change = percentChange(cell);
  const observed = row.model ? `Observed: ${timing(cell.seconds)}`
    : `All-model total: ${timing(cell.seconds)} · Paired models: ${timing(cell.pairedSeconds)}`;
  const value = cell.seconds === undefined ? cell.state ?? 'Missing'
    : `${observed} · ${baseline}: ${timing(cell.reference)} · ${change === undefined ? 'No comparable baseline' : signed(change, '%')}${cell.failed ? ' · Includes failures' : ''}`;
  const sample = row.model?.samples.get(commit.id)?.[series];
  const parity = sample && modelParityLabel(sample);
  return `${subject} · ${seriesLabels[series]} · ${commit.sha} · ${commitStamp(commit)}${commit.source === 'local' ? ' · Local' : ''} · ${value}${parity ? ` · ${parity}` : ''}`;
}

const route = (project: string, model: string | undefined, params?: URLSearchParams) => href(model === undefined
  ? `project/${encodeURIComponent(project)}` : `query/${encodeURIComponent(project)}/${encodeURIComponent(model)}`, params);

export function HeatmapView({ sf, project, commits, limit, models, runs, fleet, localOverlay = true, colorMode = 'history', sortMode = 'regression',
  params, comparison, batches, onSelectCell }: HeatmapProps) {
  const { seriesLabels } = useLabels();
  const name = useId();
  const [sort, setSort] = useState(sortMode);
  const [order, setOrder] = useState<SortOrder>(sortMode === 'name' ? 'asc' : 'desc');
  const [mode, setMode] = useState(colorMode);
  const [batch, setBatch] = useState<Exclude<SeriesKey, 'spark'>>('incremental');
  const [compareLocal, setCompareLocal] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<Index>({ row: 0, col: 0 });
  const [hover, setHover] = useState<(Index & { x: number; y: number })>();
  const [focused, setFocused] = useState(false);
  const [detail, setDetail] = useState<Detail>();
  const [viewport, setViewport] = useState({ x: 0, y: 0, w: 0, h: 0 });
  const scroll = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const series = !comparison && mode === 'speedup' ? 'incremental' : batch;
  const history = useMemo(() => commits.filter(commit => localOverlay || commit.source !== 'local'), [commits, localOverlay]);
  const domain = useMemo(() => windowCommits(history, limit), [history, limit]);
  const visible = useMemo(() => new Set(domain.map(commit => commit.id)), [domain]);
  const machinesByCommit = useMemo(() => {
    const groups = new Map<string, Map<number, MachineBadgeData>>();
    for (const run of runs ?? []) {
      const id = rowSampleKey(run);
      if (!visible.has(id)) continue;
      const key = machineKey(run);
      const badge = key && fleet?.get(key);
      if (!badge) continue;
      const machines = groups.get(id) ?? new Map<number, MachineBadgeData>();
      machines.set(badge.number, badge);
      groups.set(id, machines);
    }
    return new Map([...groups].map(([id, machines]) => [id, [...machines.values()].sort((a, b) => a.number - b.number)]));
  }, [fleet, runs, visible]);
  const showMachines = machinesByCommit.size > 0;
  const parityByCommit = useMemo(() => {
    const groups = new Map<string, Set<NonNullable<RunRow['parity_status']>>>();
    for (const run of runs ?? []) {
      const id = rowSampleKey(run);
      if (!visible.has(id)) continue;
      const outcomes = groups.get(id) ?? new Set();
      if (!run.parity_status) continue;
      outcomes.add(run.parity_status);
      groups.set(id, outcomes);
    }
    return groups;
  }, [runs, visible]);
  const headHeight = (showMachines ? 104 : 86) + (parityByCommit.size ? 17 : 0) + (comparison ? 18 : 0);
  const hasLocal = domain.some(commit => commit.source === 'local');
  const hasCloud = domain.some(commit => commit.source === 'cloud');
  const groups = useMemo(() => {
    const byProject = new Map<string, TrendModel[]>();
    for (const model of models) {
      if ((project && model.project !== project) || !domain.some(commit => model.samples.has(commit.id))) continue;
      const existing = byProject.get(model.project);
      if (existing) existing.push(model);
      else byProject.set(model.project, [model]);
    }
    return [...byProject].sort(([a], [b]) => a.localeCompare(b)).map(([key, entries]) => {
      const rows = rankedModels(entries, history, sort, series, order, comparison?.main).map(({ model }): GridRow => ({
        project: key, model, count: 1, cells: modelCells(model, history, mode, compareLocal, series, comparison?.main).filter((_, index) => visible.has(history[index].id)),
      }));
      return { rows, summary: { project: key, count: rows.length, cells: domain.map((_, i) => summarize(rows.map(row => row.cells[i]))) } };
    });
  }, [models, domain, history, visible, project, sort, mode, series, compareLocal, order, comparison]);
  const modelCount = groups.reduce((count, group) => count + group.rows.length, 0);
  const grid = useMemo<GridRow[]>(() => groups.flatMap(({ rows, summary }) => collapsed.has(summary.project) ? [summary] : [summary, ...rows]), [groups, collapsed]);
  const trends = useMemo(() => grid.map(row => trendPositions(row.cells.map(cell => cell.failed ? undefined : cell.seconds), 4, 14)), [grid]);
  const totals = useMemo(() => domain.map((_, i) => summarize(groups.map(({ summary }) => summary.cells[i])).seconds), [domain, groups]);
  const totalMax = totals.reduce<number>((max, value) => Math.max(max, value ?? 0), 0);
  const labelWidth = viewport.w && viewport.w < 570 ? 148 : 258;
  const firstCol = Math.floor(viewport.x / colWidth), firstRow = Math.floor(viewport.y / rowHeight);
  const visibleCols = Math.min(domain.length - firstCol, Math.max(0, Math.ceil((viewport.w - labelWidth) / colWidth)) + 2);
  const visibleRows = Math.min(grid.length - firstRow, Math.max(0, Math.ceil((viewport.h - headHeight) / rowHeight)) + 2);
  const cursor = { row: Math.min(active.row, grid.length - 1), col: Math.min(active.col, domain.length - 1) };
  const activeCell = grid[cursor.row]?.cells[cursor.col];
  const hoverCell = hover ? grid[hover.row]?.cells[hover.col] : undefined;
  const valid = domain.length > 0 && grid.length > 0;
  const baselineFor = (commit: TrendCommit) => comparison ? 'Main' : mode === 'speedup' ? 'Without OpenIVM'
    : commit.source === 'local' && compareLocal ? 'Latest cloud commit'
    : mode === 'previous' ? 'Previous commit' : 'History median';

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const measure = () => setViewport({ x: node.scrollLeft, y: node.scrollTop, w: node.clientWidth, h: node.clientHeight });
    node.scrollLeft = node.scrollWidth;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener('scroll', measure, { passive: true });
    return () => { observer.disconnect(); node.removeEventListener('scroll', measure); };
  }, [valid, domain.length]);

  useLayoutEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext('2d');
    if (!node || !ctx) return;
    const parityPaths = {
      passed: new Path2D(`${parityCircle} ${parityStrokes.passed}`),
      failed: new Path2D(`${parityCircle} ${parityStrokes.failed}`),
    };
    const render = () => {
        const css = getComputedStyle(node);
        const color = (name: string) => css.getPropertyValue(name).trim();
        const paint = { field: color('--field'), ink: color('--ink'), line: color('--line'), fast: color('--fast'),
          slow: color('--slow'), blue: color('--blue'), local: color('--trend-local'), parityPaths };
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.round(visibleCols * colWidth * dpr), height = Math.round(visibleRows * rowHeight * dpr);
        if (node.width !== width) node.width = width;
        if (node.height !== height) node.height = height;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width / dpr, height / dpr);
        ctx.lineCap = 'butt';
        ctx.font = `650 13px ${css.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let c = 0; c < visibleCols; c++) {
          const col = firstCol + c;
          const x = c * colWidth;
          for (let r = 0; r < visibleRows; r++) {
            const y = r * rowHeight;
            const row = firstRow + r;
            drawCell(ctx, grid[row].cells[col], x, y, paint, grid[row].model?.samples.get(domain[col].id)?.[series]?.parity_status);
          }
          drawTrends(ctx, trends, firstCol, firstRow, visibleCols, visibleRows, paint.blue);
          for (const position of [focused ? cursor : undefined, hover]) {
            if (!position) continue;
            const x = (position.col - firstCol) * colWidth, y = (position.row - firstRow) * rowHeight;
            ctx.strokeStyle = paint.blue;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(x + 1, y + 1, cellWidth - 2, cellHeight - 2, 3);
            ctx.stroke();
          }
          if (domain[col].source === 'local') {
            ctx.strokeStyle = paint.local;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(x + 1, 0); ctx.lineTo(x + 1, visibleRows * rowHeight);
            ctx.moveTo(x + cellWidth - 1, 0); ctx.lineTo(x + cellWidth - 1, visibleRows * rowHeight);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
    };
    render();
    const observer = new MutationObserver(render);
    observer.observe(node.closest('[data-theme]') ?? document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [domain, grid, trends, firstCol, firstRow, visibleCols, visibleRows, focused, cursor.row, cursor.col, hover?.row, hover?.col]);

  useEffect(() => {
    if (detail && !dialog.current?.open) dialog.current?.showModal();
  }, [detail]);

  function select(index: Index) {
    const row = grid[index.row], commit = domain[index.col];
    if (!row || !commit) return;
    setDetail({ row, commit, cell: row.cells[index.col] });
    onSelectCell?.(row.project, row.model?.id, commit);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || !valid) return;
    const { row, col } = cursor;
    const edge = event.ctrlKey || event.metaKey;
    let next: Index;
    switch (event.key) {
      case 'Enter': case ' ': event.preventDefault(); select(cursor); return;
      case 'ArrowUp': next = { row: row - 1, col }; break;
      case 'ArrowDown': next = { row: row + 1, col }; break;
      case 'ArrowLeft': next = { row, col: col - 1 }; break;
      case 'ArrowRight': next = { row, col: col + 1 }; break;
      case 'Home': next = { row: edge ? 0 : row, col: 0 }; break;
      case 'End': next = { row: edge ? grid.length - 1 : row, col: domain.length - 1 }; break;
      case 'PageUp': next = { row: row - Math.max(1, visibleRows - 2), col }; break;
      case 'PageDown': next = { row: row + Math.max(1, visibleRows - 2), col }; break;
      default: return;
    }
    event.preventDefault();
    next.row = Math.max(0, Math.min(grid.length - 1, next.row));
    next.col = Math.max(0, Math.min(domain.length - 1, next.col));
    setActive(next);
    const node = scroll.current;
    if (!node) return;
    const x = next.col * colWidth;
    const y = next.row * rowHeight;
    if (x < node.scrollLeft) node.scrollLeft = x;
    if (x + colWidth > node.scrollLeft + node.clientWidth - labelWidth) node.scrollLeft = x + colWidth - node.clientWidth + labelWidth;
    if (y < node.scrollTop) node.scrollTop = y;
    if (y + rowHeight > node.scrollTop + node.clientHeight - headHeight) node.scrollTop = y + rowHeight - node.clientHeight + headHeight;
  }

  function pointer(event: MouseEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    if (x % colWidth >= cellWidth || y % rowHeight >= cellHeight) return undefined;
    return { row: firstRow + Math.floor(y / rowHeight), col: firstCol + Math.floor(x / colWidth) };
  }

  function toggle(key: string) {
    setHover(undefined);
    setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const y = (value: number) => totalMax > 0 ? 20 - 17 * value / totalMax : 20;

  return <section className="trend-panel heat-panel" aria-labelledby={`${name}-title`}>
    <header className="trend-head">
      <div><p className="trend-kicker">{comparison ? 'PAIRED COMPARISON' : 'COMMIT HISTORY'} · SF{sf}</p><h2 id={`${name}-title`}>Query performance heatmap</h2>
        <p>{modelCount.toLocaleString()} models · {domain.length.toLocaleString()} {comparison ? 'executions · Main then PR' : 'commits · Oldest to newest'}</p></div>
      <div className="trend-controls">
        {comparison ? <div><strong>Color: vs main</strong><small>Same exact model and batch. Color shows the raw difference, not a significance test.</small></div>
          : <div><label>Color<select value={mode} aria-describedby={`${name}-color`} onChange={event => { setMode(event.currentTarget.value as ColorMode); setCompareLocal(false); }}>{Object.entries(colorModes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><small id={`${name}-color`}>{hasCloud || mode === 'speedup' ? explanations[mode] : 'Compared with earlier local commits.'}</small></div>}
        <div><label>Batch<select value={series} aria-describedby={`${name}-batch`} disabled={!comparison && mode === 'speedup'} onChange={event => setBatch(event.currentTarget.value === 'create' ? 'create' : event.currentTarget.value === 'batch3' ? 'batch3' : 'incremental')}><option value="create">Batch 1</option><option value="incremental">Batch 2</option>{comparison && pairedKeys({ batches }).includes('batch3') && <option value="batch3">Batch 3</option>}</select></label><small id={`${name}-batch`}>{!comparison && mode === 'speedup' ? 'Same-family comparisons use Batch 2.' : `Recorded model execution in Batch ${series === 'create' ? 1 : series === 'batch3' ? 3 : 2}.`}</small></div>
        <div><label>Sort models<select value={sort} aria-describedby={`${name}-sort`} onChange={event => {
          const next = event.currentTarget.value as SortMode;
          setSort(next); setOrder(next === 'name' ? 'asc' : 'desc');
        }}>{Object.entries(sortModes).map(([key, label]) => <option key={key} value={key}>{comparison && key === 'regression' ? 'PR change vs main' : label}</option>)}</select></label><small id={`${name}-sort`}>{comparison && sort === 'regression' ? 'PR vs main for this batch.' : sortHelp[sort]}</small></div>
        <div><label>Order<select value={order} aria-describedby={`${name}-order`} onChange={event => setOrder(event.currentTarget.value === 'asc' ? 'asc' : 'desc')}><option value="asc">Ascending</option><option value="desc">Descending</option></select></label><small id={`${name}-order`}>Missing values always come last.</small></div>
      </div>
    </header>
    <div className="heat-key" id={`${name}-help`}>
      <span className="heat-trend-key">Line: duration by run, scaled per row</span>
      <span className="timing-key faster">Faster</span><span className="timing-key">At baseline</span><span className="timing-key slower">Slower</span>
      <span>{saturationNote}</span>
      <span>— No baseline / missing</span><span><i className="timing-failed" /> Failed execution</span>
      {hasLocal && <span><i className="heat-local" /> Local</span>}
      {hasLocal && hasCloud && mode !== 'speedup' && <label className="heat-local-toggle"><input type="checkbox" checked={compareLocal} onChange={event => setCompareLocal(event.currentTarget.checked)} /> Local vs latest cloud commit</label>}
    </div>
    {valid ? <>
      <div className="heat-scroll" ref={scroll} role="grid" aria-label="Model timings by commit" aria-describedby={`${name}-help ${name}-keys`} aria-rowcount={grid.length} aria-colcount={domain.length} tabIndex={0}
        aria-activedescendant={activeCell ? `${name}-cell` : undefined} onKeyDown={navigate}
        onFocus={event => { if (event.target === event.currentTarget) { setFocused(true); setActive(previous => ({ row: Math.max(previous.row, firstRow), col: Math.max(previous.col, firstCol) })); } }} onBlur={() => setFocused(false)} onScroll={() => setHover(undefined)}>
        {activeCell && <div className="trend-sr" role="row" aria-rowindex={cursor.row + 1}><span id={`${name}-cell`} role="gridcell" aria-colindex={cursor.col + 1}>{cellLabel(grid[cursor.row], domain[cursor.col], activeCell, baselineFor(domain[cursor.col]), series)}</span></div>}
        <div className="heat-board" style={{ width: `${labelWidth + domain.length * colWidth}px` }}>
          <div className="heat-head" style={{ height: `${headHeight}px` }}>
            <div className="heat-corner" style={{ width: `${labelWidth}px` }}><strong>Models</strong><small>Header: total model seconds</small></div>
            {domain.map((commit, i) => {
              const value = totals[i], previous = totals[i - 1], next = totals[i + 1];
              const machines = machinesByCommit.get(commit.id);
              const parity = parityByCommit.get(commit.id);
              return <div key={commit.id} className={`heat-commit${commit.source === 'local' ? ' is-local' : ''}`} style={{ width: `${colWidth}px` }}
                title={`${commitLabel(commit)} · ${time(value)} summed model time${machines ? ` · Runners: ${machines.map(({ number }) => number).join(', ')}` : ''}`}>
                <svg width={colWidth} height="23" viewBox={`0 0 ${colWidth} 23`} aria-hidden="true">
                  {value !== undefined && <>
                    {previous !== undefined && <line x1="0" y1={(y(previous) + y(value)) / 2} x2={colWidth / 2} y2={y(value)} />}
                    {next !== undefined && <line x1={colWidth / 2} y1={y(value)} x2={colWidth} y2={(y(value) + y(next)) / 2} />}
                    <circle cx={colWidth / 2} cy={y(value)} r="2.1" />
                  </>}
                </svg>{commit.label && <strong>{commit.label}</strong>}<time dateTime={new Date(commit.at).toISOString()}>{commitStamp(commit).replace(/ (\d\d:\d\d:\d\d UTC)$/, '\n$1')}</time><code>{shortSha(commit)}{commit.source === 'local' && ' · Local'}</code>
                {showMachines && <div className="heat-commit-machines">{machines?.map(badge => <MachineBadge key={badge.number} {...badge} />)}</div>}
                {parity && (parity.size === 1 ? <RunParity status={[...parity][0]} compact /> : <small>Mixed parity</small>)}
              </div>;
            })}
          </div>
          <div className="heat-labels" style={{ width: `${labelWidth}px` }}>
            {grid.map((row, i) => <div key={JSON.stringify([row.project, row.model?.id])} className={`heat-label${row.model ? '' : ' is-summary'}`} style={{ height: `${rowHeight}px` }}>
              {row.model ? <span title={row.model.name}>{row.model.name}</span> : <button type="button" title={row.project} aria-expanded={!collapsed.has(row.project)} onClick={() => toggle(row.project)}><span aria-hidden="true">{collapsed.has(row.project) ? '▸' : '▾'}</span><strong>{row.project}</strong><small>{row.count}</small></button>}
              <span className="trend-sr">Row {i + 1}</span>
            </div>)}
          </div>
          {visibleCols > 0 && visibleRows > 0 && <canvas ref={canvas} aria-hidden="true" style={{ left: `${labelWidth + firstCol * colWidth}px`, top: `${headHeight + firstRow * rowHeight}px`, width: `${visibleCols * colWidth}px`, height: `${visibleRows * rowHeight}px` }}
            onMouseMove={event => { const index = pointer(event); setHover(index && { ...index, x: event.clientX, y: event.clientY }); }} onMouseLeave={() => setHover(undefined)}
            onClick={event => { const index = pointer(event); if (!index) return; scroll.current?.focus({ preventScroll: true }); setActive(index); setHover(undefined); select(index); }} />}
        </div>
      </div>
      <footer className="heat-footer"><span id={`${name}-keys`}>Arrow keys to explore · Enter for details</span></footer>
      {hover && hoverCell && !detail && <div className="heat-tooltip" aria-hidden="true" style={{ left: `${Math.max(8, Math.min(hover.x + 14, window.innerWidth - 276))}px`, top: `${Math.max(8, Math.min(hover.y + 16, window.innerHeight - 140))}px` }}>{cellLabel(grid[hover.row], domain[hover.col], hoverCell, baselineFor(domain[hover.col]), series)}</div>}
    </> : <p className="trend-empty">No model history recorded at SF{sf}{project ? ` for ${project}` : ''}{params?.has('machine') ? ' on this machine' : ''}.</p>}
    {detail && <dialog ref={dialog} className="trend-drawer" aria-labelledby={`${name}-detail`} onClose={() => setDetail(undefined)} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="trend-drawer-content"><div className="trend-head"><p className="trend-kicker">COMMIT DETAIL</p><button type="button" onClick={() => dialog.current?.close()} aria-label="Close detail">Close</button></div>
        <h2 id={`${name}-detail`}>{detail.row.model?.name ?? detail.row.project}</h2><p>{detail.row.model ? `${detail.row.project} · ` : ''}{commitLabel(detail.commit)}</p>
        <dl><dt>{seriesLabels[series]}</dt><dd>{time(detail.cell.seconds)}</dd><dt>{comparison ? 'Change vs main' : 'Comparison'}</dt><dd>{comparisonText(detail.cell, comparison ? 'history' : mode)}</dd>
          {detail.cell.failed && <><dt>Status</dt><dd>{detail.cell.state ?? 'failed'}</dd></>}
          {detail.row.model ? (comparison ? pairedKeys({ batches }) : seriesKeys).map(key => {
            const sample = detail.row.model?.samples.get(detail.commit.id)?.[key];
            return sample && <div key={key}><dt>{seriesLabels[key]}</dt><dd>{time(sample.seconds)} · {sample.status}{sample.mode ? ` · ${sample.mode}` : ''}<ModelParity evidence={sample} /></dd></div>;
          }) : <><dt>Model timings recorded</dt><dd>{detail.cell.coverage ?? 0} / {detail.row.count}</dd></>}
        </dl>
        <a href={route(detail.row.project, detail.row.model?.id, params)} onClick={() => dialog.current?.close()}>Open {detail.row.model ? 'query' : 'project'} history →</a>
      </div>
    </dialog>}
  </section>;
}
