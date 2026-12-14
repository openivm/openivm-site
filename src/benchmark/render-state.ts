export interface BenchmarkRenderState {
  source?: string | File;
  hash: string;
  status: 'loading' | 'ready' | 'error';
  view?: string;
  layout?: 'full' | 'compact';
  a?: { role: string; executionId: string; sha: string };
  b?: { role: string; executionId: string; sha: string };
  kind?: string;
  role?: 'main' | 'pr';
  executionId?: string;
  sha?: string;
  comparisonId?: string;
  etag?: string | null;
}

export type SourceKindHandler = (source: string | File | undefined, kind?: string) => void;
