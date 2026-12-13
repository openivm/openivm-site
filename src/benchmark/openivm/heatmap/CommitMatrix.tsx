import { useLabels } from '../labels';
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { machineTrendSegments, medianRow, percentHeatCap, saturationNote, secondsOf, seriesKeys, trendPositions } from './metrics.js';
import type { ModelSample, SeriesKey, TrendCommit } from './metrics.js';
import { CommitHeader, TimingCellButton, signed, timing } from './timing-matrix.js';
import type { RunRow } from '../data/api.js';
import { RunParity } from '../views/parity.js';

export const phaseLabels = {
  create: 'Batch 1 · OpenIVM',
  incremental: 'Batch 2 · OpenIVM',
  spark: 'Batch 2 · Without OpenIVM',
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

type MatrixPhase = SeriesKey | 'batch3';
const batchPhases = ['create', 'incremental', 'batch3'] as const;
const batchBarHeight = 126;
const compactSeconds = (seconds: number) => seconds > 0 && seconds < .01 ? '<.01'
  : seconds.toLocaleString('en', { notation: 'compact', maximumFractionDigits: seconds < 1 ? 2 : seconds < 10 ? 1 : 0 }).replace(/^0\./, '.');

export function CommitMatrix({ title, baseline, commits, selected, select, duration: phaseDuration, state: phaseState, notice, runLinks, machinesByRun, batch3, modelName, model = false, byMachine = false, embedded = false }: {
  state?: (id: string, phase: SeriesKey) => string;
  title: string; baseline: string; commits: TrendCommit[]; selected?: string;
  select: (id: string) => void; duration: (id: string, phase: SeriesKey) => number | undefined; notice?: string; runLinks?: ReadonlyMap<string, { href: string; runner: string; host: string; parity?: RunRow['parity_status'] }>; model?: boolean;
  machinesByRun: ReadonlyMap<string, MachineBadgeData>;
  batch3?: (id: string) => ModelSample | undefined;
  modelName?: string;
  byMachine?: boolean; embedded?: boolean;
}) {
  const { phaseLabels: labels, key: family, family: familyName } = useLabels();
  const phaseLabels = { ...labels, batch3: `${familyName} OpenIVM · Batch 3` };
  const showBatches = model;
  const phases: readonly MatrixPhase[] = showBatches ? [...batchPhases, 'spark'] : seriesKeys;
  const duration = (id: string, phase: MatrixPhase) => phase === 'batch3' ? secondsOf(batch3?.(id)) : phaseDuration(id, phase);
  const state = (id: string, phase: MatrixPhase) => phase === 'batch3' ? batch3?.(id)?.status ?? 'missing' : phaseState?.(id, phase);
  const [percent, setPercent] = useState(false);
  const id = useId();
  const rail = useRef<HTMLDivElement>(null);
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

  const machineNumbers = commits.map(commit => machinesByRun.get(commit.id)?.number);
  const machineColors = new Map([...machinesByRun.values()].map(({ number, color }) => [number, color]));
  const rows = phases.map(phase => {
    const row = medianRow(commits.map(commit => duration(commit.id, phase)));
    const positions = trendPositions(row.cells.map(cell => cell.seconds), 5, 23);
    return { phase, ...row, positions, segments: byMachine ? machineTrendSegments(positions, machineNumbers) : undefined };
  });
  const score = (cell: { change?: number; percent?: number }) => percent ? cell.percent : cell.change;
  const extent = percent ? percentHeatCap : rows.reduce((max, row) =>
    row.cells.reduce((rowMax, cell) => Math.max(rowMax, Math.abs(cell.change ?? 0)), max), 0);
  const unit = percent ? '%' : ' s';
  const Heading = model ? 'h3' : 'h2';
  const selectedIndex = commits.findIndex(commit => commit.id === selected);
  const selectedCommit = commits[selectedIndex];
  const selectedBatches = batchPhases.map((phase, i) => {
    const seconds = rows.find(row => row.phase === phase)?.cells[selectedIndex]?.seconds;
    const unavailable = selectedCommit ? state(selectedCommit.id, phase) ?? 'missing' : 'no selected commit';
    return { phase, label: `B${i + 1}`, seconds,
      details: `${phaseLabels[phase]}: ${seconds === undefined ? `Unavailable · ${unavailable}` : timing(seconds)}` };
  });
  const maximum = Math.max(0, ...selectedBatches.map(batch => batch.seconds ?? 0));
  const batchScale = selectedBatches.some(batch => batch.seconds !== undefined)
    ? `Shared linear scale from zero to ${timing(maximum)}.` : 'No successful batch durations are available.';
  const batchDescription = selectedCommit
    ? `${modelName ?? 'Selected model'}, ${familyName} OpenIVM, commit ${selectedCommit.sha}. ${selectedBatches.map(batch => batch.details).join('; ')}. Model execution time, not engine-batch wall time. ${batchScale}`
    : 'Select a commit to compare this model’s OpenIVM Batch 1, Batch 2 and Batch 3 execution time.';
  return <section className={model ? 'overview-model-history' : embedded ? 'overview-matrix overview-matrix-embedded' : 'panel overview-matrix'} aria-labelledby={`${id}-title`}>
    <div className="overview-matrix-tools">
      <div>{embedded ? <span id={`${id}-title`} className="overview-sr">{title}</span> : <Heading id={`${id}-title`}>{title}</Heading>}
        <p id={`${id}-baseline`} className="overview-note">{baseline}</p></div>
      <fieldset className="overview-mode">
        <legend className="overview-sr">{model ? 'Model heatmap value and color' : 'Heatmap value and color'}</legend>
        {[false, true].map(mode => <label key={String(mode)}>
          <input type="radio" name={`${id}-mode`} checked={percent === mode} onChange={() => setPercent(mode)} />
          <span>{mode ? '% vs median' : 'Duration (s)'}</span>
        </label>)}
      </fieldset>
    </div>
    <div className={showBatches ? 'overview-matrix-with-batches' : undefined}>
    <div className="overview-matrix-scroll" role="region" aria-label={`${title}, horizontally scrollable`} tabIndex={0} ref={rail}>
      <table className="overview-matrix-grid" aria-labelledby={`${id}-title`} aria-describedby={`${id}-baseline ${id}-legend`}>
        <thead><tr><th scope="col" ref={pinnedColumn}>Batch <small>Commit time (UTC)</small></th>
          {commits.map(commit => {
            const active = commit.id === selected;
            const run = runLinks?.get(commit.id);
            const machine = run && (run.host === 'unknown' ? run.runner : run.host);
            const number = machinesByRun.get(commit.id)?.number;
            const identity = `${number ? `Machine ${number}: ` : ''}${machine}`;
            return <th scope="col" key={commit.id} ref={active ? activeColumn : undefined} className={active ? 'is-selected' : undefined}>
              <CommitHeader commit={commit} selected={active} onClick={() => select(commit.id)} />
              {run && <RunParity status={run.parity} compact />}
              {run && <a className="transparency-run-link" href={run.href} title={identity} aria-label={`Run details · ${identity}`}>
                Run details
              </a>}
            </th>;
          })}
        </tr></thead>
        <tbody>{rows.map(({ phase, reference, cells, positions, segments }) => <tr key={phase}>
          <th scope="row"><span className="overview-phase-label">
            <span className={`overview-engine ${phase === 'spark' ? 'overview-engine-spark' : 'overview-engine-ivm'}`} aria-hidden="true">
              <img src={`/icons/${family === 'spark' ? 'apachespark' : 'duckdb'}.svg`} alt="" width="13" height="13" />{phase !== 'spark' && <span>+</span>}
            </span>
            <span>{phaseLabels[phase]}<small>Median: {reference === undefined ? 'Not measured' : timing(reference)}</small></span>
          </span></th>
          {cells.map((cell, index) => {
            const commit = commits[index];
            const active = commit.id === selected;
            const value = score(cell);
            const y = positions[index];
            const machine = machinesByRun.get(commit.id);
            const label = `${phaseLabels[phase]} · ${commit.sha.slice(0, 7)}${machine ? ` · Machine ${machine.number}` : ''} · ${cell.seconds === undefined ? (state?.(commit.id, phase) ?? 'Missing') : timing(cell.seconds)} · ${cell.percent === undefined ? '% not comparable' : `${signed(cell.percent, '%')} vs median`} · ${cell.change === undefined ? 'seconds difference not comparable' : `${signed(cell.change, ' s')} vs median`}`;
            return <td key={commit.id} className={active ? 'is-selected' : undefined}>
              <TimingCellButton change={value} extent={extent} selected={active} details={label} failed={state?.(commit.id, phase) === 'failed'}
                aria-pressed={selected === undefined ? undefined : active} onClick={() => select(commit.id)}>
                {machine && <MachineBadge {...machine} decorative />}
                {cell.seconds === undefined ? state?.(commit.id, phase) ?? 'Missing' : percent ? signed(cell.percent, '%') : timing(cell.seconds)}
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
    </div>
    {showBatches && <figure className="overview-selected-batches" role="img" aria-label={batchDescription}>
      <figcaption><strong>OpenIVM</strong><code>{selectedCommit?.sha.slice(0, 7) ?? '—'}</code><small>Model · seconds</small></figcaption>
      {selectedCommit ? <>
        <div className="overview-batch-bars" aria-hidden="true">
          {selectedBatches.map(batch => <div className="overview-batch-slot" key={batch.phase} title={batch.details}>
            {batch.seconds !== undefined ? <span className="overview-batch-bar"
              style={{ height: `${maximum ? batchBarHeight * batch.seconds / maximum : 0}px` }}>
              <span className="overview-batch-value">{compactSeconds(batch.seconds)}</span>
            </span> : <span className="overview-batch-empty">—</span>}
          </div>)}
        </div>
        <div className="overview-batch-axis" aria-hidden="true">{selectedBatches.map(batch => <span key={batch.phase}>{batch.label}</span>)}</div>
        <dl aria-hidden="true">{selectedBatches.map(batch => <div key={batch.phase} title={batch.details}>
          <dt>{batch.label}</dt><dd>{timing(batch.seconds)}</dd>
        </div>)}</dl>
        <small aria-hidden="true">From 0 s</small>
      </> : <p>Select a commit</p>}
    </figure>}
    </div>
    <div id={`${id}-legend`} className="overview-matrix-legend overview-note">
      {byMachine ? <span>Lines: duration by runner, shared scale per phase</span>
        : <span className="overview-trend-key">Line: duration by run, scaled per phase</span>}
      {machinesByRun.size > 0 && <span>Numbers match the Runner filter</span>}
      <span>Color: {percent ? '% difference' : 'Seconds difference'} from row median</span>
      <span className="timing-key faster">Faster{extent ? ` (${signed(-extent, unit)})` : ''}</span>
      <span className="timing-key">At median</span>
      <span className="timing-key slower">Slower{extent ? ` (${signed(extent, unit)})` : ''}</span>
      <span>— No comparable value</span>
      {percent && <span>{saturationNote}</span>}
    </div>
    {notice && <p className="overview-note">{notice}</p>}
  </section>;
}
