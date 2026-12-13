import type { ComponentChildren } from 'preact';
import { epoch } from '../../data';
import type { RunRow } from '../data/api';

const unavailable = 'Data not available yet';
const value = (v: unknown) => v === null || v === undefined || v === '' ? unavailable : String(v);
const stamp = (v: unknown) => Number.isFinite(epoch(v)) ? new Date(epoch(v)).toISOString().replace('T', ' ').replace('Z', ' UTC') : unavailable;
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function json(v: unknown): { data?: unknown; error?: string } {
  if (v == null || v === '') return {};
  if (typeof v !== 'string') return { error: 'Expected JSON text' };
  try { return { data: JSON.parse(v) as unknown }; } catch (error) {
    if (error instanceof SyntaxError) return { error: 'Invalid JSON' };
    throw error;
  }
}
function object(v: unknown): { data?: Record<string, unknown>; error?: string } {
  const result = json(v);
  return result.data === undefined || result.error ? { error: result.error }
    : isObject(result.data) ? { data: result.data } : { error: 'Expected a JSON object' };
}
const repository = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,100}$/.test(v) ? v : undefined;
function revision(sha: unknown, repo: unknown) {
  if (typeof sha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(sha)) return <span>{unavailable}</span>;
  const name = repository(repo);
  return name ? <a class="transparency-dock-sha" href={`https://github.com/${name}/commit/${sha}`} title={`${name} · ${sha}`}><code>{sha.slice(0, 8)}</code></a>
    : <code title={sha}>{sha.slice(0, 8)}</code>;
}
const pinLabels: Record<string, string> = {
  openivm_spark: 'Spark extension', openivm: 'OpenIVM', lpts: 'LPTS', lpts_ducklake: 'LPTS DuckLake',
  extension_ci_tools: 'Extension CI tools', duckdb: 'DuckDB', vcpkg: 'vcpkg', livy: 'Livy', tpcdi_generator: 'TPC-DI generator',
};
function facts(data: Record<string, unknown> | undefined, names: Record<string, string>): [string, ComponentChildren][] {
  return Object.entries(names).map(([key, label]) => [label, value(data?.[key])]);
}
function memory(v: unknown) {
  const n = typeof v === 'bigint' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? <span title={`${v} bytes`}>{(n / 1024 ** 3).toLocaleString('en', { maximumFractionDigits: 2 })} GiB</span> : unavailable;
}
const workflowUrl = (run: RunRow) => {
  const raw = run.raw.run_url;
  return typeof raw === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+(?:\/attempts\/\d+)?$/.test(raw) ? raw : undefined;
};
function Group({ title, facts }: { title: string; facts: [string, ComponentChildren][] }) {
  return <section class="transparency-detail-group"><h3>{title}</h3><dl>{facts.map(([label, content]) =>
    <div key={label}><dt>{label}</dt><dd>{content}</dd></div>)}</dl></section>;
}
export function MetadataGroups({ run }: { run: RunRow }) {
  if (run.ambiguous) return <p class="status">Multiple published runs share this commit. Provenance and timings cannot be paired unambiguously.</p>;
  const raw = run.raw, url = workflowUrl(run);
  const parsed = Object.fromEntries(['engine_versions_json', 'source_pins_json', 'source_pin_repos_json', 'artifact_hashes_json',
    'engine_config_json', 'input_manifest_json', 'protocol_json'].map(key => [key, object(raw[key])]));
  const versions = parsed.engine_versions_json.data, config = parsed.engine_config_json.data;
  const input = parsed.input_manifest_json.data, protocol = parsed.protocol_json.data;
  const warmup = isObject(protocol?.warmup) ? protocol.warmup : undefined;
  const labels = json(raw.runner_labels_json);
  const labelText = Array.isArray(labels.data) && labels.data.every(label => typeof label === 'string') ? labels.data.join(', ') : unavailable;
  const errors = Object.entries(parsed).filter(([, result]) => result.error).map(([name, result]) => `${name}: ${result.error}`);
  if (labels.error || (labels.data !== undefined && labelText === unavailable)) errors.push('runner_labels_json: Invalid label array');
  const job = typeof raw.job_url === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+\/job\/\d+$/.test(raw.job_url) ? raw.job_url : undefined;
  return <>
    {!!errors.length && <p class="status" role="alert">Invalid recorded metadata: {errors.join('; ')}</p>}
    <Group title="GitHub runner" facts={[
      ['Runner name', <code>{value(raw.runner)}</code>], ['Workflow', value(raw.workflow)],
      ['Job', job ? <a href={job}>{value(raw.workflow_job)}</a> : value(raw.workflow_job)],
      ['Labels', labelText], ['Runner OS / arch', [value(raw.runner_os), value(raw.runner_arch)].join(' / ')],
      ['Run', url ? <a href={url}>{value(raw.run_id)}</a> : value(raw.run_id)],
      ['Attempt', value(raw.run_attempt)], ['Started (UTC)', stamp(raw.started_at)], ['Finished (UTC)', stamp(raw.finished_at)],
      ['Execution ID', <code>{value(raw.execution_id)}</code>], ['Comparison / role', `${value(raw.comparison_id)} / ${value(raw.comparison_role)}`],
    ]} />
    <Group title="Virtual machine" facts={[
      ['Hostname', unavailable], ['Azure VM size', value(raw.vm_size)], ['Region', value(raw.vm_region)],
      ['Host OS', value(raw.os_description)], ['Kernel', value(raw.kernel_release)],
    ]} />
    <Group title="Machine specs" facts={[
      ['CPU model', value(raw.cpu_model)], ['Logical CPUs', value(raw.cpu_logical_count)], ['Installed RAM', memory(raw.host_memory_bytes)],
      ['Docker', value(raw.docker_version)], ['Container CPU limit', value(config?.container_cpu_limit)],
      ['Container memory limit (GB)', value(config?.container_memory_limit_gb)],
      ['Hardware comparison', 'Recorded capacity and configured limits are separate from observed usage.'],
    ]} />
    <Group title="Runtime versions" facts={facts(versions, { spark: 'Spark', scala: 'Scala', java: 'Java', delta: 'Delta', livy: 'Livy', dbt: 'dbt', dbt_adapter: 'dbt adapter', python: 'Python' })} />
    <Group title="Benchmark config" facts={[
      ['Workload', value(raw.workload)], ['Scale factor', value(raw.scale_factor)], ['Mode', value(raw.mode)],
      ['Experiments file', value(raw.experiments_file)], ['Batch insert %', value(raw.batch_insert_pct_json)],
      ...facts(config, { dbt_threads: 'dbt threads', schedule: 'Schedule', spark_driver_memory: 'Driver memory', spark_driver_cores: 'Driver cores',
        openivm_validate: 'OpenIVM validation flag', openivm_profile_refresh: 'Profile refresh', openivm_query_log: 'Query logging',
        storage_metrics: 'Storage metrics', spark_metrics_capture: 'Spark metrics capture' }),
      ['Config ID', <code>{value(raw.config_id)}</code>], ['Validation mode', value(raw.validation_mode)],
      ['Parity evidence', raw.validation_status === 'not_run' ? 'Parity validation not run'
        : raw.validation_status === 'passed' ? 'Recorded validation passed' : unavailable],
      ['SQL / compilation', unavailable],
    ]} />
    <Group title="Prepared inputs" facts={[
      ['Input ID', <code>{value(raw.input_id)}</code>], ...facts(input, { workload: 'Generator workload', generator: 'Generator',
        generator_revision: 'Generator revision', delta_table_count: 'Delta table count', manifest_sha256: 'Manifest hash' }),
    ]} />
    <Group title="Execution protocol" facts={[
      ['Measured passes per role', value(protocol?.measured_passes)],
      ['Order', Array.isArray(protocol?.order) && protocol.order.every(item => typeof item === 'string') ? protocol.order.join(' -> ') : unavailable],
      ['Recorded same machine', value(protocol?.same_machine)], ['Mutable state', value(protocol?.state)],
      ['Warm-up performed', value(warmup?.performed)], ['Warm-up engine', value(warmup?.engine)],
      ['Warm-up measured', value(warmup?.measured)], ['Warm-up duration (s)', value(warmup?.duration_s)],
    ]} />
    <Group title="Recorded artifact hashes" facts={facts(parsed.artifact_hashes_json.data, {
      spark_openivm_jar: 'Spark OpenIVM JAR', native_bundle: 'Native bundle', runtime_image: 'Runtime image',
    })} />
  </>;
}
export function RevisionSummary({ run, collapsed }: { run: RunRow; collapsed: boolean }) {
  const url = workflowUrl(run);
  const repo = run.raw.source_repo ?? url?.split('/').slice(3, 5).join('/');
  const pins = object(run.raw.source_pins_json).data, repos = object(run.raw.source_pin_repos_json).data;
  const availablePins = Object.keys(pinLabels).filter(key => typeof pins?.[key] === 'string');
  const legacy = run.raw.source_repo == null && run.raw.benchmark_commit_sha == null;
  return collapsed ? revision(run.commit_sha, repo) : <ul class="transparency-dock-revisions" aria-label="Code versions">
    <li><span class="transparency-dock-repo">{legacy ? 'Benchmark' : 'Tested commit'}</span><span class="transparency-dock-subject">{run.ambiguous ? 'Ambiguous run identities' : value(run.raw.subject)}</span>{revision(run.commit_sha, repo)}</li>
    {!legacy && <li><span class="transparency-dock-repo">Benchmark harness</span><span class="transparency-dock-subject">{value(run.raw.benchmark_repo)}</span>{revision(run.raw.benchmark_commit_sha, run.raw.benchmark_repo)}</li>}
    <li><span class="transparency-dock-repo">Engine versions</span><code>{value(run.raw.engine_versions_json)}</code></li>
    {availablePins.length ? availablePins.map(key => <li key={key}><span class="transparency-dock-repo">{pinLabels[key]}</span>
      <span class="transparency-dock-subject">{repository(repos?.[key]) ?? 'Repository not recorded'}</span>{revision(pins?.[key], repos?.[key])}</li>)
      : <li><span class="transparency-dock-repo">Source versions</span><span class="transparency-dock-subject">{unavailable}</span></li>}
    <li><span class="transparency-dock-repo">Recorded renderer pin</span>{revision(run.raw.renderer_commit_sha, 'openivm/openivm-site')}</li>
    <li><span class="transparency-dock-repo">Actual site build</span>{revision(import.meta.env.PUBLIC_SITE_COMMIT, 'openivm/openivm-site')}</li>
  </ul>;
}
