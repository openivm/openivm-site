#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const required = ['url', 'expected-parquet-sha256', 'output', 'receipt'];
const overviewFlags = ['expected-role', 'expected-execution-id', 'expected-sha'];
const diffFlags = ['expected-main-execution-id', 'expected-main-sha', 'expected-pr-execution-id', 'expected-pr-sha'];
const usage = `Usage: node tools/render-benchmark.mjs
Overview (default):
  --url <benchmark URL with ?data=... and #openivm/overview?sf=100&role=main|pr>
  --expected-role main|pr --expected-execution-id <execution ID>
  --expected-sha <full tested commit SHA> --expected-parquet-sha256 <artifact SHA256>
  --output <PNG path> --receipt <JSON path>

Native paired diff:
  --view diff [--layout compact] --url <benchmark URL with ?data=... and #openivm/diff?a=execution:<main ID>&b=execution:<PR ID>&sf=100[&layout=compact]>
  --expected-main-execution-id <main ID> --expected-main-sha <full main SHA>
  --expected-pr-execution-id <PR ID> --expected-pr-sha <full PR SHA>
  [--expected-history-sha256 <lowercase SHA256 matching the document's &history= digest>]
  --expected-parquet-sha256 <artifact SHA256> --output <PNG path> --receipt <JSON path>

Uses the site's real Export to PNG button. Requires Playwright Chromium:
  npx playwright install --with-deps chromium
`;
const digest = value => createHash('sha256').update(value).digest('hex');
function siteRevision() {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  if (git(['status', '--porcelain', '--untracked-files=all']))
    throw new Error('Pinned rendering requires a clean committed site checkout; keep exported artifacts outside it.');
  return git(['rev-parse', 'HEAD']);
}
function httpUrl(value, base) {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Use an HTTP(S) URL without embedded credentials.');
  return url;
}

function verifyHistoryQuery(url, view, expected) {
  const hashes = url.searchParams.getAll('history');
  if (expected === undefined && !hashes.length) return;
  if (view !== 'diff' || !expected || !/^[a-f0-9]{64}$/.test(expected) || hashes.length !== 1 || hashes[0] !== expected)
    throw new Error('A history diff requires one &history= digest matching --expected-history-sha256.');
}

export function exportRequest(values) {
  const view = values.view ?? 'overview';
  if (!['overview', 'diff'].includes(view)) throw new Error('--view must be overview or diff.');
  const layout = values.layout ?? 'full';
  if (!['full', 'compact'].includes(layout) || (view !== 'diff' && values.layout !== undefined))
    throw new Error('--layout full|compact is only supported with --view diff.');
  const flags = view === 'diff' ? diffFlags : overviewFlags;
  for (const key of [...required, ...flags]) if (!values[key]?.trim()) throw new Error(`Missing --${key}.\n${usage}`);
  for (const key of view === 'diff' ? overviewFlags : diffFlags)
    if (values[key] !== undefined) throw new Error(`--${key} cannot be used with --view ${view}.`);
  const shaFlags = view === 'diff' ? ['expected-main-sha', 'expected-pr-sha'] : ['expected-sha'];
  values = { ...values };
  for (const key of shaFlags) {
    values[key] = values[key].toLowerCase();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(values[key])) throw new Error(`--${key} must be a full Git commit SHA.`);
  }
  if (view === 'overview' && !['main', 'pr'].includes(values['expected-role'])) throw new Error('--expected-role must be main or pr.');
  if (view === 'diff' && values['expected-main-execution-id'] === values['expected-pr-execution-id'])
    throw new Error('Diff requires two distinct execution IDs.');
  const parquetSha = values['expected-parquet-sha256'].toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(parquetSha)) throw new Error('--expected-parquet-sha256 must be a SHA256 digest.');
  const url = httpUrl(values.url);
  verifyHistoryQuery(url, view, values['expected-history-sha256']);
  const route = new URLSearchParams(url.hash.split('?')[1] ?? '');
  const matches = (key, value) => route.getAll(key).length === 1 && route.get(key) === value;
  if (view === 'diff' && !(layout === 'full' && !route.has('layout')) && !matches('layout', layout))
    throw new Error('The diff URL must explicitly select the requested layout.');
  if (url.hash.split('?')[0] !== `#openivm/${view}` || (view === 'diff'
    ? !matches('a', `execution:${values['expected-main-execution-id']}`) || !matches('b', `execution:${values['expected-pr-execution-id']}`)
    : !matches('role', values['expected-role'])))
    throw new Error(`The benchmark deep link must explicitly select the expected ${view === 'diff' ? 'main A and PR B executions in the native diff' : 'OpenIVM main/PR role in Overview'}.`);
  const sources = url.searchParams.getAll('data');
  if (sources.length !== 1 || !sources[0]) throw new Error('The benchmark URL must select exactly one ?data= Parquet source.');
  const source = httpUrl(sources[0], url);
  return { view, layout, values, url, source, parquetSha };
}

