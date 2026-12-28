// node --test scripts/verify-r2-worker.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');

const image = { bucket: 'private', key: 'images/asset.png', id: 'asset', video: false, preview: false, service: false, download: false };
const video = { ...image, key: 'videos/asset.mp4', video: true };
const timestamp = new Date('2026-12-01T12:00:00Z');
const text = '0123456789';

async function fixture(t) {
  const { deliver } = await import('../workers/media/deliver.mjs');
  const pending = [];
  const entries = new Map();
  const stored = new Map();
  const calls = { gets: [], heads: [], namespaces: [], matches: [], puts: [], cancelled: 0 };
  const ctx = { waitUntil(task) { pending.push(task); } };
  const flush = () => Promise.all(pending.splice(0));
  const cache = {
    async match(key) {
      calls.matches.push(key);
      const value = entries.get(key.url);
      if (value) return new Response(value.bytes, { headers: value.headers });
    },
    async put(key, response) {
      calls.puts.push({ key, response });
      entries.set(key.url, { bytes: await response.arrayBuffer(), headers: response.headers });
    },
  };
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const caches = { async open(name) { calls.namespaces.push(name); return cache; } };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: caches });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'caches', saved);
    else delete globalThis.caches;
  });
  const add = (key, contentType, data = text, overrides = {}) => {
    const bytes = Buffer.from(data);
    const metadata = {
      key, size: bytes.length, uploaded: timestamp, httpEtag: '"etag"', etag: 'etag', version: 'version-1',
      httpMetadata: { contentType, contentDisposition: 'inline', cacheControl: 'public' }, ...overrides,
    };
    stored.set(key, { bytes, metadata });
  };
  add(image.key, 'image/png');
  add(video.key, 'video/mp4');
  const MEDIA = {
    async head(key) {
      calls.heads.push(key);
      return stored.get(key)?.metadata ?? null;
    },
    async get(key, options = {}) {
      calls.gets.push({ key, options });
      if (!stored.has(key)) return null;
      const { bytes, metadata } = stored.get(key);
      if (options.onlyIf && metadata.etag !== options.onlyIf.etagMatches) return metadata;
      let range;
      let output = bytes;
      if (options.range) {
        const { offset = Math.max(0, bytes.length - options.range.suffix), length = bytes.length } = options.range;
        if (offset >= bytes.length) throw new Error('Unsatisfiable range (10039)');
        output = bytes.subarray(offset, offset + length);
        range = { offset, length: output.length };
      }
      const body = new ReadableStream({
        start(controller) { controller.enqueue(output); },
        pull(controller) { controller.close(); },
        cancel() { calls.cancelled++; },
      });
      calls.lastBody = body;
      return { ...metadata, body, range, arrayBuffer() { throw new Error('Do not buffer the object'); } };
    },
  };
  const send = (asset, headers = {}, method = 'GET') => deliver(new Request(
    'https://media.invalid/api/media/asset?untrusted=not-a-cache-key', { method, headers },
  ), { MEDIA }, ctx, asset);
  return { send, flush, calls, cache, caches, add, stored, MEDIA };
}

function privateHeaders(result, service = false) {
  const headers = result.headers;
  assert.equal(headers.get('cache-control'), service ? 'private, no-store' : 'private, no-cache, must-revalidate');
  assert.equal(headers.get('vary'), service ? 'Authorization' : 'Cookie');
  assert.equal(headers.get('x-sanhub-delivery'), 'r2-edge');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(headers.get('accept-ranges'), 'bytes');
  assert.equal(headers.get('etag'), '"etag"');
  assert.equal(headers.get('last-modified'), timestamp.toUTCString());
}

test('authorized images share only object bytes, with private response headers and no credentials in cache', async t => {
  const { send, flush, calls } = await fixture(t);
  const first = await send({ ...image, download: true }, { Cookie: 'session=fixture', Authorization: 'Bearer fixture' });
  privateHeaders(first);
  assert.equal(first.headers.get('x-sanhub-media'), 'MISS');
  assert.equal(first.headers.get('content-disposition'), 'attachment; filename="sanhub-asset.png"');
  assert.equal(await first.text(), text);
  await flush();
  assert.equal(calls.puts.length, 1);
  assert.deepEqual(calls.namespaces, ['sanhub-private-media-v1']);
  const { key, response } = calls.puts[0];
  assert.match(key.url, /^https:\/\/media\.invalid\/api\/media\/_edge\/[0-9a-f]{64}$/);
  assert.equal(key.method, 'GET');
  assert.deepEqual([...key.headers], []);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /^public,/);
  for (const name of ['vary', 'cookie', 'set-cookie', 'authorization', 'content-disposition']) {
    assert.equal(response.headers.has(name), false);
  }
  const hit = await send({ ...image, service: true });
  privateHeaders(hit, true);
  assert.equal(hit.headers.get('x-sanhub-media'), 'HIT');
  assert.equal(hit.headers.has('x-sanhub-object-version'), false);
  assert.equal(hit.headers.has('content-disposition'), false);
  assert.equal(await hit.text(), text);
  const conditional = await send(image, { 'If-None-Match': '"old", W/"etag"' });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.body, null);
  assert.equal(conditional.headers.get('x-sanhub-media'), 'HIT');
  const head = await send(image, {}, 'HEAD');
  assert.equal(head.body, null);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(calls.gets.length, 1);
  assert.deepEqual(calls.heads, [image.key, image.key, image.key]);
  await flush();
});

