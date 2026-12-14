import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'preact/compat';
import type { RunRow } from '../data/api.js';
import { MetadataGroups, RevisionSummary } from './metadata-facts';
import { MachineBadge } from '../heatmap/CommitMatrix.js';
import type { MachineBadgeData } from '../heatmap/CommitMatrix.js';
import './transparency.css';




function Icons() {
  return <span className="transparency-icon-box" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="currentColor"><path d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"/></svg>
    <svg viewBox="0 0 24 24" fill="currentColor"><path d="M10.75 6.5a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-6.5ZM6 7.25a.75.75 0 0 1 .75-.75h.5a.75.75 0 0 1 0 1.5h-.5A.75.75 0 0 1 6 7.25Zm4 9a.75.75 0 0 1 .75-.75h6.5a.75.75 0 0 1 0 1.5h-6.5Zm-3.25-.75a.75.75 0 0 0 0 1.5h.5a.75.75 0 0 0 0-1.5h-.5Z"/><path d="M3.25 2h17.5c.966 0 1.75.784 1.75 1.75v7c0 .372-.116.716-.314 1 .198.284.314.628.314 1v7a1.75 1.75 0 0 1-1.75 1.75H3.25a1.75 1.75 0 0 1-1.75-1.75v-7c0-.358.109-.707.314-1a1.741 1.741 0 0 1-.314-1v-7C1.5 2.784 2.284 2 3.25 2Zm0 10.5a.25.25 0 0 0-.25.25v7c0 .138.112.25.25.25h17.5a.25.25 0 0 0 .25-.25v-7a.25.25 0 0 0-.25-.25Zm0-1.5h17.5a.25.25 0 0 0 .25-.25v-7a.25.25 0 0 0-.25-.25H3.25a.25.25 0 0 0-.25.25v7c0 .138.112.25.25.25Z"/></svg>
  </span>;
}

const heightKey = 'openivm-engines-run-dock-height';
const collapsedKey = 'openivm-engines-run-dock-collapsed';
const minimumHeight = 224;
const step = 24;
const viewportHeight = () => document.documentElement.clientHeight;

export function RunDock({ run, machine, loading, visible = true }: { run?: RunRow; machine?: MachineBadgeData; loading: boolean; visible?: boolean }) {
  const [collapsed, setCollapsed] = useState(() => {
    const saved = localStorage.getItem(collapsedKey);
    return saved === null ? matchMedia('(max-width: 560px)').matches : saved === 'true';
  });
  const [height, setHeight] = useState(() => Number(localStorage.getItem(heightKey)) || 320);
  const [viewport, setViewport] = useState(viewportHeight);
  const drag = useRef<{ id: number; y: number; height: number } | null>(null);
  const content = useId();
  const heading = useId();
  const maximum = Math.max(1, Math.floor(viewport * .65));
  const minimum = Math.min(minimumHeight, maximum);
  const visibleHeight = Math.min(maximum, Math.max(minimum, height));
  const resize = (next: number) => setHeight(Math.min(maximum, Math.max(minimum, Math.round(next))));

  useEffect(() => {
    const update = () => setViewport(viewportHeight());
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => { localStorage.setItem(heightKey, String(height)); }, [height]);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, y: event.clientY, height: visibleHeight };
  }
  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const pointer = drag.current;
    if (pointer?.id === event.pointerId) resize(pointer.height + pointer.y - event.clientY);
  }
  function resizeByKey(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Home' && key !== 'End') return;
    event.preventDefault();
    resize({ ArrowUp: visibleHeight + step, ArrowDown: visibleHeight - step, Home: minimum, End: maximum }[key]);
  }

  const empty = loading ? 'Finding a run…' : 'No run in this view';

  return <div className={`transparency-dock-space${collapsed ? ' is-collapsed' : ''}${visible ? ' is-visible' : ''}`} inert={!visible} aria-hidden={!visible}
    style={{ '--metadata-height': `${collapsed ? 48 : visibleHeight}px` } as CSSProperties}>
    <aside className="transparency-dock" aria-labelledby={heading}>
      {!collapsed && <div role="separator" aria-label="Resize run metadata" aria-orientation="horizontal"
        aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={visibleHeight} aria-valuetext={`${visibleHeight} pixels`}
        aria-controls={content} tabIndex={0} className="transparency-dock-divider" onPointerDown={startDrag}
        onPointerMove={moveDrag} onLostPointerCapture={() => { drag.current = null; }} onKeyDown={resizeByKey} />}
      <header className="transparency-aside-head frame">
        <div className="transparency-dock-heading">
          {!collapsed && <Icons />}
          <h2 id={heading}>Run metadata</h2>
          {machine && <MachineBadge {...machine} />}
        </div>
        <div className="transparency-dock-summary" aria-live="polite">
          {run ? <RevisionSummary run={run} collapsed={collapsed} /> : <span className="transparency-dock-subject">{empty}</span>}
          {run && collapsed && <div className="transparency-export-revisions" hidden><RevisionSummary run={run} collapsed={false} /></div>}
        </div>
        <button className="overview-control transparency-dock-toggle" type="button" aria-controls={content} aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand run metadata' : 'Collapse run metadata'} onClick={() => {
            localStorage.setItem(collapsedKey, String(!collapsed));
            setCollapsed(!collapsed);
          }}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path d={collapsed ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'} />
          </svg>
        </button>
      </header>
      <div id={content} className="transparency-dock-content" hidden={collapsed}>
        {run ? <div className="transparency-dock-groups frame"><MetadataGroups run={run} /></div>
          : <p className="transparency-dock-empty frame">{loading ? 'Loading infrastructure and code metadata.' : 'Select a view with benchmark runs to see infrastructure and code metadata.'}</p>}
      </div>
    </aside>
  </div>;
}