export function verifyIdentity(request, state, activeHref, etag, rendererSha) {
  const { view, layout, values, url, source } = request;
  if (state.status !== 'ready') throw new Error(`Benchmark is not render-ready: ${state.status || 'no status'}`);
  if (view === 'diff') {
    if (state.view !== 'diff') throw new Error('The native diff view is not selected.');
    if (state.layout !== layout) throw new Error('The native diff layout does not match the requested export scope.');
    for (const [side, role] of [['a', 'main'], ['b', 'pr']]) {
      if (state[`${side}-role`] !== role || state[`${side}-execution-id`] !== values[`expected-${role}-execution-id`]
        || state[`${side}-sha`]?.toLowerCase() !== values[`expected-${role}-sha`])
        throw new Error(`Selected ${side.toUpperCase()} does not match the requested ${role} execution and tested SHA.`);
    }
  } else if (state.role !== values['expected-role'] || state['execution-id'] !== values['expected-execution-id']
    || state.sha?.toLowerCase() !== values['expected-sha'])
    throw new Error(`Selected run does not match the requested ${values['expected-role']} execution and tested SHA.`);
  if (!state['comparison-id']) throw new Error('Selected run has no explicit comparison identity.');
  const historySha = values['expected-history-sha256'];
  if ((state['history-sha256'] ?? undefined) !== historySha || (historySha && (
    state['a-execution-id'] !== `${state['comparison-id']}.main` || state['b-execution-id'] !== `${state['comparison-id']}.pr`)))
    throw new Error('The rendered history does not match the requested digest and comparison.');
  if (state.etag !== etag) throw new Error('Browser ranges are not pinned to the verified Parquet ETag.');
  if (state['renderer-sha'] !== rendererSha) throw new Error('The served site build does not match the pinned renderer checkout.');
  const activeUrl = httpUrl(activeHref);
  verifyHistoryQuery(activeUrl, view, historySha);
  if (activeUrl.hash !== url.hash) throw new Error('The browser changed the selected benchmark route.');
  const sources = activeUrl.searchParams.getAll('data');
  if (sources.length !== 1 || !sources[0] || httpUrl(sources[0], activeUrl).href !== source.href)
    throw new Error('The browser changed the selected Parquet source.');
}