test('a missing poster never fetches the original, a generated JPEG has its own versioned cache entry', async t => {
  const { add, send, calls, flush } = await fixture(t);
  const preview = { ...video, preview: true };
  const key = video.key + '.preview.jpg';
  const missing = await send(preview);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('x-sanhub-preview'), 'MISS');
  assert.equal(calls.puts.length, 0);
  add(key, 'image/jpeg', 'poster');
  const ready = await send(preview);
  assert.equal(ready.headers.get('content-type'), 'image/jpeg');
  assert.equal(ready.headers.get('x-sanhub-preview'), 'MISS');
  assert.equal(await ready.text(), 'poster');
  await flush();
  const cached = await send(preview);
  assert.equal(cached.headers.get('x-sanhub-preview'), 'HIT');
  assert.equal(cached.headers.get('x-sanhub-media'), 'HIT');
  assert.equal(await cached.text(), 'poster');
  assert.deepEqual(calls.gets.map(item => item.key), [key, key]);
  assert.deepEqual(calls.heads, [video.key, video.key, video.key, key]);
  await (await send({ ...preview, bucket: 'other' })).text();
  await flush();
  assert.notEqual(calls.puts[0].key.url, calls.puts[1].key.url);
});

test('expired originals and replaced versions invalidate cached images and late posters', async t => {
  const { add, send, calls, stored, flush } = await fixture(t);
  const preview = { ...image, preview: true };
  const key = image.key + '.preview.jpg';
  const later = offset => new Date(timestamp.getTime() + offset);
  add(key, 'image/jpeg', 'poster', { uploaded: later(1000) });
  assert.equal(await (await send(image)).text(), text);
  assert.equal(await (await send(preview)).text(), 'poster');
  await flush();
  stored.delete(image.key);
  for (const asset of [image, preview]) {
    const gone = await send(asset);
    assert.equal(gone.status, 404);
    assert.equal(gone.body, null);
    assert.equal(gone.headers.get('x-sanhub-media'), 'MISS');
    assert.equal(gone.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal(calls.gets.length, 2);
  add(image.key, 'image/png', 'abcdefghij', { uploaded: later(2000), version: 'version-2' });
  const replaced = await send(image);
  assert.equal(replaced.headers.get('x-sanhub-media'), 'MISS');
  assert.equal(await replaced.text(), 'abcdefghij');
  assert.equal((await send(preview)).status, 404);
  await flush();
  add(key, 'image/jpeg', 'second', { uploaded: later(3000), httpEtag: '"fresh"', etag: 'fresh' });
  const fresh = await send(preview);
  assert.equal(fresh.headers.get('x-sanhub-preview'), 'MISS');
  assert.equal(await fresh.text(), 'second');
  await flush();
  stored.delete(key);
  assert.equal((await send(preview)).status, 404);
  await flush();
});

test('parallel source checks fail closed and cancel any open poster body on cold reads', async t => {
  const { add, send, calls, stored, MEDIA, flush } = await fixture(t);
  const preview = { ...video, preview: true };
  add(video.key + '.preview.jpg', 'image/jpeg', 'poster');
  stored.delete(video.key);
  assert.equal((await send(preview)).status, 404);
  MEDIA.head = async () => { throw new Error('unavailable'); };
  assert.equal((await send(preview, { Range: 'bytes=0-1' })).status, 502);
  await flush();
  assert.equal(calls.cancelled, 2);
  assert.equal(calls.puts.length, 0);
});

test('single video ranges stream from R2 in one GET, and partial images cannot populate the cache', async t => {
  const { send, calls } = await fixture(t);
  for (const [range, start, end] of [['2-5', 2, 5], ['4-', 4, 9], ['-3', 7, 9], ['-100', 0, 9], ['5-500', 5, 9]]) {
    const result = await send(video, { Range: 'bytes=' + range });
    assert.equal(result.body, calls.lastBody);
    assert.equal(result.status, 206);
    privateHeaders(result);
    assert.equal(result.headers.get('content-range'), 'bytes ' + start + '-' + end + '/10');
    assert.equal(result.headers.get('content-length'), String(end - start + 1));
    assert.equal(await result.text(), text.slice(start, end + 1));
  }
  assert.equal(calls.gets.length, 5);
  assert.equal(calls.heads.length, 0);
  assert.deepEqual(calls.gets[0].options, { range: { offset: 2, length: 4 } });
  assert.deepEqual(calls.gets[2].options, { range: { suffix: 3 } });
  const original = await send(video);
  assert.equal(original.body, calls.lastBody);
  assert.equal(await original.text(), text);
  assert.equal(calls.matches.length, 0);
  assert.equal(calls.namespaces.length, 0);
  const partial = await send(image, { Range: 'bytes=0-1' });
  assert.equal(await partial.text(), '01');
  assert.equal(calls.puts.length, 0);
});

test('range failures include full size and never fall back to a complete object download', async t => {
  const { send, calls } = await fixture(t);
  for (const value of ['bytes=-', 'bytes=4-1', 'bytes=-0', 'bytes=1-2,4-5', 'other=1-2', 'bytes=10-']) {
    const result = await send(video, { Range: value });
    assert.equal(result.status, 416);
    assert.equal(result.body, null);
    assert.equal(result.headers.get('content-range'), 'bytes */10');
    assert.equal(result.headers.has('content-length'), false);
  }
  assert.equal(calls.gets.length, 1);
  assert.deepEqual(calls.gets[0].options.range, { offset: 10 });
});

test('HEAD and conditionals preserve validator priority, If-Range and atomic reads', async t => {
  const { send, calls, MEDIA } = await fixture(t);
  const head = await send(video, { Range: 'bytes=-2' }, 'HEAD');
  assert.equal(head.status, 206);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('content-range'), 'bytes 8-9/10');
  for (const headers of [{ 'If-None-Match': '*' }, { 'If-Modified-Since': timestamp.toUTCString() }]) {
    assert.equal((await send(video, headers)).status, 304);
  }
  assert.equal(calls.gets.length, 0);
  for (const validator of ['"etag"', timestamp.toUTCString(), 'W/"etag"', '"old"']) {
    const result = await send(video, { Range: 'bytes=2-4', 'If-Range': validator });
    const same = validator === '"etag"' || validator === timestamp.toUTCString();
    assert.equal(result.status, same ? 206 : 200);
    assert.equal(await result.text(), same ? '234' : text);
    assert.deepEqual(calls.gets.at(-1).options.onlyIf, { etagMatches: 'etag' });
  }
  const different = await send(video, { 'If-None-Match': '"other"', 'If-Modified-Since': timestamp.toUTCString() });
  assert.equal(await different.text(), text);
  MEDIA.get = async key => ({ ...await MEDIA.head(key), httpEtag: '"replacement"' });
  const changed = await send({ ...video, download: true }, { 'If-Range': '"etag"', Range: 'bytes=2-4' });
  assert.equal(changed.status, 503);
  assert.equal(changed.body, null);
  assert.equal(changed.headers.has('content-range'), false);
  assert.equal(changed.headers.has('content-disposition'), false);
});

test('MIME and object classes are checked before sending, oversized images bypass the tee', async t => {
  const { send, add, calls, flush } = await fixture(t);
  for (const type of ['text/html', 'image/svg+xml', 'video/mp4']) {
    add(image.key, type);
    assert.equal((await send(image)).status, 502);
  }
  await flush();
  assert.equal(calls.cancelled, 3);
  add(video.key + '.preview.jpg', 'image/png');
  assert.equal((await send({ ...video, preview: true })).status, 502);
  add(image.key, 'application/octet-stream', 'sample', { size: 32 * 1024 * 1024 });
  const large = await send(image);
  assert.equal(large.headers.get('content-type'), 'image/png');
  assert.equal(large.body, calls.lastBody);
  await large.body.cancel();
  await flush();
  assert.equal(calls.puts.length, 0);
});

test('cache failures degrade to direct reads, storage failures do not leak private keys', async t => {
  const { send, cache, caches, MEDIA, flush } = await fixture(t);
  cache.put = async () => { throw new Error('cache full'); };
  const direct = await send(image);
  privateHeaders(direct);
  assert.equal(direct.headers.get('x-sanhub-media'), 'MISS');
  assert.equal(await direct.text(), text);
  await flush();
  cache.match = async () => { throw new Error('cache unavailable'); };
  assert.equal(await (await send(image)).text(), text);
  caches.open = async () => { throw new Error('cache disabled'); };
  assert.equal(await (await send(image)).text(), text);
  MEDIA.get = async key => { throw new Error('private detail ' + key); };
  const unavailable = await send(image);
  assert.equal(unavailable.status, 502);
  assert.equal(unavailable.headers.get('cache-control'), 'private, no-store');
  assert.equal(await unavailable.text(), '');
  assert.equal((await send(video, {}, 'POST')).status, 405);
});
