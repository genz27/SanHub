export function toClientMediaUrl(
  resultUrl: string | undefined,
  id: string,
  _type?: string
): string {
  return resultUrl ? '/api/media/' + encodeURIComponent(id) : '';
}

export function withClientMediaUrl<T extends { id: string; type: string; resultUrl?: string }>(
  generation: T
): T {
  const resultUrl = toClientMediaUrl(generation.resultUrl, generation.id, generation.type);
  if (resultUrl === (generation.resultUrl || '')) return generation;
  return { ...generation, resultUrl };
}

export function toProxiedMediaUrl(url: string): string {
  if (!url) return url;

  const applyProxy = (pathname: string, search: string) => {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    params.set('proxy', '1');
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  };

  if (url.startsWith('/api/media/')) {
    const [pathname, search = ''] = url.split('?');
    return applyProxy(pathname, search);
  }

  try {
    const parsed = new URL(url);
    if (!parsed.pathname.startsWith('/api/media/')) return url;
    return `${parsed.origin}${applyProxy(parsed.pathname, parsed.search)}`;
  } catch {
    return url;
  }
}
