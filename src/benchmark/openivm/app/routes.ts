import type { TrendCommit } from '../heatmap/metrics';

export function href(path: string, params?: URLSearchParams) {
  return `#openivm/${path}${params?.size ? `?${params}` : ''}`;
}
export const commitPath = (commit: Pick<TrendCommit, 'id'>) => `commit/${encodeURIComponent(commit.id)}`;
export function readLocation() {
  const [path, query] = location.hash.replace(/^#\/?(?:openivm\/)?/, '').split('?');
  const segments = (path || 'overview').split('/').map(value => {
    try { return decodeURIComponent(value); } catch { return value; }
  });
  return { page: segments[0], segments, params: new URLSearchParams(query), search: location.search };
}
