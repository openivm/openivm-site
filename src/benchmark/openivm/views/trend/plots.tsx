import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { commitLabel, date, observed, shortSha, time } from '../../heatmap/metrics';
import type { ModelSample, TrendCommit } from '../../heatmap/metrics';

export interface PlotSeries {
  label: string;
  color: string;
  values: (number | undefined)[];
  dashed?: boolean;
}

const axisLeft = 73, axisTop = 16, axisBottom = 145;

export function TrendPlot({ title, description, commits, series, format = time }: {
  title: string; description: string; commits: TrendCommit[]; series: PlotSeries[];
  format?: (v: number) => string;
}) {
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(875);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const measure = () => setWidth(Math.max(260, Math.round(node.getBoundingClientRect().width) - 2));
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);
  const axisRight = width - 25;
  const visible = series.filter(item => item.values.some(observed));
  let max = 0;
  for (const item of visible) for (const value of item.values) if (observed(value)) max = Math.max(max, value);
  max ||= 1;
  const x = (i: number) => axisLeft + (axisRight - axisLeft) * (commits.length === 1 ? .5 : i / (commits.length - 1));
  const y = (value: number) => axisBottom - (axisBottom - axisTop) * value / max;
  const tickCount = Math.min(7, commits.length, Math.max(2, Math.floor(width / 105)));
  const ticks = Array.from({ length: tickCount }, (_, i) => Math.round(i * (commits.length - 1) / Math.max(1, tickCount - 1)));
  return <section ref={panel} className="trend-panel" aria-labelledby={id}>
    <header className="trend-head"><div><h2 id={id}>{title}</h2><p>{description}</p></div></header>
    {!visible.length ? <p className="trend-empty">Data not available yet.</p> : <>
      <div className="trend-chart-key">{visible.map(item => <span key={item.label}><i style={{ color: item.color, borderTopStyle: item.dashed ? 'dashed' : 'solid' }} />{item.label}</span>)}
        {commits.some(commit => commit.source === 'local') && <span>◇ Local run</span>}
      </div>
      <svg className="trend-chart-svg" viewBox={`0 0 ${width} 178`} role="img" aria-label={`${title} by commit. Outlined diamonds denote local runs.`}>
        {[0, 1, 2, 3, 4].map(tick => {
          const value = max * tick / 4;
          return <g key={tick}><line x1={axisLeft} x2={axisRight} y1={y(value)} y2={y(value)} stroke="#d7e1eb" />
            <text x={axisLeft - 7} y={y(value) + 3} text-anchor="end">{format(value)}</text></g>;
        })}
        {ticks.map(i => <text key={i} x={x(i)} y={axisBottom + 18} text-anchor="middle">{commits[i].label ?? date(commits[i])}</text>)}
        {visible.map(item => {
          let inPath = false;
          const path = item.values.map((value, i) => {
            if (commits[i].source === 'local') return '';
            if (!observed(value)) { inPath = false; return ''; }
            const command = inPath ? 'L' : 'M';
            inPath = true;
            return `${command}${x(i)},${y(value)}`;
          }).join(' ');
          return <g key={item.label}>
            <path d={path} fill="none" stroke={item.color} stroke-width="2" stroke-dasharray={item.dashed ? '5 3' : undefined} />
            {item.values.map((value, i) => {
              if (!observed(value)) return null;
              const local = commits[i].source === 'local';
              return <g key={commits[i].id}><title>{`${item.label} · ${commitLabel(commits[i])} · ${format(value)}`}</title>
                {local ? <rect x={x(i) - 4.5} y={y(value) - 4.5} width="9" height="9" fill="white" stroke={item.color} stroke-width="2" transform={`rotate(45 ${x(i)} ${y(value)})`} />
                  : <circle cx={x(i)} cy={y(value)} r={commits.length > 35 ? 2 : 3.2} fill={item.color} />}
              </g>;
            })}
          </g>;
        })}
      </svg>
    </>}
  </section>;
}

const modeStyle = {
  incremental: ['Incremental', '#28897e'],
  full: ['Full refresh', '#446fb2'],
  noop: ['No-op', '#919fb2'],
  policyNoop: ['Full-refresh policy · no-op', '#6b7b99'],
  fallback: ['Full fallback', '#dc8c30'],
  notIncremental: ['Not incremental (recorded)', '#919fb2'],
  other: ['Unknown / other', '#a886bd'],
} as const;

type Mode = keyof typeof modeStyle;
function classify(mode: string): Mode {
  if (mode === 'not_incremental') return 'notIncremental';
  if (mode === 'policy_full_noop') return 'policyNoop';
  if (mode === 'incremental') return 'incremental';
  if (mode === 'no_changes' || mode === 'no_op' || mode === 'noop') return 'noop';
  if (mode.includes('fallback')) return 'fallback';
  if (mode === 'policy_full' || mode === 'initial/full' || mode === 'full_refresh' || mode === 'full') return 'full';
  return 'other';
}

export function actualMode(sample: ModelSample | undefined) {
  return sample?.mode ? modeStyle[classify(sample.mode)][0] : '—';
}

export function ModeRibbon({ commits, samples }: { commits: TrendCommit[]; samples: readonly (readonly (ModelSample | undefined)[])[] }) {
  const id = useId();
  const counts = samples.map(points => {
    const result = new Map<Mode, number>();
    for (const point of points) {
      if (!point?.mode) continue;
      const mode = classify(point.mode);
      result.set(mode, (result.get(mode) ?? 0) + 1);
    }
    return result;
  });
  const ribbon = useRef<HTMLDivElement>(null);
  const hasModes = counts.some(group => group.size > 0);
  useLayoutEffect(() => {
    if (ribbon.current) ribbon.current.scrollLeft = ribbon.current.scrollWidth;
  }, [hasModes, commits.length]);
  return <section className="trend-panel" aria-labelledby={id}>
    <header className="trend-head"><div><h2 id={id}>Refresh modes</h2><p>Recorded OpenIVM Batch 2 modes by commit</p></div></header>
    {hasModes ? <>
      <div className="trend-mode-key">{Object.entries(modeStyle).map(([key, [label, color]]) => <span key={key}><i style={{ background: color }} />{label}</span>)}</div>
      <div ref={ribbon} className="trend-ribbon-scroll" tabIndex={0} role="region" aria-label="Scrollable refresh-mode history"><div className="trend-ribbon" role="list">{commits.map((commit, i) => {
        const segments = (Object.keys(modeStyle) as Mode[]).flatMap(mode => {
          const count = counts[i].get(mode);
          return count ? [{ mode, count }] : [];
        });
        const label = `${commitLabel(commit)} · ${segments.map(({ mode, count }) => `${count} ${modeStyle[mode][0]}`).join(', ') || 'No mode recorded'}`;
        return <div key={commit.id} role="listitem" aria-label={label} title={label} className={`trend-ribbon-cell${commit.source === 'local' ? ' is-local' : ''}`}>
          <span className="trend-ribbon-mark" aria-hidden="true">{segments.map(({ mode, count }) => <i key={mode} style={{ background: modeStyle[mode][1], flex: count }} />)}</span>
          <code aria-hidden="true">{shortSha(commit).slice(0, 4)}</code>
        </div>;
      })}</div></div>
    </> : <p className="trend-empty">No refresh modes recorded.</p>}
  </section>;
}
