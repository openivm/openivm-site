import { useLabels } from '../labels';
import type { Family } from '../labels';
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { machineTrendSegments, medianRow, percentHeatCap, referenceRow, saturationNote, secondsOf, seriesKeys, trendPositions } from './metrics.js';
import type { ModelSample, SeriesKey, TrendCommit } from './metrics.js';
import { CommitHeader, TimingCellButton, signed, timing } from './timing-matrix.js';
import type { RunRow } from '../data/api.js';
import { RunParity } from '../views/parity.js';

export const phaseLabels = {
  create: 'Batch 1 · OpenIVM',
  incremental: 'Batch 2 · OpenIVM',
  spark: 'Batch 2 · Without OpenIVM',
  batch3: 'Batch 3 · OpenIVM',
} satisfies Record<SeriesKey, string>;

export type MachineBadgeData = { number: number; color: string };

export function MachineBadge({ number, color, decorative }: MachineBadgeData & { decorative?: boolean }) {
  return <span className="overview-machine-number" style={{ color }} aria-hidden={decorative}>{number}</span>;
}

function TrendSegment({ previous, current, next }: { previous?: number; current: number; next?: number }) {
  const left = previous === undefined ? '' : `M0 ${(previous + current) / 2} L50 ${current}`;
  const right = next === undefined ? '' : `${left ? '' : `M50 ${current} `}L100 ${(current + next) / 2}`;
  return <svg className="overview-cell-trend" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
    {(left || right) && <path d={`${left} ${right}`} vector-effect="non-scaling-stroke" />}
    <line x1="50" x2="50" y1={current} y2={current + .01} vector-effect="non-scaling-stroke" />
  </svg>;
}

function EngineBadge({ family, openivm }: { family: Family; openivm: boolean }) {
  return <span className={`overview-engine ${openivm ? 'overview-engine-ivm' : 'overview-engine-spark'}`} aria-hidden="true">
    <img src={`/icons/${family === 'spark' ? 'apachespark' : 'duckdb'}.svg`} alt="" width="13" height="13" />{openivm && <span>+</span>}
  </span>;
}

type MatrixPhase = SeriesKey | 'batch3';
const modelPhases = ['create', 'incremental', 'batch3', 'spark'] as const;
type DurationGuide = { column: number; left: number; top: number; width: number; height: number; paths: string[] };

