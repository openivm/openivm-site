# openivm.org

Source for [openivm.org](https://openivm.org), the website of OpenIVM: open-source incremental view maintenance.

Stack: [Astro](https://astro.build) (static output) · TypeScript · canvas-rendered hero · deployed on Cloudflare.

## Develop

Requires Node ≥ 22.12.

```sh
npm install
npm run dev       # http://localhost:4321
npm run build     # type-check + build to dist/
npm run preview   # serve dist/ locally
```

The benchmark at `/benchmark/` reads the public Parquet snapshot directly in the browser. The storage account
must allow the site's origin and expose its range response headers through CORS. For local live data, use
`npm run dev -- --host 127.0.0.1 --port 4175 --strictPort`, an allowed origin. The dashboard defaults to SF10;
`/benchmark/#overview?scale=100` links directly to SF100. The public sources are
`https://ivmbench.blob.core.windows.net/parquet-ivm-bench/_server.parquet` and `sf100/_server.parquet`
in the same container. `VITE_PARQUET_URL` changes the SF10 source;
the `?data=` query parameter overrides the selected scale for an individual view. SF100 covers Spark and
DuckDB with and without OpenIVM, plus Feldera. The SF100 banner explains that expanding coverage
requires further work. Missing results are not failures, and failed and unrun batches do not affect timings.

The **Benchmark** headline opens one page and one client island. Its first rail switches **Engines: All | OpenIVM**;
the second rail shows that view's tabs. **Data** sits at the top right and supplies both views, including local files
(never uploaded) and remote `?data=` overrides. Switching views preserves scale without reloading the page.
**Export to PNG**, immediately right of Data on every benchmark page, downloads the active view with its
site header, filters, charts and current table/heatmap scroll positions. OpenIVM exports append the current
run's complete metadata as a readable footer, even when the live dock is collapsed; the live dock stays unchanged. Hidden views,
the site footer and export controls are omitted; clipped history is not expanded. Capture runs entirely
in the browser, embeds fonts/icons and the heatmap canvas, and reports asset or rendering failures instead
of downloading an incomplete image. The filename identifies the view and scale.
**What this means**, next to the official Apache Parquet mark, opens a keyboard-accessible explanation
of the standard TPC-DI experiment. Add `explain=1` to any benchmark hash query to link the modal directly,
for example `/benchmark/#all/overview?explain=1`. Its native inline SVG in
`src/benchmark/benchmark-explainer.tsx` uses the site's how-it-works diagram vocabulary, with Spark/DuckDB
baseline and OpenIVM paths plus Feldera, DBSP.NET, RisingWave and Materialize Emulator. The wider diagram
scrolls horizontally on narrow screens rather than shrinking its labels. Source links pin the documented
experiment, differing timer boundaries, validation flags and run metadata to the inspected ivm-bench revision;
published engine coverage varies by scale.

- **All Engines** (`/benchmark/#all/overview`) retains the production Overview, Engines and Commits pages.
  The three batch charts retain their original scaling and interactions. The full-width heatmap has one
  column per plotted commit, including multiple commits on the same UTC day, aligned to the same plot
  coordinates. It retains the combined refresh batches (Batches 2+3, or Batch 2 alone when no run in scope planned Batch 3) by default; select an individual batch to inspect its matching trend.
  Row trends show the corresponding duration; color compares with the prior ten comparable commits
  (at least three successful observations). Active signals, Heuristics and Signals are removed.
  Opaque, bold cell labels show rounded signed percentages without the `%` suffix; they hide when the
  aligned columns are too narrow, leaving the color, tooltip and accessible label intact.
  Label saturation follows the cell magnitude scale: green is faster, red slower, and gray rounds to zero.
  Cell fills retain their existing neutral band within ±6%; label chips remain fully opaque.
  `Ctrl+K` focuses engine/commit search. Legacy candidate/reference parameters are ignored.
- **OpenIVM Engines** (`/benchmark/#openivm/overview`) adapts the actual
  [dbt Insights telemetry UI](https://ivmbench.z9.web.core.windows.net/) to Preact, preserving its Overview,
  batch/commit matrix, shared-zero matchup, vertical dot distribution, model rows and mini histories,
  query heatmap, query detail, and resizable metadata dock. Background surfaces use the OpenIVM purple
  theme; timing/status colors retain their meanings. Spark and DuckDB each have a fixed with/without
  OpenIVM comparison, with no arbitrary candidate/reference selectors. SF10, latest commit and Batch 2
  are the defaults. The source UI is pinned to `mdrakiburrahman/dbt-insights` revision
  `fd097e768564cd9c0f982f127c7728c1c2b21bb7`; adapted files are under `src/benchmark/openivm/`.
  Both views use Inter and matching content gutters. The benchmark stays dark/purple regardless of old saved theme preferences.
  The metadata dock fades between views, reserves bottom space, and retains its height and collapsed state.
  The selected model's full-width history matrix compares the OpenIVM batches in scope (Batches 1, 2 and, when planned, 3) with the matching
  baseline Spark or DuckDB Batch 2. Every measured cell has a thin horizontal duration bar beneath its
  number, using one zero-based raw-seconds scale across all four rows and displayed commits.
  Bars retain that seconds scale in percent mode; cell heat colors still compare against the row median.
  Values are recorded model `execution_time_s`, not engine-batch wall times. Zero has zero width;
  missing, failed or ambiguous samples have no bar and retain their state in the cell and tooltip.
  Faint dotted guides join adjacent valid bar tips within each commit, breaking at unavailable samples.
  Hovering or keyboard-focusing a cell emphasizes that commit's bars and guide without changing their geometry.
  The top engine-batch matrix uses the same bars and guides across its original three rows, but its own
  separate scale measures recorded batch wall times. Date/time headers are unchanged.

OpenIVM Engines uses `sf=100` in its hash for SF100, `family=duckdb` for DuckDB, and
`window=10|30|90|all` for the visible history. Runner, project, search and selected commit are also
URL-backed. For example:
`/benchmark/#openivm/query/tpc-di%2Fstandard%2Fsf10/model.tpcdi.fact_trade?family=duckdb&sf=10`.
Legacy `#overview`, `#engines`, `#commits` and `/benchmark/openivm/` links map to the corresponding shared-shell route.
Query heatmap colors compare against the previous commit, the previous eight successful observations,
or the same model/commit/Batch 2 in the engine without OpenIVM. Arrow keys and Enter operate dots and
heatmap cells; the metadata separator supports arrow-key resizing and Home/End. Both views retain
the pinned-ETag Parquet reader and `?data=` overrides.

Pairs use exact `model_id`, not display names, within one source/workload/scale/commit/batch. Duplicate
identities are ambiguous; missing, failed, skipped, not-run and zero-reference states remain distinct.
Recorded model execution flags are shown without inferring incremental execution from engine names.
All-runner history is labeled and is not a hardware-controlled comparison.

Expand **Run metadata** for recorded runner, workflow attempt, timestamps and batch insert
percentage; **Data** retains the source chooser, pinned ETag and range-request inspection. Unpublished hardware, software versions,
SQL, compile timing, input footprint and parity evidence stay explicitly unavailable. Rows affected are not
input rows, and observed container memory is not host RAM. Model layer/resource type is not dbt
materialization. The reference's model-phase timings are mapped to real engine-batch wall times and
labeled accordingly; its separate workloads, VM specs, parity, SQL and input measurements are never
substituted into the OpenIVM dataset. Query modes use recorded flags only. Model time is not batch wall time.

For ordinary CI snapshots, runtime facts come from `engine_runtime_json` for the named engine.
The OpenIVM dock and PNG footer follow the selected family's OpenIVM engine; **All > Engines**
shows the engine selected there, including vanilla baselines. Versions, configuration, artifact hashes
and validation never fall back to another engine. Shared runner/hardware facts remain run-level.
A legacy `{engineId: version}` map is used only when that engine has no runtime entry; missing
fields inside a runtime entry remain unavailable. Paired files retain their authoritative flat runtime fields.

Run `npm run fixture` to generate ignored synthetic datasets in `.benchmark-fixtures/`, then visit
`/benchmark/?data=/data/_server.parquet` to preview a richer history. The development server also serves
`one-commit.parquet`, `incompatible.parquet`, and `sf100-failures.parquet` with the strong ETags required by the reader. The development
server also serves producer-supplied `paired.parquet` and `paired-same-sha.parquet` when present in `.benchmark-fixtures`.
Fixtures are not part of the static build or preview server. `npm test`
regenerates these fixtures before running the dashboard tests. They are for local development only.

### Paired Spark PR comparisons

The additive 1.1 contract also accepts `ivmbench.kind=paired-comparison`: exactly two measured Spark OpenIVM
executions, main then PR, in one Parquet file. Open these files directly, without uploading them to the website:

```text
https://openivm.org/benchmark/?data=<URL-encoded public Parquet URL>#openivm/overview?sf=100&role=main
https://openivm.org/benchmark/?data=<URL-encoded public Parquet URL>#openivm/overview?sf=100&role=pr
```

`?data=` is in the document query; `role` and `sf` are in the hash query. Navigation, Data, reload and
copyable links retain that context. A paired file automatically uses the OpenIVM view; it never creates
vanilla-Spark rows. Both main and PR remain visible, including when their tested SHAs are identical.
All run-owned sections use `execution_id` when present, with SHA fallback only for legacy NULL identities.
Legacy SHA links resolve only when unambiguous. Per-model matches use exact `model_id` and batch.

The paired matrices, mini histories and query heatmap compare against **main**, not a history median.
E2E is the sum of successful engine batches in the run's batch plan, not workflow elapsed time or summed
model time. Comparisons are factual: every nonzero difference is shown as faster (lower time) or slower (higher
time) with its signed seconds and percentage of main; identical times are marked unchanged. No threshold, margin or significance
test is applied, and nothing gates CI. Failed/missing observations and zero-reference percentages remain explicit.

#### Batch plans

Batch 1 is the full load and Batch 2 the first incremental batch; Batch 3 is optional. A producer records the
requested batches as `"batches": [1, 2]` or `[1, 2, 3]` in the run row's `engine_config_json`, and
`batch_insert_pct_json` lists only the executed batches. A file without the key is read as `[1, 2, 3]`.
A batch excluded by a recorded request reads **skipped by request**; a requested batch without rows stays
missing and makes E2E unavailable rather than a shortened success. When every run in view omits Batch 3,
the site reads as a two-batch benchmark with no Batch 3 rows. When two compared runs have different plans,
the total covers only the shared batches and is labelled **Shared-scope total**.

#### Diffing two runs

`#openivm/diff` superimposes two runs: each query's run A and run B durations sit in one dotted capsule
with an arrow from A to B, per batch, alongside E2E and batch totals, a sortable query table and a
provenance diff that highlights only the differing facts. The page title names the two commits as
`<A short SHA> → <B short SHA>`, taken from each run's recorded `commit_sha`. Click a run to make it A; Shift+click makes it B.
A paired file opens with main as A and PR as B. Repeat `?data=` to union several Parquet files; each
file's runs are tagged `f1`, `f2`, ... so identical commits stay distinct:

```text
https://openivm.org/benchmark/?data=<URL-encoded file 1>&data=<URL-encoded file 2>#openivm/diff?sf=100&a=f1:execution:<id>&b=f2:execution:<id>
```

The hash also keeps `pin` (selected query), `only` (faster/slower/unchanged/unpaired), `order` (`change` or
`name`) and `scale=linear`, so a link reproduces the exact view.

Run metadata shows recorded job/runner identity, host capacity, configured limits, runtime versions,
native source pins, input/config hashes, artifacts and execution protocol. Native commit links use
`source_pin_repos_json`; an unrecorded repository is not guessed. `validation_status=not_run` means
**parity validation not run**. Optional missing metadata stays unavailable. The recorded renderer pin
is informational: an older file remains valid on a newer website.

#### Main history on paired Spark diffs

To include retained main executions, add `&history=<64 lowercase hex SHA-256 of the exact history bytes>`
**before** `#openivm/diff` in the single-source link below. With main as A and PR as B, the site reads
`https://ivmbench.blob.core.windows.net/parquet-openivm-spark/<pr_sha>.<run>.<attempt>.history.json`
next to `<pr_sha>.parquet`. There is no configurable history URL, listing or authentication. The site checks
the digest, `openivm.spark-main-history/1` schema, comparison ID, tested SHAs and SHA-256 of the ETag-pinned
Parquet. Missing or mismatched history shows an error, not a verdict. Choosing another source clears the
opt-in. Without it, no history is fetched. The paired file still has exactly two executions.

Both layouts chart successful Spark OpenIVM Batch 1 and Batch 2 seconds separately, by UTC measurement
start, between totals and query movements. Expand **Measurement times, commits and durations** for every
sample. At five or more comparable prior main executions, dotted lines show Spark's per-batch mean ± two
sample standard deviations (lower bound floored at zero). The site verifies these bounds against the
supplied sample durations before displaying them. The current main and PR are separate markers,
not part of the baseline. Times strictly above the upper bound are flagged, times strictly below the lower
bound are marked fast, and equality is within bounds. These are observations, not evidence of cause or a CI gate.

#### Pinned CI rendering

The site owns the reusable renderer; callers must pin a clean site checkout, install Node 22+ dependencies
and Chromium, build it, then serve that exact build at an allowed CORS origin:

```sh
npm ci
npx playwright install --with-deps chromium
npm run build
npm run preview -- --host 127.0.0.1 --port 4175 --strictPort
```

In another process, invoke once for each role, with the corresponding execution ID and tested Spark SHA.
Keep output files outside the checkout:

```sh
node tools/render-benchmark.mjs \
  --url 'http://127.0.0.1:4175/benchmark/?data=<encoded-public-parquet>#openivm/overview?sf=100&role=main' \
  --expected-role main \
  --expected-execution-id '<workflow-run>.<attempt>.main' \
  --expected-sha '<full-tested-Spark-main-SHA>' \
  --expected-parquet-sha256 '<64-hex-SHA256-without-prefix>' \
  --output /tmp/benchmark-main.png \
  --receipt /tmp/benchmark-main.json
```

The renderer hashes the public Parquet, verifies its strong ETag against browser range reads, waits for
the selected role/execution/SHA, and clicks the genuine **Export to PNG** button. It validates the actual
download, selected state and serving build before writing output. `.benchmark-shell` exposes
`data-benchmark-status=ready`, `data-benchmark-role`, `data-benchmark-execution-id`, `data-benchmark-sha`,
`data-benchmark-comparison-id`, `data-benchmark-etag` and `data-benchmark-renderer-sha`.
The receipt contains `role`, `execution_id`, `sha`, `comparison_id`, `parquet_etag`, `parquet_sha256`,
`png_sha256`, `width`, `height` and the actual `renderer_commit_sha`. A stale build, wrong role, changed
source, failed asset or malformed download fails rendering rather than publishing a success-shaped image.
Only CI rendering requires the actual build to equal the pinned checkout; ordinary viewing does not.

For one native main-to-PR diff image, use the same pinned build and Export button:

```sh
node tools/render-benchmark.mjs --view diff --layout compact \
  --url 'http://127.0.0.1:4175/benchmark/?data=<encoded-public-parquet>#openivm/diff?a=execution%3A<main-execution-id>&b=execution%3A<pr-execution-id>&sf=100&layout=compact' \
  --expected-main-execution-id '<main-execution-id>' --expected-main-sha '<full-main-SHA>' \
  --expected-pr-execution-id '<pr-execution-id>' --expected-pr-sha '<full-pr-SHA>' \
  --expected-parquet-sha256 '<64-hex-SHA256-without-prefix>' \
  --output /tmp/diff.png --receipt /tmp/diff.json
```

Diff export requires one paired Parquet with A explicitly selecting main and B selecting PR. Both selected
roles, execution IDs and SHAs, the exact route, source, ETag and renderer revision are checked before and
after download. `--layout compact` requires `layout=compact` in the URL: the native **Compact diff** link
selects that same view, with revision cards, E2E and batch bars, ending after all recorded movement panels.
It omits selection controls, the query table and provenance. The native Export button captures exactly
that page, not a downstream crop. Omit the layout flag and URL parameter for the existing full-page diff.
It never substitutes role images or custom artwork. The shell exposes `data-benchmark-view`, `data-benchmark-layout` and
`data-benchmark-a-role`, `-a-execution-id`, `-a-sha` (likewise `b`) from the selected rows.

For a history link also pass `--expected-history-sha256 <same-lowercase-digest>`. The flag and document
query must appear together. The renderer checks `data-benchmark-history-sha256` on the ready shell before
and after native export. Only these requests add `history_sha256` to the diff receipt.

The base diff receipt has `view: "diff"`, `layout: "compact" | "full"`, `main_execution_id`, `main_sha`, `pr_execution_id`, `pr_sha`,
`comparison_id`, `parquet_etag`, `parquet_sha256`, `png_sha256`, `width`, `height`, `renderer_commit_sha`.
`comparison_id` is the run rows' shared recorded `comparison_id`, also required to match the Parquet
`ivmbench.comparison_id` metadata when present. It is not derived from SHAs or invented by the renderer.
The loader validates distinct main/PR executions, execution order, matching workload, scale, repository,
input/config hashes and validation settings before exposing it. Overview remains the default mode and its
receipt fields are unchanged. Do not mix Overview identity flags with diff flags.

## Layout

```
src/
  layouts/Base.astro        html shell, meta, fonts
  pages/index.astro         landing page
  pages/how-it-works.astro  model, architecture, generated SQL, delta rules
  pages/quickstart.astro    build + examples + reference
  pages/404.astro
  components/Hero.astro     hero copy + animated query-plan canvas
  components/DeltaDemo.astro  interactive insert/delete/refresh toy
  components/*Diagram.astro inline SVG diagrams
  scripts/hero-plan.ts      the hero animation (burn_by_agent query plan)
  styles/global.css         design tokens and base styles
wrangler.jsonc              Cloudflare Workers static-assets config
```

## Deploy (Cloudflare)

The site is a Cloudflare Worker serving static assets (`wrangler.jsonc`), bound to `openivm.org` and
`www.openivm.org` as custom domains.

**Every push to `main` deploys automatically** through GitHub Actions (`.github/workflows/ci.yml`): the workflow
builds, type-checks and tests the site, then publishes it with Wrangler. Pull request events never deploy.
To redeploy `main`, run the workflow manually from the **Actions** tab. To deploy a trusted first-party branch
before merging, select that branch in the manual run and explicitly enable **Deploy this manually selected branch
to production**. The production environment's protections still apply. The selected branch's build is deployed
to the live domains, not a preview URL; manually redeploy `main` to roll back to its current revision.

Contributors only need write access to this repository. The workflow authenticates with two repository secrets:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A Cloudflare API token created from the **Edit Cloudflare Workers** template, scoped to this account and the `openivm.org` zone |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account ID |

Deploying by hand from a laptop still works for the account owner:

```sh
npx wrangler login   # once
npm run deploy       # build + wrangler deploy
```

## Brand

The logo is a delta drawn as a refresh loop: only the last stretch (pink) is redrawn, like an incremental refresh.
SVGs live in [`brand/`](brand/). They are not part of the website.

| File | Use |
| --- | --- |
| `openivm-logo.svg` | Mark and wordmark, for dark backgrounds |
| `openivm-logo-light.svg` | Mark and wordmark, for light backgrounds |
| `openivm-mark.svg` | Mark only, for dark backgrounds |
| `openivm-mark-light.svg` | Mark only, for light backgrounds |
| `openivm-icon.svg` | App icon / avatar on its own dark tile |

The wordmark is Inter (600 for "Open", 800 for "IVM"), converted to outlines so it renders without the font.

## Roadmap

- Spark best-practice guides
- Docs / blog section
