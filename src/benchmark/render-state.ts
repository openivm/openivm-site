export interface BenchmarkRenderState {
  source?: string | File;
  hash: string;
  status: 'loading' | 'ready' | 'error';
  kind?: string;
  role?: 'main' | 'pr';
  executionId?: string;
  sha?: string;
  comparisonId?: string;
  etag?: string | null;
}

export type SourceKindHandler = (source: string | File | undefined, kind?: string) => void;
