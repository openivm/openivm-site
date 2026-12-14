import type { Run } from './data.ts';
import { runIdentity } from './data.ts';
import { batchLabel, date, engineInfo, median, seconds, signed } from './metrics.ts';
import type { batchHistory } from './metrics.ts';
import { EngineIcon } from './engine-icon.tsx';

export const plotEdges = { left: 60, right: 60 };
export const commitX = (width: number, count: number, index: number) =>
  plotEdges.left + Math.max(1, width - plotEdges.left - plotEdges.right) * (count === 1 ? .5 : index / Math.max(1, count - 1));

// Commits that skipped the batch by request have no comparable value and stay out of the trailing baseline.
function heatHistory(domain: Run[], durations: (number | undefined)[], skipped: (number | undefined)[]) {
  return durations.map((value, index) => {
    const prior = durations.slice(0, index).filter((_, i) => skipped[i] === undefined
      && domain[i].workload === domain[index].workload && domain[i].scale_factor === domain[index].scale_factor)
      .slice(-10).filter((v): v is number => v !== undefined);
    const baseline = prior.length >= 3 ? median(prior) : undefined;
    return { value, delta: value !== undefined && baseline !== undefined && baseline > 0 ? 100 * (value - baseline) / baseline : undefined };
  });
}

export function AlignedHeatmap({ history, width, batch, combined, setCombined, selected, select, ticks }: {
  history: ReturnType<typeof batchHistory>; width: number; batch: number; combined: boolean; setCombined: (value: boolean) => void;
  selected?: string | null; select: (sha: string, batch: number) => void; ticks: number[];
}) {
  const { domain, engines, charts, refresh } = history;
  const merged = combined && refresh.length > 1;
  const chart = (n: number) => charts.find(c => c.batch === n);
  const plotWidth = width - plotEdges.left - plotEdges.right;
  const columnWidth = plotWidth / domain.length;
  const spacing = domain.length === 1 ? 60 : plotWidth / (domain.length - 1);
  const position = (i: number) => ({ left: `${commitX(width, domain.length, i) - plotEdges.left}px` });
  const edgeClip = (i: number) => domain.length === 1 ? undefined : i === 0 ? 'inset(0 0 0 50%)' : i === domain.length - 1 ? 'inset(0 50% 0 0)' : undefined;
  const skipped = domain.map((_, i) => merged ? refresh.find(n => chart(n)?.skipped[i]) : chart(batch)?.skipped[i] ? batch : undefined);
  const rows = engines.map(engine => {
    const source = chart(batch)?.series.find(s => s.engine === engine);
    const parts = refresh.map(n => chart(n)?.series.find(s => s.engine === engine));
    const values = merged ? domain.map((_, i) => {
      const durations = parts.map(part => part?.durations[i]);
      return durations.every((v): v is number => v !== undefined) ? durations.reduce((a, b) => a + b) : undefined;
    }) : source?.durations ?? [];
    const failures = merged ? domain.map((_, i) => parts.map(part => part?.failures[i]).find(f => f !== undefined)) : source?.failures ?? [];
    return { engine, values, failures, cells: heatHistory(domain, values, skipped) };
  });
  return <section class="panel aligned-heatmap">
    <div class="panel-head"><div class="panel-title"><h2>{merged ? batchLabel(refresh) : `Batch ${batch}`} by commit</h2><span class="muted">{merged ? 'Combined refresh wall time' : 'Batch wall time'} · % vs trailing median</span></div>
      <div class="segments small" aria-label="Heatmap batch">{charts.map(({ batch: n }) => <button key={n} aria-pressed={!merged && n === batch} onClick={() => { setCombined(false); select(selected ?? runIdentity(domain.at(-1)!), n); }}>Batch {n}</button>)}{refresh.length > 1 && <button aria-pressed={merged} onClick={() => setCombined(true)}>{refresh.join(' + ')}</button>}</div>
    </div>
    <div class="aligned-heat-viewport">
      <table class="heat aligned-heat-table" aria-label="Commit-aligned batch timing heatmap"
        style={{ width: `${plotWidth}px`, marginLeft: `${plotEdges.left}px`, '--column-width': `${columnWidth}px`, '--point-spacing': `${spacing}px` }}>
        <thead><tr>{domain.map((run, i) => <th key={runIdentity(run)} scope="col" style={position(i)} title={`${run.commit_sha} · ${date(run.committed_at)}${run.execution_id ? ` · ${run.execution_id}` : ''}`}><span class={ticks.includes(i) ? '' : 'aligned-sr'}>{run.commit_sha.slice(0, 7)}</span></th>)}</tr></thead>
        {rows.map(({ engine, values, failures, cells }) => {
          const [name, , color, dashed] = engineInfo(engine);
          const measured = values.filter((v): v is number => v !== undefined);
          const low = Math.min(...measured), high = Math.max(...measured);
          const y = (v: number) => 20 - (high === low ? .5 : (v - low) / (high - low)) * 16;
          return <tbody key={engine} data-engine={engine}>
            <tr class="aligned-label-row"><th scope="rowgroup" colSpan={domain.length}><span style={{ left: '0', color }}><EngineIcon id={engine} />{name}</span></th></tr>
            <tr>{cells.map(({ value, delta }, i) => {
              const run = domain[i], current = value === undefined ? undefined : y(value);
              const prior = values[i - 1], next = values[i + 1];
              const path = current === undefined ? '' : `${prior === undefined ? '' : `M0 ${(y(prior) + current) / 2} L50 ${current}`} ${next === undefined ? '' : `M50 ${current} L100 ${(y(next) + current) / 2}`}`;
              const skip = skipped[i];
              const tone = failures[i] ? 'failed' : delta === undefined ? 'missing' : delta >= 6 ? 'slow' : delta <= -6 ? 'fast' : 'steady';
              const status = failures[i] ? `Failed: ${failures[i]}` : skip !== undefined && value === undefined ? `B${skip} skipped by request` : value === undefined ? 'Missing measurement' : `${seconds(value)} s`;
              const detail = `${name} · ${merged ? `${batchLabel(refresh)} combined` : `Batch ${batch}`} · ${run.commit_sha.slice(0, 7)} · ${date(run.committed_at)} · ${status} · ${delta === undefined ? 'No comparable baseline' : `${signed(delta)} vs prior 10 comparable commits`}`;
              const edge = domain.length > 1 && (i === 0 || i === domain.length - 1);
              const available = Math.min(60, spacing - 2) / (edge ? 2 : 1);
              const fits = (text: string) => available >= Math.max(20, text.length * 7.2 + 4);
              const label = failures[i] ? '×' : skip !== undefined && value === undefined ? fits('skip') ? 'skip' : '–' : delta === undefined ? '·' : signed(delta).replace('%', '');
              const direction = failures[i] ? 'failed' : delta === undefined || Math.round(Math.abs(delta)) === 0 ? 'neutral' : delta < 0 ? 'fast' : 'slow';
              const showLabel = fits(label);
              return <td key={runIdentity(run)} data-commit={runIdentity(run)} data-batch={merged ? 'combined' : batch} style={position(i)}>
                <button class={`heat-cell ${tone}${selected === runIdentity(run) ? ' selected' : ''}`} title={detail} aria-label={detail} aria-pressed={selected === runIdentity(run)}
                  style={{ '--strength': `${delta === undefined ? 0 : Math.min(35, 7 + Math.abs(delta) * .55)}%`, clipPath: edgeClip(i) }}
                  onClick={() => select(runIdentity(run), batch)} onKeyDown={event => {
                    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                      event.preventDefault();
                      const cell = event.currentTarget.parentElement;
                      const target = event.key === 'ArrowLeft' ? cell?.previousElementSibling : cell?.nextElementSibling;
                      target?.querySelector('button')?.focus();
                    }
                  }}>{showLabel && <span class="heat-delta" data-direction={direction} aria-hidden="true" style={edge ? { transform: `translateX(${i === 0 ? '50%' : '-50%'})` } : undefined}>{label}</span>}</button>
                {current !== undefined && <svg class="aligned-cell-trend" style={{ clipPath: edgeClip(i) }} viewBox="0 0 100 31" preserveAspectRatio="none" aria-hidden="true">
                  <path d={path} fill="none" stroke={color} stroke-width="1.5" stroke-dasharray={dashed ? '4 2' : undefined} vector-effect="non-scaling-stroke" />
                  <line class="aligned-heat-point" data-commit={runIdentity(run)} x1="50" x2="50" y1={current} y2={current + .01} stroke={color} stroke-width="3" stroke-linecap="round" vector-effect="non-scaling-stroke" />
                </svg>}
              </td>;
            })}</tr>
          </tbody>;
        })}
      </table>
    </div>
    <div class="heat-key"><span class="fast">Faster</span><span class="steady">Near baseline</span><span class="slow">Slower</span><span>Labels: % vs prior 10 comparable commits · gray rounds to 0 · fill is neutral below 6% change</span><span>Line: duration, scaled per engine · same commit positions as the charts above</span><span>Missing / failed measurements break the line</span></div>
  </section>;
}
