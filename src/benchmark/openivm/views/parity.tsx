import type { ModelRow, RunRow } from '../data/api';
import { parityCircle, parityStrokes } from './parity-icons';

const categories = {
  schema: 'schema differs',
  row_count: 'row counts differ',
  row_hash: 'row fingerprints differ',
  coverage: 'insufficient nonempty coverage',
  nondeterministic_tie: 'declared nondeterministic tie',
};

function ParityIcon({ state }: { state: keyof typeof parityStrokes }) {
  return <svg className="parity-icon" viewBox="0 0 16 16" aria-hidden="true"><path d={`${parityCircle} ${parityStrokes[state]}`} /></svg>;
}

export function RunParity({ status, compact = false }: { status?: RunRow['parity_status']; compact?: boolean }) {
  if (!status) return null;
  const state = status;
  const label = {
    passed: 'Parity passed', failed: 'Parity failed', error: 'Parity check error', not_checked: 'Parity not checked',
  }[state];
  return <span className={`pill parity-status parity-${state}${compact ? ' parity-compact' : ''}`}
    title={compact ? label : undefined} aria-live={compact ? undefined : 'polite'}>
    <ParityIcon state={state} />
    {compact ? <><span className="overview-sr">{label}</span><span aria-hidden="true">{{ passed: 'Passed', failed: 'Failed', error: 'Error', not_checked: 'Unchecked' }[state]}</span></> : label}
  </span>;
}

export type ModelParityEvidence = Pick<ModelRow, 'parity_status' | 'parity_category' | 'parity_used_ulp_fallback'>;

export function modelParityLabel({ parity_status, parity_category, parity_used_ulp_fallback }: ModelParityEvidence) {
  if (!parity_status) return;
  return `Parity ${parity_status}${parity_category ? `: ${categories[parity_category]}` : ''}${parity_used_ulp_fallback ? ' (4-ULP fallback used)' : ''}`;
}

export function ModelParity({ evidence }: { evidence?: ModelParityEvidence }) {
  const label = evidence && modelParityLabel(evidence);
  if (!label) return null;
  const state = evidence?.parity_status === 'passed' ? 'passed' : 'failed';
  return <span className={`parity-mark parity-${state}`} role="img" aria-label={label} title={label}><ParityIcon state={state} /></span>;
}
