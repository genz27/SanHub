import { assertSafeUrl } from './safe-fetch';
import { bucketPointer, fetchBucketObject } from './s3-cache';
import { edgeMediaResponse } from './r2-edge';

const allowed = /^(image\/(png|jpe?g|webp|gif|avif|bmp)|video\/(mp4|webm|quicktime|mpeg))$/;
const contentHeaders = ['etag', 'last-modified', 'content-length', 'content-range', 'accept-ranges'];

// A media identifier comes from the authorized generation, never from user query parameters.
export async function openExternalMedia(value: string, request?: Request) {
  const headers = new Headers({ 'Accept-Encoding': 'identity' });
  for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since']) {
    const v = request?.headers.get(name);
    if (v) headers.set(name, v);
  }
  const timeout = AbortSignal.timeout(120000);
  const signal = request ? AbortSignal.any([request.signal, timeout]) : timeout;
  let url = new URL(value);
  for (let i = 0; i <= 3; i++) {
    if (url.username || url.password || (request && url.origin === new URL(request.url).origin) ||
        url.origin === process.env.NEXTAUTH_URL) throw new Error('Invalid media origin');
    await assertSafeUrl(url);
    const upstream = await fetch(url, {
      method: request?.method === 'HEAD' ? 'HEAD' : 'GET', headers, cache: 'no-store', redirect: 'manual', signal,
    });
    if (![301, 302, 303, 307, 308].includes(upstream.status)) return upstream;
    await upstream.body?.cancel();
    const location = upstream.headers.get('location');
    if (!location) throw new Error('Missing media location');
    url = new URL(location, url);
  }
  throw new Error('Too many redirects');
}

export async function streamProtectedMedia(
  request: Request, value: string, id: string, video: boolean, audience: 'account' | 'service' | 'inline' = 'account'
) {
  const service = audience !== 'account';
  const headers = new Headers({
    'Cache-Control': service ? 'private, no-store' : 'private, no-cache, must-revalidate',
    'Vary': service ? 'Authorization' : 'Cookie',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  const range = request.headers.get('range');
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return new Response(null, { status: 416, headers });
  try {
    const pointer = bucketPointer(value, id);
    if (pointer && audience !== 'inline') {
      const edge = await edgeMediaResponse(request, pointer, id, video, service);
      if (edge) return edge;
    }
    if (pointer && !service) {
      const { bucketMedia } = await import('./bucket-preview');
      const response = await bucketMedia(request, pointer, id, video, headers);
      if (response) return response;
      headers.set('X-SanHub-Media', 'MISS');
    }
    const upstream = pointer ? await fetchBucketObject(pointer, request) : await openExternalMedia(value, request);
    const { status, body } = upstream;
    for (const name of contentHeaders) {
      const v = upstream.headers.get(name);
      if (v) headers.set(name, v);
    }
    if (upstream.headers.get('content-encoding')) headers.delete('content-length');
    if (status === 304) return new Response(null, { status, headers });
    let type = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!type || type === 'application/octet-stream') type = video ? 'video/mp4' : 'image/jpeg';
    if (![200, 206].includes(status) || !allowed.test(type) || type.startsWith('video/') !== video) {
      await body?.cancel();
      headers.delete('content-length');
      return new Response(null, { status: [404, 416, 429, 503].includes(status) ? status : 502, headers });
    }
    headers.set('Content-Type', type);
    if (new URL(request.url).searchParams.get('download') === '1') {
      headers.set('Content-Disposition', 'attachment; filename="sanhub-' + encodeURIComponent(id) + '.' + type.split('/')[1] + '"');
    }
    return new Response(body, { status, headers });
  } catch (e) {
    const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode || 502;
    return new Response(null, { status: [304, 404, 416, 429, 503].includes(status) ? status : 502, headers });
  }
}