export function CommitMatrix({ title, baseline, commits, selected, select, duration: phaseDuration, state: phaseState, notice, runLinks, machinesByRun, batch3, phases: phaseOverride, referenceId, model = false, byMachine = false, embedded = false, diffTip = false }: {
  state?: (id: string, phase: SeriesKey) => string;
  title: string; baseline: string; commits: TrendCommit[]; selected?: string;
  select: (id: string, shift?: boolean) => void; duration: (id: string, phase: SeriesKey) => number | undefined; notice?: string; runLinks?: ReadonlyMap<string, { href: string; runner: string; host: string; parity?: RunRow['parity_status'] }>; model?: boolean;
  machinesByRun: ReadonlyMap<string, MachineBadgeData>;
  batch3?: (id: string) => ModelSample | undefined;
  phases?: readonly SeriesKey[]; referenceId?: string;
  byMachine?: boolean; embedded?: boolean; diffTip?: boolean;
}) {
  const { phaseLabels: labels, key: family, family: familyName } = useLabels();
  const phaseLabels = { ...labels, batch3: `${familyName} OpenIVM · Batch 3` };
  const showDurationBars = model || embedded;
  const phases: readonly MatrixPhase[] = phaseOverride ?? (model ? modelPhases : seriesKeys);
  const referenceLabel = referenceId ? 'main' : 'median';
  const duration = (id: string, phase: MatrixPhase) => phase === 'batch3' && batch3 ? secondsOf(batch3(id)) : phaseDuration(id, phase);
  const state = (id: string, phase: MatrixPhase) => phase === 'batch3' && batch3 ? batch3(id)?.status ?? 'missing' : phaseState?.(id, phase);
  const [percent, setPercent] = useState(false);
  const [hoveredColumn, setHoveredColumn] = useState<number>();
  const [focusedColumn, setFocusedColumn] = useState<number>();
  const highlightedColumn = hoveredColumn ?? focusedColumn;
  const id = useId();
  const rail = useRef<HTMLDivElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [guides, setGuides] = useState<DurationGuide[]>([]);
  const activeColumn = useRef<HTMLTableCellElement>(null);
  const pinnedColumn = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    if (!rail.current || !activeColumn.current || !pinnedColumn.current) return;
    const column = activeColumn.current.getBoundingClientRect();
    const { right } = rail.current.getBoundingClientRect();
    const left = pinnedColumn.current.getBoundingClientRect().right;
    if (column.right > right) rail.current.scrollLeft += column.right - right + 3;
    else if (column.left < left) rail.current.scrollLeft -= left - column.left + 3;
  }, [commits, selected]);
  useLayoutEffect(() => {
    const node = plot.current, viewport = rail.current;
    if (!showDurationBars || !node || !viewport) return;
    const measure = () => {
      if (!node.getClientRects().length) return;
      const origin = node.getBoundingClientRect();
      const cells = [...node.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')]);
      const next = (cells[0] ?? []).map((cell, column) => {
        const first = cell.getBoundingClientRect();
        const last = cells.at(-1)![column].getBoundingClientRect();
        const tips = cells.map(row => {
          const bar = row[column].querySelector('.overview-model-duration-bar')?.getBoundingClientRect();
          return bar && { x: bar.right - first.left, y: bar.top + bar.height / 2 - first.top };
        });
        const paths = tips.slice(0, -1).flatMap((tip, row) => {
          const next = tips[row + 1];
          return tip && next ? [`M${tip.x} ${tip.y}L${next.x} ${next.y}`] : [];
        });
        return { column, left: first.left - origin.left, top: first.top - origin.top,
          width: first.width, height: last.bottom - first.top, paths };
      }).filter(guide => guide.paths.length);
      setGuides(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node); observer.observe(viewport);
    return () => observer.disconnect();
  }, [showDurationBars, commits, selected, phaseDuration, batch3, phaseOverride, percent]);

  const machineNumbers = commits.map(commit => machinesByRun.get(commit.id)?.number);
  const machineColors = new Map([...machinesByRun.values()].map(({ number, color }) => [number, color]));
  const rows = phases.map(phase => {
    const values = commits.map(commit => duration(commit.id, phase));
    const row = referenceId ? referenceRow(values, duration(referenceId, phase)) : medianRow(values);
    const positions = trendPositions(row.cells.map(cell => cell.seconds), 5, 23);
    return { phase, ...row, positions, segments: byMachine ? machineTrendSegments(positions, machineNumbers) : undefined };
  });
  const score = (cell: { change?: number; percent?: number }) => percent ? cell.percent : cell.change;
  const extent = percent ? percentHeatCap : rows.reduce((max, row) =>
    row.cells.reduce((rowMax, cell) => Math.max(rowMax, Math.abs(cell.change ?? 0)), max), 0);
  const unit = percent ? '%' : ' s';
  const Heading = model ? 'h3' : 'h2';
  const maximumSeconds = rows.reduce((max, row) =>
    row.cells.reduce((rowMax, cell) => Math.max(rowMax, cell.seconds ?? 0), max), 0);
  return <section className={`${model ? 'overview-model-history' : embedded ? 'overview-matrix overview-matrix-embedded' : 'panel overview-matrix'}${showDurationBars ? ' overview-duration-matrix' : ''}`} aria-labelledby={`${id}-title`}>
    <div className="overview-matrix-tools">
      <div>{embedded ? <span id={`${id}-title`} className="overview-sr">{title}</span> : <Heading id={`${id}-title`}>{title}</Heading>}
        <p id={`${id}-baseline`} className="overview-note">{baseline}{showDurationBars && ' Bars: seconds, one scale across all rows and displayed commits.'}</p></div>
      <div className="overview-matrix-actions">
        {diffTip && <p id={`${id}-diff-tip`} className="overview-diff-tip"><kbd className="overview-keycap" title="Shift"><span aria-hidden="true">⇧</span> Shift</kbd> + click two runs to diff them</p>}
        <fieldset className="overview-mode">
          <legend className="overview-sr">{model ? 'Model heatmap value and color' : 'Heatmap value and color'}</legend>
          {[false, true].map(mode => <label key={String(mode)}>
            <input type="radio" name={`${id}-mode`} checked={percent === mode} onChange={() => setPercent(mode)} />
            <span>{mode ? `% vs ${referenceLabel}` : 'Duration (s)'}</span>
          </label>)}
        </fieldset>
      </div>
    </div>
    <div className="overview-matrix-scroll" role="region" aria-label={`${title}, horizontally scrollable`} tabIndex={0} ref={rail}>
      <div className="overview-matrix-plot" ref={plot}>
      <table className="overview-matrix-grid" aria-labelledby={`${id}-title`} aria-describedby={`${id}-baseline ${id}-legend${diffTip ? ` ${id}-diff-tip` : ''}`}>
        <thead><tr><th scope="col" ref={pinnedColumn}>Batch <small>Commit time (UTC)</small></th>
          {commits.map(commit => {
            const active = commit.id === selected;
            const run = runLinks?.get(commit.id);
            const machine = run && (run.host === 'unknown' ? run.runner : run.host);
            const number = machinesByRun.get(commit.id)?.number;
            const identity = `${number ? `Machine ${number}: ` : ''}${machine}`;
            return <th scope="col" key={commit.id} ref={active ? activeColumn : undefined} className={active ? 'is-selected' : undefined}>
              <CommitHeader commit={commit} selected={active} onClick={event => select(commit.id, event.shiftKey)} />
              {run && <RunParity status={run.parity} compact />}
              {run && <a className="transparency-run-link" href={run.href} title={identity} aria-label={`Run details · ${identity}`}>
                Run details
              </a>}
            </th>;
          })}
        </tr></thead>
        <tbody>{rows.map(({ phase, reference, cells, positions, segments }) => <tr key={phase}>
          <th scope="row"><span className="overview-phase-label">
            <EngineBadge family={family} openivm={phase !== 'spark'} />
            <span>{phaseLabels[phase]}<small>{referenceId ? 'Main' : 'Median'}: {reference === undefined ? 'Not measured' : timing(reference)}</small></span>
          </span></th>
          {cells.map((cell, index) => {
            const commit = commits[index];
            const active = commit.id === selected;
            const value = score(cell);
            const y = positions[index];
            const machine = machinesByRun.get(commit.id);
            const label = `${phaseLabels[phase]} · ${commit.label ? `${commit.label} · ` : ''}${commit.sha.slice(0, 7)}${machine ? ` · Machine ${machine.number}` : ''} · ${cell.seconds === undefined ? (state?.(commit.id, phase) ?? 'Missing') : timing(cell.seconds)} · ${cell.percent === undefined ? '% not comparable' : `${signed(cell.percent, '%')} vs ${referenceLabel}`} · ${cell.change === undefined ? 'seconds difference not comparable' : `${signed(cell.change, ' s')} vs ${referenceLabel}`}`;
            return <td key={commit.id} className={active ? 'is-selected' : undefined}
              data-duration-highlight={showDurationBars && highlightedColumn === index ? '' : undefined}>
              <TimingCellButton change={value} extent={extent} selected={active} details={label} failed={state?.(commit.id, phase) === 'failed'}
                aria-pressed={selected === undefined ? undefined : active} onClick={event => select(commit.id, event.shiftKey)}
                onPointerEnter={showDurationBars ? () => setHoveredColumn(index) : undefined}
                onPointerLeave={showDurationBars ? () => setHoveredColumn(undefined) : undefined}
                onPointerDown={showDurationBars ? () => setFocusedColumn(undefined) : undefined}
                onFocus={event => { if (showDurationBars && event.currentTarget.matches(':focus-visible')) setFocusedColumn(index); }}
                onBlur={() => setFocusedColumn(undefined)}
                onKeyDown={event => { if (showDurationBars && event.currentTarget.matches(':focus-visible')) setFocusedColumn(index); }}>
                <span className={showDurationBars ? 'overview-model-timing-value' : undefined}>
                  {machine && <MachineBadge {...machine} decorative />}
                  {cell.seconds === undefined ? state?.(commit.id, phase) ?? 'Missing' : percent ? signed(cell.percent, '%') : timing(cell.seconds)}
                </span>
                {showDurationBars && cell.seconds !== undefined && <span className="overview-model-duration-track" aria-hidden="true">
                  <span className="overview-model-duration-bar" style={{ width: `${maximumSeconds ? cell.seconds / maximumSeconds * 100 : 0}%` }} />
                </span>}
              </TimingCellButton>
              {segments ? (segments[index].length > 0 || (machine && y !== undefined)) &&
                <svg className="overview-cell-trend" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
                  {segments[index].map(segment => <path key={`${segment.machine}:${segment.path}`} d={segment.path}
                    stroke={machineColors.get(segment.machine)} data-machine={segment.machine} vector-effect="non-scaling-stroke" />)}
                  {machine && y !== undefined && <line x1="50" x2="50" y1={y} y2={y + .01}
                    stroke={machine.color} data-machine={machine.number} vector-effect="non-scaling-stroke" />}
                </svg> : y !== undefined && <TrendSegment previous={positions[index - 1]} current={y} next={positions[index + 1]} />}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
      {showDurationBars && guides.map(guide => <svg key={guide.column} className="overview-duration-guide" aria-hidden="true"
        data-duration-highlight={highlightedColumn === guide.column ? '' : undefined}
        viewBox={`0 0 ${guide.width} ${guide.height}`}
        style={{ left: `${guide.left}px`, top: `${guide.top}px`, width: `${guide.width}px`, height: `${guide.height}px` }}>
        {guide.paths.map(path => <path key={path} d={path} />)}
      </svg>)}
      </div>
    </div>
    <div id={`${id}-legend`} className="overview-matrix-legend overview-note">
      {byMachine ? <span>Lines: duration by runner, shared scale per phase</span>
        : <span className="overview-trend-key">Line: duration by run, scaled per phase</span>}
      {machinesByRun.size > 0 && <span>Numbers match the Runner filter</span>}
      <span>Color: {percent ? '% difference' : 'Seconds difference'} from {referenceId ? 'main' : 'row median'}</span>
      <span className="timing-key faster">Faster{extent ? ` (${signed(-extent, unit)})` : ''}</span>
      <span className="timing-key">{referenceId ? 'Same as main' : 'At median'}</span>
      <span className="timing-key slower">Slower{extent ? ` (${signed(extent, unit)})` : ''}</span>
      <span>— No comparable value</span>
      {percent && <span>{saturationNote}</span>}
    </div>
    {notice && <p className="overview-note">{notice}</p>}
  </section>;
}