async function main() {
  const { values } = parseArgs({
    options: { ...Object.fromEntries([...required, ...overviewFlags, ...diffFlags, 'expected-history-sha256', 'view', 'layout'].map(key => [key, { type: 'string' }])), help: { type: 'boolean' } },
    strict: true, allowPositionals: false,
  });
  if (values.help) { console.log(usage); return; }
  const request = exportRequest(values);
  const { view, layout, url, source, parquetSha } = request;
  const role = request.values['expected-role'], sha = request.values['expected-sha'];
  const output = resolve(values.output), receiptPath = resolve(values.receipt);
  if (!/\.png$/i.test(output) || !/\.json$/i.test(receiptPath))
    throw new Error('Use a .png output and a .json receipt path.');
  const rendererSha = siteRevision();

  const response = await fetch(source, { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(120_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Parquet download failed (HTTP ${response.status}).`);
  }
  const etag = response.headers.get('etag');
  if (!etag || etag.startsWith('W/')) {
    await response.body?.cancel();
    throw new Error('The public Parquet must expose a strong ETag.');
  }
  if (!response.body) throw new Error('The public Parquet response has no body.');
  const hash = createHash('sha256');
  for await (const chunk of response.body) hash.update(chunk);
  if (hash.digest('hex') !== parquetSha) throw new Error('Published Parquet bytes do not match --expected-parquet-sha256.');

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, reducedMotion: 'reduce', acceptDownloads: true,
    });
    context.setDefaultTimeout(120_000);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => { if (pageErrors.length < 20) pageErrors.push(error.message); });
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.waitForFunction(() => {
      const state = document.querySelector('.benchmark-shell')?.getAttribute('data-benchmark-status');
      return state === 'ready' || state === 'error';
    });
    const shell = page.locator('.benchmark-shell');
    async function identity() {
      const state = await shell.evaluate(node => Object.fromEntries(
        ['status', 'view', 'layout', 'role', 'execution-id', 'sha', 'a-role', 'a-execution-id', 'a-sha', 'b-role', 'b-execution-id', 'b-sha',
          'comparison-id', 'etag', 'renderer-sha', 'history-sha256'].map(key => [key, node.getAttribute(`data-benchmark-${key}`)]),
      ));
      if (state.status !== 'ready') {
        const message = await page.locator('.openivm-benchmark[data-active="true"] [role="alert"]').allTextContents();
        throw new Error(`Benchmark is not render-ready: ${message.join(' ') || state.status || 'no status'}`);
      }
      verifyIdentity(request, state, page.url(), etag, rendererSha);
      if (pageErrors.length) throw new Error(`Benchmark page error: ${pageErrors.join('; ')}`);
      return state;
    }
    const before = await identity();
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const button = page.getByRole('button', { name: 'Export to PNG', exact: true });
    const downloadPromise = page.waitForEvent('download');
    const errorPromise = page.locator('.export-error').waitFor({ state: 'visible' }).then(async () => {
      throw new Error(await page.locator('.export-error').innerText());
    });
    const [, download] = await Promise.all([button.click(), Promise.race([downloadPromise, errorPromise])]);
    const failure = await download.failure();
    if (failure) throw new Error(`Browser download failed: ${failure}`);
    const filename = download.suggestedFilename();
    const selected = view === 'diff'
      ? `-a-${request.values['expected-main-sha'].slice(0, 12)}-b-${request.values['expected-pr-sha'].slice(0, 12)}-`
      : `${role}-${sha.slice(0, 12)}`;
    if (!filename.endsWith('.png') || !filename.includes(selected))
      throw new Error('Downloaded filename does not identify the selected executions and tested commits.');
    if (view === 'diff' && filename.includes('-diff-compact-') !== (layout === 'compact'))
      throw new Error('Downloaded filename does not identify the selected diff layout.');
    await page.waitForFunction(() => {
      const button = document.querySelector('button.export-png');
      return button && !button.disabled;
    });
    if (await page.locator('.export-error').isVisible()) throw new Error(await page.locator('.export-error').innerText());
    const after = await identity();
    if (after['comparison-id'] !== before['comparison-id']) throw new Error('Comparison changed during export.');

    const path = await download.path();
    if (!path) throw new Error('Browser did not provide the actual downloaded file.');
    const png = await readFile(path);
    if (png.length < 1024 || !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      || png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR')
      throw new Error('Downloaded output is not a nonempty PNG.');
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
    if (!width || !height || width > 16384 || height > 16384 || width * height > 32_000_000)
      throw new Error('Downloaded PNG dimensions are invalid or exceed the capture limits.');
    if (siteRevision() !== rendererSha) throw new Error('The renderer checkout changed during export.');
    const receipt = {
      ...(view === 'diff' ? {
        view: 'diff', layout, main_execution_id: after['a-execution-id'], main_sha: request.values['expected-main-sha'],
        pr_execution_id: after['b-execution-id'], pr_sha: request.values['expected-pr-sha'],
        ...(after['history-sha256'] && { history_sha256: after['history-sha256'] }),
      } : { role, execution_id: after['execution-id'], sha }),
      comparison_id: after['comparison-id'],
      parquet_etag: etag, parquet_sha256: parquetSha, png_sha256: digest(png), width, height,
      renderer_commit_sha: rendererSha,
    };
    await mkdir(dirname(output), { recursive: true });
    await mkdir(dirname(receiptPath), { recursive: true });
    await writeFile(output, png);
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(JSON.stringify(receipt));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => {
  console.error(`Benchmark PNG export failed: ${error.message}`);
  process.exitCode = 1;
});
