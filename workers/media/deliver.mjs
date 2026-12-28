// The caller authorizes every request before entering this module, including cache hits.
const maxCacheBytes = 8 * 1024 * 1024;
const imageType = /^image\/(?:png|jpe?g|webp|gif|avif|bmp)$/;
const videoType = /^video\/(?:mp4|webm|quicktime|mpeg)$/;
const extensions = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp'],
  ['gif', 'image/gif'], ['avif', 'image/avif'], ['bmp', 'image/bmp'],
  ['mp4', 'video/mp4'], ['mov', 'video/quicktime'], ['webm', 'video/webm'], ['mpeg', 'video/mpeg'],
]);

function mediaType(key, metadata, asset) {
  if (metadata?.contentEncoding && metadata.contentEncoding !== 'identity') return;
  let type = metadata?.contentType?.split(';')[0].trim().toLowerCase();
  if (!type || type === 'application/octet-stream') type = extensions.get(key.split('.').pop().toLowerCase());
  if (type === 'image/jpg') type = 'image/jpeg';
  if (asset.preview) return type === 'image/jpeg' ? type : undefined;
  if ((asset.video ? videoType : imageType).test(type)) return type;
}

async function imageCache(request, asset, key) {
  try {
    // Isolate private bytes from the public CDN cache, even if the Worker route
    // is later removed. Never key on credentials or untrusted query parameters.
    const store = await caches.open('sanhub-private-media-v1');
    const identity = JSON.stringify(['sanhub-r2-v1', asset.bucket, key, asset.id, asset.video, asset.preview]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const cacheKey = new Request(new URL('/api/media/_edge/' + hash, request.url));
    return { store, key: cacheKey, entry: await store.match(cacheKey) };
  } catch {
    return null;
  }
}

function discard(ctx, body) {
  if (body && !body.locked) ctx.waitUntil(body.cancel().catch(() => {}));
}

function matchesObject(entry, object, type) {
  if (!entry?.body || entry.status !== 200 || object.size > maxCacheBytes) return false;
  const h = entry.headers;
  return !h.has('content-range') && !h.has('content-encoding') && h.get('content-type') === type &&
    h.get('content-length') === String(object.size) && h.get('etag') === object.httpEtag &&
    (!object.version || h.get('x-sanhub-object-version') === object.version);
}

async function storeImage(cache, copy, version) {
  try {
    const headers = new Headers({ 'Cache-Control': 'public, max-age=3600' });
    for (const name of ['Content-Type', 'Content-Length', 'ETag', 'Last-Modified']) {
      headers.set(name, copy.headers.get(name));
    }
    if (version) headers.set('X-SanHub-Object-Version', version);
    await cache.store.put(cache.key, new Response(copy.body, { headers }));
  } catch {
    if (copy.body && !copy.body.locked) await copy.body.cancel().catch(() => {});
  }
}

// R2 silently ignores malformed or multipart ranges passed as Headers. Parse a
// single range here and use a typed range to avoid fetching the entire video.
function byteRange(value) {
  if (value === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return false;
  const offset = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end)) return false;
  if (!match[1]) return end > 0 ? { suffix: end } : false;
  if (!match[2]) return { offset };
  const length = end - offset + 1;
  return length > 0 && Number.isSafeInteger(length) ? { offset, length } : false;
}

