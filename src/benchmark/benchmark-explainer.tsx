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
        <svg class="benchmark-diagram" viewBox="0 0 1280 430" role="img" aria-labelledby="benchmark-flow-title benchmark-flow-desc">
          <title id="benchmark-flow-title">TPC-DI batches, engine refreshes and published timings</title>
          <desc id="benchmark-flow-desc">TPC-DI generates data at SF10 or SF100; published engine coverage varies by scale. Batch 1 loads history; Batches 2 and 3 add insert-only rows. A run can request that Batch 3 be skipped; its engine config records the request, and views then show Batch 1 and Batch 2 only. The standard configuration limits each generated batch to 100%, 1% and 2% respectively, not a percentage of the historical database. Spark and DuckDB run the same logical views separately: baseline full refresh versus OpenIVM initial build and delta maintenance, with possible full-refresh fallback. Those batch timers use elapsed wall clock. Feldera measures resume to drain, excluding compilation; DBSP.NET excludes deployment. RisingWave builds native materialized views once, then appends rows and waits for FLUSH. Materialize Emulator, not production Materialize, maintains native views and times source COPY through a consistent read of the outputs. Timer boundaries differ by engine. Recorded durations feed the Batch charts; lower is better. Parquet also carries GitHub runner metadata. The All heatmap compares the refresh batches in scope (Batches 2 and 3 combined, or Batch 2 alone when no run planned Batch 3) against the previous ten comparable commits.</desc>
          <defs><marker id="benchmark-flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" class="head" /></marker></defs>
          <rect class="box input" x="10" y="185" width="142" height="66" rx="10" />
          <text class="t" x="81" y="211">TPC-DI</text><text class="s" x="81" y="233">generator</text>
          <text class="role" x="81" y="171">SF10 / SF100</text>
          <rect class="box" x="212" y="136" width="176" height="62" rx="10" />
          <text class="t" x="300" y="161">Batch 1</text><text class="s" x="300" y="182">100% · initial load</text>
          <rect class="box delta" x="212" y="238" width="176" height="62" rx="10" />
          <text class="t" x="300" y="263">Batches 2 and 3</text><text class="s" x="300" y="284">1% / 2% · insert-only</text>
          <text class="role" x="300" y="326">% of each generated batch</text>
          <text class="role" x="300" y="344">Batch 3 can be skipped by request</text>
          <rect class="engine" x="464" y="18" width="434" height="390" rx="16" />
          <g aria-label="OpenIVM-enabled engine comparisons">
          <title>OpenIVM-enabled engines: baseline and OpenIVM runs</title>
          <rect class="engine openivm-enabled" x="474" y="24" width="414" height="148" rx="12" />
          <image class="openivm-logo" href="/favicon.svg" x="850" y="32" width="28" height="28" />
          <image class="engine-logo" href="/icons/apachespark.svg" x="579" y="32" width="16" height="16" />
          <text class="eng" x="624" y="45">Spark</text>
          <image class="engine-logo" href="/icons/duckdb.svg" x="688" y="32" width="16" height="16" />
          <text class="eng" x="747" y="45">DuckDB</text>
          <text class="role" x="681" y="65">same views · separate runs</text>
          <rect class="box" x="484" y="82" width="194" height="58" rx="9" />
          <text class="t" x="581" y="105">baseline</text><text class="s" x="581" y="126">full refresh</text>
          <rect class="box delta" x="690" y="82" width="190" height="58" rx="9" />
          <text class="t" x="785" y="105">OpenIVM</text><text class="s pink" x="785" y="126">build → Δ maintenance</text>
          <text class="role" x="681" y="160">wall clock · OpenIVM may fall back</text>
          </g>
          <rect class="box" x="484" y="182" width="194" height="86" rx="9" />
          <image class="engine-logo" href="/icons/feldera.svg" x="543" y="193" width="16" height="16" />
          <text class="eng" x="594" y="206">Feldera</text>
          <text class="s" x="581" y="233">resume → drain</text><text class="role" x="581" y="252">compile excluded</text>
          <rect class="box" x="690" y="182" width="190" height="86" rx="9" />
          <image class="engine-logo" href="/icons/dotnet.svg" x="739" y="193" width="16" height="16" />
          <text class="eng" x="797" y="206">DBSP.NET</text>
          <text class="s" x="785" y="233">resume → drain</text><text class="role" x="785" y="252">deploy excluded</text>
          <rect class="box" x="484" y="290" width="194" height="96" rx="9" />
          <image class="engine-logo" href="/icons/risingwave.png" x="531" y="301" width="16" height="16" />
          <text class="eng" x="593" y="314">RisingWave</text>
          <text class="s" x="581" y="340">append → FLUSH</text><text class="role" x="581" y="361">native maintained views</text>
          <rect class="box" x="690" y="290" width="190" height="96" rx="9" />
          <image class="engine-logo" href="/icons/materialize.svg" x="731" y="301" width="16" height="16" />
          <text class="eng" x="797" y="314">Materialize</text><text class="role" x="785" y="330">Emulator · non-production</text>
          <text class="s" x="785" y="350">COPY → consistent read</text><text class="role" x="785" y="371">native maintained views</text>
          <text class="role" x="681" y="402">timers differ by engine</text>
          <rect class="box input" x="1030" y="40" width="240" height="60" rx="10" />
          <text class="t" x="1150" y="65">GitHub runner metadata</text>
          <text class="s" x="1150" y="86">runner · workflow · commit</text>
          <rect class="box" x="1030" y="185" width="102" height="66" rx="10" />
          <image class="engine-logo" href="/icons/apacheparquet.svg" x="1073" y="194" width="16" height="16" />
          <text class="t" x="1081" y="238">Parquet</text>
          <rect class="box" x="1182" y="185" width="88" height="66" rx="10" />
          <text class="t" x="1226" y="222">this page</text>
          <g class="flow">
            <path d="M152 218H171Q182 218 182 207V178Q182 167 193 167H208" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M152 218H171Q182 218 182 229V258Q182 269 193 269H208" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M388 167H414Q426 167 426 179V257Q426 269 414 269H388" />
            <path d="M426 218H460" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M898 218H1026" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M1081 100V181" marker-end="url(#benchmark-flow-arrow)" />
            <path d="M1132 218H1178" marker-end="url(#benchmark-flow-arrow)" />
          </g>
          <text class="lbl" x="964" y="195" text-anchor="middle">recorded timing</text>
          <text class="lbl" x="964" y="250" text-anchor="middle">Batch charts</text>
          <text class="lbl" x="964" y="266" text-anchor="middle">= this time</text>
          <text class="lbl pink" x="964" y="292" text-anchor="middle">lower is better</text>
          <text class="role" x="1226" y="284">All heatmap:</text>
          <text class="lbl pink" x="1226" y="303" text-anchor="middle">B2 (+B3)</text>
          <text class="role" x="1226" y="321">vs prior 10</text>
        </svg>
      </div>
      <p class="explainer-footnote">Published engine coverage varies by scale · OpenIVM validation: SF10 on / SF100 opt-in · TPC-DI-based, not TPC-certified.</p>
      <div class="explainer-sources" aria-label="Diagram sources">
        <a href={`${source}src/containers/benchmark-server/experiments/gci-sf10-local-engines.json`} target="_blank" rel="noreferrer">Experiment</a>
        <a href={`${source}src/containers/benchmark-server/services/engine_runner.py#L925-L1383`} target="_blank" rel="noreferrer">Timers and validation</a>
        <a href={`${source}tools/dashboard-ci.sh`} target="_blank" rel="noreferrer">Metadata</a>
      </div>
    </div>
  </dialog>;
}
