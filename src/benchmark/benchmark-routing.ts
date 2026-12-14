export type BenchmarkArea = 'all' | 'openivm' | 'data';
export function benchmarkRoute(pathname: string, hash: string) {
  const [raw, query] = hash.replace(/^#\/?/, '').split('?');
  const params = new URLSearchParams(query);
  const segments = (raw || 'overview').split('/');
  let area: BenchmarkArea = pathname.includes('/benchmark/openivm') ? 'openivm' : 'all';
  if (segments[0] === 'all' || segments[0] === 'openivm') area = segments.shift() as 'all' | 'openivm';
  if (segments[0] === 'data') area = 'data';
  let page = segments.join('/') || 'overview';
  if (params.has('candidate') || params.has('reference')) { area = 'all'; page = 'overview'; }
  params.delete('candidate'); params.delete('reference');
  const scale = params.get('scale') === '100' || params.get('sf') === '100' ? 100 : 10;
  params.delete(area === 'openivm' ? 'scale' : 'sf');
  if (scale === 100) params.set(area === 'openivm' ? 'sf' : 'scale', '100');
  return { area, page, params, scale, hash: `#${area === 'data' ? 'data' : `${area}/${page}`}${params.size ? `?${params}` : ''}` };
}
export function benchmarkHref(area: BenchmarkArea, page: string, params: URLSearchParams, scale: number) {
  const next = new URLSearchParams(params);
  next.delete('scale'); next.delete('sf');
  if (scale === 100) next.set(area === 'openivm' ? 'sf' : 'scale', '100');
  return `#${area === 'data' ? 'data' : `${area}/${page}`}${next.size ? `?${next}` : ''}`;
}
