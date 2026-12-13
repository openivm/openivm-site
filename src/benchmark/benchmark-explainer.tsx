import { useEffect, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import './benchmark-explainer.css';

const source = 'https://github.com/openivm/ivm-bench/blob/00747ddfc3e7a366ffd80c1d7c7fdf465ea2993e/';

export function BenchmarkExplainer({ open, onDismiss, trigger }: {
  open: boolean; onDismiss: () => void; trigger: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (open && node && !node.open) node.showModal();
    else if (!open && node?.open) node.close();
  }, [open]);
  return <dialog ref={dialog} class="benchmark-explainer" aria-labelledby="benchmark-explainer-title"
    onCancel={event => { event.preventDefault(); onDismiss(); }}
    onClose={() => { trigger.current?.focus({ preventScroll: true }); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onDismiss();
    }}
    onKeyDown={event => {
      if (event.key !== 'Tab') return;
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button, a[href], summary, [tabindex="0"]')]
        .filter(item => item.offsetParent !== null && !item.hasAttribute('disabled'));
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first && last) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last && first) { event.preventDefault(); first.focus(); }
    }}>
    <header class="explainer-heading"><h2 id="benchmark-explainer-title">How the benchmark runs</h2>
      <button type="button" onClick={onDismiss} aria-label="Close explanation"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
    </header>
    <div class="explainer-body">
      <div class="explainer-diagram-scroll" tabIndex={0} aria-label="TPC-DI architecture diagram; scroll horizontally on smaller screens">
        <svg class="benchmark-diagram" viewBox="0 0 900 290" role="img" aria-labelledby="benchmark-flow-title benchmark-flow-desc">
          <title id="benchmark-flow-title">TPC-DI batches, engine refreshes and published timings</title>
          <desc id="benchmark-flow-desc">TPC-DI generates data at SF10 or SF100. Batch 1 loads history; Batches 2 and 3 add insert-only rows. The standard configuration limits each generated batch to 100%, 1% and 2% respectively, not a percentage of the historical database. Spark and DuckDB run the same logical views separately, using full refresh without OpenIVM and delta maintenance with OpenIVM, with possible full-refresh fallback. Their elapsed wall times feed the Batch charts. Parquet also carries GitHub runner metadata. The All heatmap compares Batches 2 and 3 combined against the previous ten comparable commits.</desc>
          <defs><marker id="benchmark-flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" class="head" /></marker></defs>
          <rect class="box input" x="10" y="133" width="132" height="56" rx="10" />
          <text class="t" x="76" y="155">TPC-DI</text><text class="s" x="76" y="175">generator</text>
          <text class="role" x="76" y="119">SF10 / SF100</text>
          <rect class="box" x="176" y="80" width="154" height="58" rx="10" />
          <text class="t" x="253" y="103">Batch 1</text><text class="s" x="253" y="123">100% · initial load</text>
          <rect class="box delta" x="176" y="182" width="154" height="58" rx="10" />
          <text class="t" x="253" y="205">Batches 2 and 3</text><text class="s" x="253" y="225">1% / 2% · insert-only</text>
          <text class="role" x="253" y="263">% of each generated batch</text>
          <rect class="engine" x="366" y="39" width="222" height="225" rx="16" />
          <image class="engine-logo" href="/icons/apachespark.svg" x="385" y="54" width="16" height="16" />
          <text class="eng" x="427" y="68">Spark</text>
          <image class="engine-logo" href="/icons/duckdb.svg" x="473" y="54" width="16" height="16" />
          <text class="eng" x="523" y="68">DuckDB</text>
          <text class="role" x="477" y="87">same views · separate runs</text>
          <rect class="box" x="382" y="103" width="190" height="50" rx="9" />
          <text class="t" x="477" y="125">baseline</text><text class="s" x="477" y="142">full refresh</text>
          <rect class="box delta" x="382" y="182" width="190" height="50" rx="9" />
          <text class="t" x="477" y="203">OpenIVM</text><text class="s pink" x="477" y="221">Δ maintenance</text>
          <text class="role" x="477" y="251">full refresh fallback possible</text>
          <rect class="box input" x="682" y="24" width="208" height="49" rx="10" />
          <text class="t" x="786" y="44">GitHub runner metadata</text>
          <text class="s" x="786" y="61">runner · workflow · commit</text>
          <rect class="box" x="682" y="133" width="96" height="58" rx="10" />
          <image class="engine-logo" href="/icons/apacheparquet.svg" x="722" y="141" width="16" height="16" />
          <text class="t" x="730" y="178">Parquet</text>
          <rect class="box" x="808" y="133" width="82" height="58" rx="10" />
          <text class="t" x="849" y="166">this page</text>
          <g class="flow">
            <path d="M142 161H152Q159 161 159 154V116Q159 109 166 109H172" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M142 161H152Q159 161 159 168V204Q159 211 166 211H172" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M330 109H342Q350 109 350 117V203Q350 211 342 211H330" />
            <path d="M350 160H358Q365 160 365 153V135Q365 128 372 128H378" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M350 160H358Q365 160 365 167V200Q365 207 372 207H378" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M572 128H602Q612 128 612 138V154Q612 162 620 162H678" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M572 207H602Q612 207 612 197V170Q612 162 620 162" />
            <path d="M730 73V129" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M778 162H804" marker-end="url(#benchmark-flow-arrow)" />
          </g>
          <text class="lbl" x="635" y="105" text-anchor="middle">timer: elapsed</text>
          <text class="lbl" x="635" y="119" text-anchor="middle">wall clock</text>
          <text class="lbl" x="638" y="237" text-anchor="middle">Batch charts</text>
          <text class="lbl" x="638" y="252" text-anchor="middle">= this time</text>
          <text class="lbl pink" x="638" y="275" text-anchor="middle">lower is better</text>
          <text class="role" x="849" y="218">heatmap:</text>
          <text class="lbl pink" x="849" y="234" text-anchor="middle">B2+B3</text>
          <text class="role" x="849" y="250">vs prior 10</text>
        </svg>
      </div>
      <p class="explainer-footnote">OpenIVM validation: SF10 on · SF100 opt-in · TPC-DI-based, not TPC-certified.</p>
      <div class="explainer-sources" aria-label="Diagram sources">
        <a href={`${source}src/containers/benchmark-server/experiments/gci-sf10-local-engines.json`} target="_blank" rel="noreferrer">Experiment</a>
        <a href={`${source}src/containers/benchmark-server/services/engine_runner.py#L925-L1040`} target="_blank" rel="noreferrer">Timers and validation</a>
        <a href={`${source}tools/dashboard-ci.sh`} target="_blank" rel="noreferrer">Metadata</a>
      </div>
    </div>
  </dialog>;
}