function unchanged(request, etag, modified) {
  const tags = request.headers.get('If-None-Match');
  if (tags !== null) return tags.split(',').some(tag => ['*', etag].includes(tag.trim().replace(/^W\//, '')));
  const since = request.headers.get('If-Modified-Since');
  return since !== null && Date.parse(since) >= Date.parse(modified);
}

/**
 * @param {Request} request
 * @param {ExecutionContext} ctx
 * @param {{ bucket: string, key: string, id: string, preview: boolean, video: boolean, download: boolean, service: boolean }} asset
 */
export async function deliver(request, env, ctx, asset) {
  /** @type {R2Bucket} */
  const bucket = env.MEDIA;
  const headers = new Headers({
    'Cache-Control': asset.service ? 'private, no-store' : 'private, no-cache, must-revalidate',
    'Vary': asset.service ? 'Authorization' : 'Cookie',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-SanHub-Delivery': 'r2-edge',
    'X-SanHub-Media': 'MISS',
  });
  if (asset.preview) headers.set('X-SanHub-Preview', 'MISS');
  let object;
  /** @type {Awaited<ReturnType<typeof imageCache>>} */
  let cache;
  const empty = status => {
    if (object && 'body' in object) discard(ctx, object.body);
    discard(ctx, cache?.entry?.body);
    if (status >= 400) {
      headers.set('Cache-Control', 'private, no-store');
      headers.delete('Content-Length');
      headers.delete('Content-Disposition');
      if (status !== 416) headers.delete('Content-Range');
      if (status === 503 || status === 429) headers.set('Retry-After', '2');
    }
    return new Response(null, { status, headers });
  };
  const head = request.method === 'HEAD';
  if (!head && request.method !== 'GET') {
    headers.set('Allow', 'GET, HEAD');
    return empty(405);
  }
  const key = asset.preview ? asset.key + '.preview.jpg' : asset.key;
  /** @type {ReturnType<typeof byteRange>} */
  let range = byteRange(request.headers.get('Range'));
  const ifRange = request.headers.get('If-Range');
  const cacheable = range === null && (asset.preview || !asset.video);
  let preflight = head || range === false || (range && ifRange !== null) ||
    request.headers.has('If-None-Match') || request.headers.has('If-Modified-Since');
  async function readTarget() {
    if (cacheable) cache = await imageCache(request, asset, key);
    // Use one R2 read for a normal MISS, and verify a HIT before reusing its body.
    if (cache?.entry) preflight = true;
    if (preflight) return bucket.head(key);
    try {
      return await bucket.get(key, range ? { range } : undefined);
    } catch (error) {
      // R2 reports an unsatisfiable offset as error 10039. HEAD supplies the
      // complete length for Content-Range without reading the full object.
      if (!range || !error?.message?.endsWith('(10039)')) throw error;
      range = false;
      return bucket.head(key);
    }
  }
  try {
    // A later poster upload can outlive its original. Check both in parallel
    // and settle both reads so a failed source check never leaves an open body.
    const [target, source] = await Promise.allSettled([readTarget(), asset.preview ? bucket.head(asset.key) : null]);
    if (target.status === 'rejected') throw target.reason;
    object = target.value;
    if (source.status === 'rejected') throw source.reason;
    if (!object) return empty(404);
    if (asset.preview && (!source.value || !(object.uploaded >= source.value.uploaded))) return empty(404);
    const type = mediaType(key, object.httpMetadata, asset);
    const { size, httpEtag } = object;
    if (!type || !Number.isSafeInteger(size) || size < 0 || !httpEtag) return empty(502);
    const hit = matchesObject(cache?.entry, object, type);
    if (hit) {
      headers.set('X-SanHub-Media', 'HIT');
      if (asset.preview) headers.set('X-SanHub-Preview', 'HIT');
    } else if (cache?.entry) {
      discard(ctx, cache.entry.body);
      cache.entry = undefined;
    }
    const modified = object.uploaded.toUTCString();
    headers.set('Content-Type', type);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('ETag', httpEtag);
    headers.set('Last-Modified', modified);
    if (unchanged(request, httpEtag, modified)) return empty(304);
    if (range && ifRange !== null && ifRange !== httpEtag && ifRange !== modified) range = null;
    if (range === false || (range && (range.offset ?? 0) >= size)) {
      headers.set('Content-Range', 'bytes */' + size);
      return empty(416);
    }
    const offset = range?.suffix ? Math.max(0, size - range.suffix) : range?.offset ?? 0;
    const length = Math.min(range?.length ?? size, size - offset);
    if (range) headers.set('Content-Range', 'bytes ' + offset + '-' + (offset + length - 1) + '/' + size);
    headers.set('Content-Length', String(length));
    if (asset.download) {
      headers.set('Content-Disposition', 'attachment; filename="sanhub-' + encodeURIComponent(asset.id) + '.' + type.split('/')[1] + '"');
    }
    const status = range ? 206 : 200;
    if (head) return empty(status);
    if (preflight && !hit) {
      // Never send a new object under a previously checked validator or range.
      const version = object.version;
      object = await bucket.get(key, {
        onlyIf: { etagMatches: object.etag }, ...(range ? { range: { offset, length } } : {}),
      });
      if (!object) return empty(404);
      if (!('body' in object) || object.httpEtag !== httpEtag || object.size !== size || object.version !== version ||
          mediaType(key, object.httpMetadata, asset) !== type) return empty(503);
    }
    const body = hit ? cache.entry.body : ('body' in object && object.body);
    const actual = object.range;
    if (!(body instanceof ReadableStream) ||
        (range && (!actual || !('offset' in actual) || actual.offset !== offset || actual.length !== length))) return empty(502);
    const response = new Response(body, { status, headers });
    if (cache && !hit && status === 200 && size > 0 && size <= maxCacheBytes) {
      ctx.waitUntil(storeImage(cache, response.clone(), object.version));
    }
    return response;
  } catch (error) {
    return empty([404, 429, 503].includes(error?.status) ? error.status : 502);
  }
}
