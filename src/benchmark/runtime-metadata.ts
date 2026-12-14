import type { Run } from './data.ts';

export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function recordedJson(value: unknown): { data?: unknown; error?: string } {
  if (value == null || value === '') return {};
  if (typeof value !== 'string') return { error: 'Expected JSON text' };
  try { return { data: JSON.parse(value) as unknown }; } catch (error) {
    if (error instanceof SyntaxError) return { error: 'Invalid JSON' };
    throw error;
  }
}

export function recordedObject(value: unknown): { data?: Record<string, unknown>; error?: string } {
  const result = recordedJson(value);
  return result.data === undefined || result.error ? { error: result.error }
    : isObject(result.data) ? { data: result.data } : { error: 'Expected a JSON object' };
}

// Producers record the batches a run was configured to run in engine_config_json.batches: [1, 2, 3] or [1, 2].
// Runs published without a valid value are read as Batches 1-3, so an absent Batch 3 stays a missing measurement.
export function batchRequest(run: Run): { batches: number[]; recorded: boolean } {
  const value = recordedObject(run.engine_config_json).data?.batches;
  const valid = Array.isArray(value) && (JSON.stringify(value) === '[1,2]' || JSON.stringify(value) === '[1,2,3]');
  return valid ? { batches: [...value as number[]], recorded: true } : { batches: [1, 2, 3], recorded: false };
}
export const requestedBatches = (run: Run) => batchRequest(run).batches;

export function recordedRuntime(run: Run, engine: string, paired = false) {
  const errors: string[] = [];
  const flat = (key: string) => {
    const result = recordedObject(run[key]);
    if (result.error) errors.push(`${key}: ${result.error}`);
    return result.data;
  };
  let entry: Record<string, unknown> | undefined;
  let legacyVersion: string | undefined;
  if (paired && engine === 'spark-openivm') {
    entry = {
      versions: flat('engine_versions_json'), config: flat('engine_config_json'), artifact_hashes: flat('artifact_hashes_json'),
      validation: { mode: run.validation_mode, status: run.validation_status },
    };
  } else if (!paired) {
    const runtime = flat('engine_runtime_json');
    if (runtime?.[engine] !== undefined) {
      if (isObject(runtime[engine])) entry = runtime[engine];
      else errors.push(`engine_runtime_json.${engine}: Expected an engine object`);
    } else if (!errors.length) {
      const legacy = flat('engine_versions_json');
      const componentKeys = ['scala', 'java', 'delta', 'livy', 'dbt', 'dbt_adapter', 'python'];
      if (legacy && !componentKeys.some(key => key in legacy) && typeof legacy[engine] === 'string')
        legacyVersion = legacy[engine];
    }
  }
  function section(key: string, valid: (value: unknown) => boolean) {
    const value = entry?.[key];
    if (value === undefined) return undefined;
    if (!isObject(value) || !Object.values(value).every(valid)) {
      errors.push(`${paired ? 'Recorded runtime' : `engine_runtime_json.${engine}`}.${key}: Invalid metadata object`);
      return undefined;
    }
    return value;
  }
  const versions = section('versions', value => typeof value === 'string');
  const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isSafeInteger(value);
  const config = section('config', value => scalar(value) || Array.isArray(value) && value.every(scalar));
  const hashes = section('artifact_hashes', value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/i.test(value));
  const validation = section('validation', value => value == null || typeof value === 'string');
  if (validation?.mode != null && !['disabled', 'digest', 'exact', 'not_applicable'].includes(String(validation.mode)))
    errors.push('Recorded validation mode is invalid');
  if (validation?.status != null && !['passed', 'failed', 'not_run', 'not_applicable'].includes(String(validation.status)))
    errors.push('Recorded validation status is invalid');
  return { versions, legacyVersion, config, hashes, validation, errors };
}

export function validationText(status: unknown) {
  return status === 'not_run' ? 'Parity validation not run' : status === 'passed' ? 'Recorded validation passed'
    : status === 'failed' ? 'Recorded validation failed' : status === 'not_applicable' ? 'Not applicable to this engine' : 'Data not available yet';
}
