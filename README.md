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
`/benchmark/#overview?scale=100` links directly to SF100. `VITE_PARQUET_URL` changes the SF10 source;
the `?data=` query parameter overrides the selected scale for an individual view. SF100 covers Spark and
DuckDB with and without OpenIVM, plus Feldera. The SF100 banner explains that expanding coverage
requires further work. Missing results are not failures, and failed and unrun batches do not affect timings.

**Overview** defaults to the latest published commit, Batch 2, and Spark versus Spark OpenIVM. Use the
DuckDB preset or select any observed candidate and an explicit reference. The batch-by-commit matrix,
wall-time matchup, query dot distribution and query table share one scope. Negative differences mean the
candidate took less time. Batch wall time is not summed model time.

**Query explorer** (`#queries`) adds query-by-commit heatmaps for absolute duration, same-commit reference,
previous observed comparable commit, or the median of successful observations in the prior ten comparable
commits within the visible window. Failed previous baselines are not replaced by older successes. Filters
for runner, workload, layer, resource type, search and sort, plus selected commit/batch/model and engines,
live in the hash and survive navigation. `Ctrl+K` focuses query search; dots and cells are keyboard buttons.
For example, `#queries?candidate=duckdb-openivm&reference=duckdb&batch=2&model=model.tpcdi.fact_trade`.
Changing candidate manually clears the reference so arbitrary engines never get an inferred baseline.

Pairs use exact `model_id`, not display names, within one source/workload/scale/commit/batch. Duplicate
identities are ambiguous; missing, failed, skipped, not-run and zero-reference states remain distinct.
Recorded model execution flags are shown without inferring incremental execution from engine names.
All-runner history is labeled and is not a hardware-controlled comparison.

Expand **Reproducibility & run evidence** for recorded runner, workflow attempt, timestamps, batch insert
percentage, source and pinned ETag, plus contextual resource usage. Unpublished hardware, software versions,
SQL, compile timing, input footprint and parity evidence stay explicitly unavailable. Rows affected are not
input rows, and observed container memory is not host RAM. **Data & diagnostics** retains the source chooser
and existing `#engines`, `#commits`, `#heuristics`, `#signals` and `#data` links.

Run `npm run fixture` to generate ignored synthetic datasets in `.benchmark-fixtures/`, then visit
`/benchmark/?data=/data/_server.parquet` to preview a richer history. The development server also serves
`one-commit.parquet`, `incompatible.parquet`, and `sf100-failures.parquet` with the strong ETags required by the reader. `npm test`
regenerates these fixtures before running the dashboard tests. They are for local development only.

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
