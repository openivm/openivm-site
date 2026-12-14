#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const required = ['url', 'expected-role', 'expected-execution-id', 'expected-sha', 'expected-parquet-sha256', 'output', 'receipt'];
const usage = `Usage: node tools/render-benchmark.mjs
  --url <benchmark URL with ?data=... and #openivm/overview?sf=100&role=main|pr>
  --expected-role main|pr --expected-execution-id <execution ID>
  --expected-sha <full tested commit SHA> --expected-parquet-sha256 <artifact SHA256>
  --output <PNG path> --receipt <JSON path>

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

async function main() {
  const { values } = parseArgs({
    options: { ...Object.fromEntries(required.map(key => [key, { type: 'string' }])), help: { type: 'boolean' } },
    strict: true, allowPositionals: false,
  });
  if (values.help) { console.log(usage); return; }
  for (const key of required) if (!values[key]?.trim()) throw new Error(`Missing --${key}.\n${usage}`);
  const role = values['expected-role'], sha = values['expected-sha'].toLowerCase();
  const parquetSha = values['expected-parquet-sha256'].toLowerCase();
  if (!['main', 'pr'].includes(role)) throw new Error('--expected-role must be main or pr.');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new Error('--expected-sha must be a full Git commit SHA.');
  if (!/^[a-f0-9]{64}$/.test(parquetSha)) throw new Error('--expected-parquet-sha256 must be a SHA256 digest.');
  const url = httpUrl(values.url);
  const route = new URLSearchParams(url.hash.split('?')[1] ?? '');
  if (!url.hash.startsWith('#openivm/') || route.get('role') !== role)
    throw new Error('The benchmark deep link must explicitly select the expected OpenIVM main/PR role.');
  const sources = url.searchParams.getAll('data');
  if (sources.length !== 1 || !sources[0]) throw new Error('The benchmark URL must select exactly one ?data= Parquet source.');
  const source = httpUrl(sources[0], url);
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
        ['status', 'role', 'execution-id', 'sha', 'comparison-id', 'etag', 'renderer-sha'].map(key => [key, node.getAttribute(`data-benchmark-${key}`)]),
      ));
      if (state.status !== 'ready') {
        const message = await page.locator('.openivm-benchmark[data-active="true"] [role="alert"]').allTextContents();
        throw new Error(`Benchmark is not render-ready: ${message.join(' ') || state.status || 'no status'}`);
      }
      if (state.role !== role || state['execution-id'] !== values['expected-execution-id'] || state.sha?.toLowerCase() !== sha)
        throw new Error(`Selected run does not match the requested ${role} execution and tested SHA.`);
      if (!state['comparison-id']) throw new Error('Selected run has no explicit comparison identity.');
      if (state.etag !== etag) throw new Error('Browser ranges are not pinned to the verified Parquet ETag.');
      if (state['renderer-sha'] !== rendererSha) throw new Error('The served site build does not match the pinned renderer checkout.');
      const activeUrl = new URL(page.url());
      const activeSource = activeUrl.searchParams.get('data');
      if (!activeSource || httpUrl(activeSource, activeUrl).href !== source.href)
        throw new Error('The browser changed the selected Parquet source.');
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
    if (!filename.endsWith('.png') || !filename.includes(`${role}-${sha.slice(0, 12)}`))
      throw new Error('Downloaded filename does not identify the selected role and tested commit.');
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
      role, execution_id: after['execution-id'], sha, comparison_id: after['comparison-id'],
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

main().catch(error => {
  console.error(`Benchmark PNG export failed: ${error.message}`);
  process.exitCode = 1;
});
