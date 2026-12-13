import type { ComponentChildren } from 'preact';
import { epoch } from '../../data';
import type { RunRow } from '../data/api';

const unavailable = 'Data not available yet';
const value = (v: unknown) => v === null || v === undefined || v === '' ? unavailable : String(v);
const stamp = (v: unknown) => Number.isFinite(epoch(v)) ? new Date(epoch(v)).toISOString().replace('T', ' ').replace('Z', ' UTC') : unavailable;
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
  return <>
    <Group title="GitHub runner" facts={[
      ['Runner name', <code>{value(raw.runner)}</code>], ['Workflow', value(raw.workflow)],
      ['Run', url ? <a href={url}>{value(raw.run_id)}</a> : value(raw.run_id)],
      ['Attempt', value(raw.run_attempt)], ['Started (UTC)', stamp(raw.started_at)], ['Finished (UTC)', stamp(raw.finished_at)],
    ]} />
    <Group title="Virtual machine" facts={[
      ['Hostname', unavailable], ['Azure VM size', unavailable], ['Region / zone', unavailable], ['OS image', unavailable], ['Kernel', unavailable],
    ]} />
    <Group title="Machine specs" facts={[
      ['CPU model', unavailable], ['vCPUs', unavailable], ['Installed RAM', unavailable], ['Docker', unavailable],
      ['Runner identity', 'Runner labels are recorded; hardware equivalence is not established.'],
    ]} />
    <Group title="Benchmark config" facts={[
      ['Workload', value(raw.workload)], ['Scale factor', value(raw.scale_factor)], ['Mode', value(raw.mode)],
      ['Experiments file', value(raw.experiments_file)], ['Batch insert %', value(raw.batch_insert_pct_json)],
      ['Engine versions', value(raw.engine_versions_json)], ['Source versions', unavailable], ['Parity / SQL / compilation', unavailable],
    ]} />
  </>;
}
export function RevisionSummary({ run, collapsed }: { run: RunRow; collapsed: boolean }) {
  const url = workflowUrl(run);
  const repository = url?.split('/').slice(0, 5).join('/');
  const sha = run.commit_sha;
  const link = repository && /^[a-f0-9]{40,64}$/i.test(sha) ? `${repository}/commit/${sha}` : undefined;
  const revision = link ? <a class="transparency-dock-sha" href={link} title={sha}><code>{sha.slice(0, 8)}</code></a> : <code>{sha.slice(0, 8)}</code>;
  return collapsed ? revision : <ul class="transparency-dock-revisions" aria-label="Code versions">
    <li><span class="transparency-dock-repo">Benchmark</span><span class="transparency-dock-subject">{run.ambiguous ? 'Ambiguous run identities' : value(run.raw.subject)}</span>{revision}</li>
    <li><span class="transparency-dock-repo">Engine versions</span><code>{value(run.raw.engine_versions_json)}</code></li>
    <li><span class="transparency-dock-repo">Source versions</span><span class="transparency-dock-subject">{unavailable}</span></li>
  </ul>;
}
